import test from "node:test";
import assert from "node:assert/strict";
import React, { act, StrictMode } from "react";
import { createServer } from "vite";
import { createMemoryService } from "../cloudflare/api/memory/service.ts";
import { createD1MemoryStore } from "../cloudflare/api/memory/d1Store.ts";
import { proposeLearningMethod, listLearningProposals, answerLearningProposal, deleteMemoryReviewData } from "../cloudflare/api/memory/learningProposals.ts";
import { createMemoryReviewHandler } from "../cloudflare/api/handlers/memory-review.ts";
import { scheduleMemoryReview, runMemoryReview, type MemoryReviewMessage } from "../cloudflare/api/memory/reviewJob.ts";
import { reviewSetup, REVIEW_NOW, REVIEW_OWNER } from "./support-memory-review.ts";
import { mount } from "./support-dom.ts";
const content = "Draw a diagram before solving geometry problems", reason = "You explained that diagrams help you learn";
const evidence = [{ type: "conversation" as const, id: "conv", messageId: "u2", quote: "I learn better by drawing a diagram" }];
const serviceFor = (db: Parameters<typeof createD1MemoryStore>[0]) => createMemoryService(createD1MemoryStore(db));
async function proposed() {
  const s = await reviewSetup();
  await proposeLearningMethod(s.db, REVIEW_OWNER, content, reason, evidence, REVIEW_NOW.toISOString());
  const [proposal] = await listLearningProposals(s.db, REVIEW_OWNER);
  return { ...s, proposal: proposal! };
}
test("proposal card stores content, reason and evidence without writing a memory until acceptance", async () => {
  const s = await proposed();
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  assert.equal(s.proposal.content, content); assert.equal(s.proposal.reason, reason); assert.deepEqual(s.proposal.evidence, evidence);
  assert.equal((await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100)).ok, true);
  const memories = await s.service.list(REVIEW_OWNER);
  assert.equal(memories.length, 1); assert.equal(memories[0]!.source, "ai"); assert.equal(memories[0]!.kind, "preference");
  assert.deepEqual(memories[0]!.evidence, evidence); assert.deepEqual(await listLearningProposals(s.db, REVIEW_OWNER), []);
  await Promise.all(Array.from({ length: 5 }, () => answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100)));
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 1);
});
test("rejected proposals persist normalized deduplication and are isolated between accounts", async () => {
  const s = await proposed();
  assert.equal((await answerLearningProposal(s.db, serviceFor, "other", s.proposal.id, false, 100)).ok, false);
  await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, false, 100);
  await proposeLearningMethod(s.db, REVIEW_OWNER, content.toUpperCase(), reason, evidence, REVIEW_NOW.toISOString());
  assert.deepEqual(await listLearningProposals(s.db, REVIEW_OWNER), []);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  await proposeLearningMethod(s.db, "other", content, reason, evidence, REVIEW_NOW.toISOString());
  assert.equal((await listLearningProposals(s.db, "other")).length, 1);
  assert.equal((await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100)).unchanged, true);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("permission, capacity, tombstones and failed saves leave the suggestion available for a safe retry", async () => {
  const s = await proposed();
  assert.deepEqual(await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 0), { ok: false, reason: "forbidden" });
  const failure = () => ({ ...s.service, add: async () => { throw new Error("offline"); } });
  await assert.rejects(answerLearningProposal(s.db, failure, REVIEW_OWNER, s.proposal.id, true, 100), /offline/);
  assert.equal((await listLearningProposals(s.db, REVIEW_OWNER)).length, 1);
  const memory = await s.service.add(REVIEW_OWNER, "ai", { content, kind: "preference", evidence }, 100); assert.ok(memory.ok);
  await s.service.remove(REVIEW_OWNER, memory.memory.id, "user");
  assert.deepEqual(await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100), { ok: false, reason: "forgotten" });
  assert.equal((await listLearningProposals(s.db, REVIEW_OWNER)).length, 1); assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("accept/reject competition has one outcome; an active accept lease cannot be stolen", async () => {
  const s = await proposed();
  const results = await Promise.all([answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100), answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, false, 100), answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100)]);
  assert.equal(results.filter(row => !row.ok).length, 2);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 1);
  const pending = await proposed();
  pending.db.sqlite.prepare("UPDATE learning_proposals SET status='accepting',accept_token='old',accept_until=?").run(new Date(REVIEW_NOW.getTime() + 120000).toISOString());
  assert.equal((await answerLearningProposal(pending.db, serviceFor, REVIEW_OWNER, pending.proposal.id, true, 100, REVIEW_NOW)).reason, "conflict");
  assert.equal((await answerLearningProposal(pending.db, serviceFor, REVIEW_OWNER, pending.proposal.id, true, 100, new Date(REVIEW_NOW.getTime() + 120001))).ok, true);
});
test("accept transaction rolls back memory and accepted state together; response loss cannot resurrect a deleted memory", async () => {
  const s = await proposed();
  s.db.sqlite.exec("CREATE TRIGGER acceptance_failure BEFORE UPDATE OF status ON learning_proposals WHEN NEW.status='accepted' BEGIN SELECT RAISE(ABORT,'test_failure'); END;");
  await assert.rejects(answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100), /learning_memory_add_failed/);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  assert.equal((await listLearningProposals(s.db, REVIEW_OWNER)).length, 1);
  s.db.sqlite.exec("DROP TRIGGER acceptance_failure");
  await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100);
  await s.service.remove(REVIEW_OWNER, (await s.service.list(REVIEW_OWNER))[0]!.id, "user");
  await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, true, 100);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("proposal validation filters secrets, links/images, invalid evidence and caps pending cards", async () => {
  const s = await reviewSetup();
  for (const [text, why, ev] of [["Phone 13812345678", reason, evidence], [content, "https://example.edu", evidence], ["![diagram](asset:private)", reason, evidence], [content, reason, [{ ...evidence[0], quote: "my password is hunter2" }]], [content, reason, []]]) {
    await proposeLearningMethod(s.db, REVIEW_OWNER, text as string, why as string, ev as typeof evidence, REVIEW_NOW.toISOString());
  }
  assert.equal((await listLearningProposals(s.db, REVIEW_OWNER)).length, 0);
  for (let n = 0; n < 25; n++) await proposeLearningMethod(s.db, REVIEW_OWNER, `Draw geometry method ${n}`, reason, evidence, REVIEW_NOW.toISOString());
  assert.equal((await listLearningProposals(s.db, REVIEW_OWNER)).length, 20);
});
test("review proposals and mislabeled preferences remain suggestions; declined text is sent to the model", async () => {
  const s = await proposed(); await s.index();
  await answerLearningProposal(s.db, serviceFor, REVIEW_OWNER, s.proposal.id, false, 100);
  await scheduleMemoryReview(s.env, s.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
  let input = "";
  await runMemoryReview(s.jobs[0] as MemoryReviewMessage, s.env, { ...s.options, model: async (_system, sent) => {
    input = sent; return { tokens: 1, text: JSON.stringify({ changes: [{ op: "add", text: "Use rough sketches", kind: "preference", messageId: "u2", quote: evidence[0]!.quote }], proposals: [{ text: content, reason, messageId: "u2", quote: evidence[0]!.quote }] }) };
  } });
  assert.match(input, /declined/); assert.ok(input.includes(content));
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  assert.deepEqual((await listLearningProposals(s.db, REVIEW_OWNER)).map(row => row.content), ["Use rough sketches"]);
});
test("new data cleanup tolerates uninstalled migration, clears only the account, and fences all new tables", async () => {
  const s = await proposed();
  await proposeLearningMethod(s.db, "other", content, reason, evidence, REVIEW_NOW.toISOString());
  s.db.sqlite.exec(`INSERT INTO memory_review_cursor(user_id,conversation_id) VALUES('${REVIEW_OWNER}','conv'); INSERT INTO memory_review_user_usage(user_id,day,requests) VALUES('${REVIEW_OWNER}','2026-10-30',1)`);
  await deleteMemoryReviewData(s.db, REVIEW_OWNER);
  for (const table of ["memory_review_cursor", "memory_review_user_usage", "learning_proposals"]) assert.equal((s.db.sqlite.prepare(`SELECT count(*) n FROM ${table} WHERE user_id=?`).get(REVIEW_OWNER) as any).n, 0);
  assert.equal((await listLearningProposals(s.db, "other")).length, 1);
  s.db.sqlite.exec(`INSERT INTO study_domain_account_fences(user_id,reason,created_at) VALUES('${REVIEW_OWNER}','deleting','2026-10-30')`);
  await assert.rejects(proposeLearningMethod(s.db, REVIEW_OWNER, content, reason, evidence, REVIEW_NOW.toISOString()), /study_account_fenced/);
  s.db.sqlite.exec("DROP TABLE learning_proposals; DROP TABLE memory_review_cursor; DROP TABLE memory_review_user_usage;");
  await deleteMemoryReviewData(s.db, REVIEW_OWNER);
});
test("authenticated API owns proposal IDs, rejects malformed answers, checks entitlements and admin usage", async () => {
  const s = await proposed(); let owner = REVIEW_OWNER, allowed = 100, admin = false;
  const client = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: admin ? { user_id: owner } : null, error: null }) }) }) }) } as any;
  const handle = createMemoryReviewHandler({ getClient: () => client, requireUser: async () => ({ ...s.user, id: owner }), access: async () => ({ limit: allowed, planKey: "free", developer: false }), service: serviceFor });
  const request = (body: unknown, env = s.env) => handle(new Request("https://test/api/memory-review", { method: "POST", body: JSON.stringify(body) }), env);
  assert.equal((await request({ action: "list" })).status, 200);
  owner = "other"; assert.deepEqual((await (await request({ action: "list" })).json() as any).proposals, []);
  assert.equal((await request({ action: "answer", id: s.proposal.id, accept: true })).status, 409);
  owner = REVIEW_OWNER; assert.equal((await request({ action: "answer", id: "bad", accept: true })).status, 400);
  allowed = 0; assert.equal((await request({ action: "answer", id: s.proposal.id, accept: true })).status, 409);
  assert.equal((await request({ action: "usage" })).status, 403); admin = true;
  assert.equal((await (await request({ action: "usage" })).json() as any).days.length, 7);
  s.db.sqlite.exec("DROP TABLE learning_proposals; DROP TABLE memory_review_cursor; DROP TABLE memory_review_user_usage; DROP TABLE free_model_usage;");
  assert.equal((await (await request({ action: "list" }, { ...s.env, MEMORY_REVIEW_ENABLED: undefined })).json() as any).enabled, false);
});

// Load the actual TSX with only auth/network boundaries replaced; no browser or production calls.
const uiState = { auth: { accessToken: "token-a", refreshSession: async () => null }, request: async (_endpoint: string, _payload: any, _options: any): Promise<any> => ({}), accepted: 0 };
(globalThis as any).__learningProposalUI = uiState;
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "silent", plugins: [{ name: "learning-proposal-test", enforce: "pre", load(id) {
  if (id.endsWith("/src/auth/AuthContext.tsx")) return "export const useAuth = () => globalThis.__learningProposalUI.auth;";
  if (id.endsWith("/src/community/request.ts")) return "export const featureRequest = (...args) => globalThis.__learningProposalUI.request(...args);";
} }] });
const { default: LearningProposals } = await vite.ssrLoadModule("/src/memory/LearningProposals.tsx");
const { default: FreeModelUsage } = await vite.ssrLoadModule("/src/account/FreeModelUsage.tsx");
test.after(async () => { await vite.close(); delete (globalThis as any).__learningProposalUI; });
test("StrictMode mounts actual suggestions, shows reason, and both accept/reject use a live controller", async () => {
  for (const accept of [true, false]) {
    let answer: boolean | null = null; uiState.accepted = 0;
    uiState.request = async (_endpoint, payload, options) => {
      assert.equal(options.signal.aborted, false);
      if (payload.action === "list") return { proposals: [{ id: "test", content, reason }] };
      answer = payload.accept; return { ok: true };
    };
    const ui = await mount(() => React.createElement(StrictMode, null, React.createElement(LearningProposals, { onAccepted: async () => { uiState.accepted++; } })));
    try {
      assert.match(ui.html(), /建议原因/); assert.ok(ui.html().includes(content)); assert.ok(ui.html().includes(reason));
      await ui.click(`article button:nth-of-type(${accept ? 1 : 2})`);
      assert.equal(answer, accept); assert.equal(uiState.accepted, accept ? 1 : 0); assert.equal(ui.findAll("article").length, 0);
    } finally { ui.unmount(); }
  }
});
test("failed acceptance keeps actual card open and retry works; account-keyed unmount aborts a late answer", async () => {
  let fail = true, owner = "a", answerSignal: AbortSignal | undefined, resolveAnswer: (value: any) => void = () => {};
  uiState.accepted = 0;
  uiState.request = async (_endpoint, payload, options) => {
    if (payload.action === "list") return { proposals: [{ id: owner, content: owner, reason }] };
    if (fail) throw new Error("offline");
    answerSignal = options.signal; return new Promise(resolve => { resolveAnswer = resolve; });
  };
  const ui = await mount(() => React.createElement(LearningProposals, { key: owner, onAccepted: async () => { uiState.accepted++; } }));
  try {
    await ui.click("article button"); assert.equal(ui.findAll("article").length, 1); assert.equal(ui.findAll("[role=alert]").length, 1);
    fail = false; await ui.click("article button");
    owner = "b"; await ui.rerender(); assert.equal(answerSignal?.aborted, true);
    await act(async () => { resolveAnswer({ ok: true }); await Promise.resolve(); });
    assert.equal(uiState.accepted, 0); assert.equal(ui.findAll("article").length, 1); assert.match(ui.html(), /<p>b<\/p>/);
  } finally { ui.unmount(); }
});
test("StrictMode admin usage displays real counts, failures, limits and seven-day high-usage signal", async () => {
  uiState.request = async (_endpoint, payload, options) => {
    assert.equal(payload.action, "usage"); assert.equal(options.signal.aborted, false);
    return { days: [{ day: "2026-10-30", requests: 802, failures: 3, rate_limited: 1 }], average: 701 };
  };
  const ui = await mount(() => React.createElement(StrictMode, null, React.createElement(FreeModelUsage)));
  try { assert.match(ui.html(), /802 \/ 1,000/); assert.match(ui.html(), /失败 3/); assert.match(ui.html(), /限流 1/); assert.match(ui.html(), /超过 700/); } finally { ui.unmount(); }
});
