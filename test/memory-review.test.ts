import test from "node:test";
import assert from "node:assert/strict";
import { parseReview, looksSecret, sanitizeReviewText, reviewEntries } from "../cloudflare/api/memory/review.ts";
import { scheduleMemoryReview, runMemoryReview, type MemoryReviewMessage } from "../cloudflare/api/memory/reviewJob.ts";
import { createOpenRouterReviewModel, OpenRouterError } from "../cloudflare/api/ai/openrouter.ts";
import { createStudentPlanStore } from "../cloudflare/api/studentPlan/store.ts";
import { reviewSetup, REVIEW_NOW, REVIEW_OWNER } from "./support-memory-review.ts";
const ev = { messageId: "u1", quote: "My goal is to study geometry each week" };
const add = { op: "add", text: "Studies geometry weekly", kind: "goal", subject: "math", ...ev };
const reply = (extra = {}) => JSON.stringify({ changes: [add], ...extra });
async function ready() {
  const setup = await reviewSetup(); await setup.index();
  await scheduleMemoryReview(setup.env, setup.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
  return { ...setup, message: setup.jobs[0] as MemoryReviewMessage };
}
test("strict parser accepts valid JSON/fence and rejects malformed, truncated or partly invalid documents", () => {
  assert.ok(parseReview(reply())); assert.ok(parseReview(`\`\`\`json\n${reply()}\n\`\`\``));
  for (const raw of ["{}", reply().slice(0, -2), reply({ changes: [add, { op: "edit", entry: 0 }] }), reply({ tasks: [{ input: { dueDate: "2026-02-30" }, ...ev }] }), reply({ proposals: [{ text: "test" }] }), reply({ portrait: "hello" }), "prefix" + reply()]) assert.equal(parseReview(raw), null, raw);
});
test("credential, password, ID/card and phone filtering; URLs and images stripped before outbound input", () => {
  for (const secret of ["sk-abcdefghijklmnopqrstuvwxyz", "my password is hunter2", "我用 hunter2 当密码", "passport A12345678", "4111 1111 1111 1111", "电话13812345678", "+1 (415) 555 1234", "eyJabcdefghijkl.ABCDEFGHIJKL."]) {
    assert.equal(looksSecret(secret), true, secret); assert.equal(sanitizeReviewText(secret), "");
  }
  const clean = sanitizeReviewText("study [triangles](https://school.cn) ![photo](https://img.cn/x) https://example.com example.com www.school.org <img src='x'> data:image/png;base64,abc");
  assert.match(clean, /study triangles/); assert.doesNotMatch(clean, /https|example.com|img|base64|school/);
  assert.equal(looksSecret("Password policy: don't share credentials; 2026-10-30"), false);
  assert.equal(looksSecret("Study dates 2026-10-30 2026-11-01"), false);
});
test("reviewEntries ranks shared terms, bounds context and excludes private or sensitive notes", () => {
  const entry = (id: string, content: string, evidence: any[] = []) => ({ id, content, evidence, source: "ai" as const, kind: "goal" as const, subject: null, createdAt: "", updatedAt: id, lastUsedAt: null });
  const selected = reviewEntries([entry("z", "biology"), entry("a", "geometry goal"), entry("x", "private geometry", [{ companionId: "teacher" }]), entry("y", "13812345678")], "geometry", 250);
  assert.deepEqual(selected.map(e => e.id), ["a", "z"]);
});
test("default off and generate/reference off do not query new tables or schedule", async () => {
  const setup = await reviewSetup(); await setup.index();
  for (const patch of [{ MEMORY_REVIEW_ENABLED: undefined }, { LEARNING_MEMORY_ENABLED: undefined }]) await scheduleMemoryReview({ ...setup.env, ...patch }, setup.user, "conv");
  for (const settings of [{ generate: false }, { reference: false, generate: true }]) await scheduleMemoryReview(setup.env, { ...setup.user, user_metadata: { memory_settings: settings } }, "conv");
  assert.equal(setup.jobs.length, 0);
  assert.equal(setup.db.statements.some(sql => sql.includes("memory_review_cursor")), false);
});
test("at least two new student messages; durable scheduling deduplicates concurrent saves", async () => {
  const setup = await reviewSetup(); await setup.index([{ id: "u1", role: "user", text: ev.quote }]);
  await scheduleMemoryReview(setup.env, setup.user, "conv"); assert.equal(setup.jobs.length, 0);
  await setup.index();
  await Promise.all(Array.from({ length: 8 }, () => scheduleMemoryReview(setup.env, setup.user, "conv")));
  assert.equal(setup.jobs.length, 1);
});
test("queue send failure releases durable pending token and a later confirmed save can recover", async () => {
  const setup = await reviewSetup(); await setup.index();
  const env = { ...setup.env, STUDY_JOBS: { send: async () => { throw new Error("transport"); } } };
  await assert.rejects(scheduleMemoryReview(env, setup.user, "conv"), /transport/);
  await scheduleMemoryReview(setup.env, setup.user, "conv"); assert.equal(setup.jobs.length, 1);
});
test("successful job persists evidence and cursor; duplicate deliveries do not call model or write twice", async () => {
  const s = await ready(); let calls = 0;
  const options = { ...s.options, model: async () => { calls++; return { text: reply(), tokens: 123 }; } };
  await Promise.all([runMemoryReview(s.message, s.env, options), runMemoryReview(s.message, s.env, options)]);
  await runMemoryReview(s.message, s.env, options);
  assert.equal(calls, 1); const memories = await s.service.list(REVIEW_OWNER);
  assert.equal(memories.length, 1); assert.deepEqual(memories[0]!.evidence, [{ type: "conversation", id: "conv", ...ev }]);
  const cursor = s.db.sqlite.prepare("SELECT * FROM memory_review_cursor").get() as any;
  assert.equal(cursor.last_ordinal, 2); assert.equal(cursor.pending_until, null);
  assert.equal((s.db.sqlite.prepare("SELECT requests FROM free_model_usage").get() as any).requests, 1);
});
test("malformed model response leaves cursor unchanged and retry never reserves twice", async () => {
  const s = await ready(); let calls = 0;
  const options = { ...s.options, model: async () => { calls++; return { text: reply().slice(0, -2), tokens: 10 }; } };
  await runMemoryReview(s.message, s.env, options); await runMemoryReview(s.message, s.env, options);
  assert.equal(calls, 1); assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  assert.equal((s.db.sqlite.prepare("SELECT last_ordinal FROM memory_review_cursor").get() as any).last_ordinal, -1);
});
test("R3: a segment that fails to parse twice is abandoned with no writes, a first failure is not, and new content is reviewed normally", async () => {
  const s = await ready(); let calls = 0, bad = true;
  const cursor = () => s.db.sqlite.prepare("SELECT * FROM memory_review_cursor").get() as any;
  const options = { ...s.options, model: async () => { calls++; return { text: bad ? reply().slice(0, -2) : JSON.stringify({ changes: [{ ...add, messageId: "u3" }] }), tokens: 10 }; } };
  const warnings: string[] = [], warn = console.warn; console.warn = (...args: unknown[]) => { warnings.push(JSON.stringify(args)); };
  try {
    await runMemoryReview(s.message, s.env, options);
    assert.equal(cursor().last_ordinal, -1, "first failure does not advance"); assert.equal(cursor().token, null);
    // A later confirmed save re-arms the cursor (resetting retries/call_started); the same ordinals form the same segment.
    await scheduleMemoryReview(s.env, s.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
    await runMemoryReview(s.jobs[s.jobs.length - 1] as MemoryReviewMessage, s.env, options);
    assert.equal(calls, 2); assert.equal(cursor().last_ordinal, 2, "second failure of the same segment abandons it");
    assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
    for (const table of ["learning_proposals"]) assert.equal((s.db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as any).n, 0);
    const abandoned = warnings.filter(w => w.includes("memory_review_segment_abandoned"));
    assert.equal(abandoned.length, 1); assert.match(abandoned[0]!, /"failures":2/);
    for (const text of ["geometry", "diagram", "triangles", "My goal"]) assert.ok(!warnings.join("").includes(text), text);
    // New content after the abandoned segment is reviewed as usual.
    bad = false;
    await s.index([{ id: "u1", role: "user", text: "My goal is to study geometry each week" }, { id: "a1", role: "assistant", text: "We can draw triangles" }, { id: "u2", role: "user", text: "I learn better by drawing a diagram" },
      { id: "u3", role: "user", text: "My goal is to study geometry each week" }, { id: "u4", role: "user", text: "I learn better by drawing a diagram" }], "2026-10-30T11:45:00.000Z");
    await scheduleMemoryReview(s.env, s.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
    await runMemoryReview(s.jobs[s.jobs.length - 1] as MemoryReviewMessage, s.env, options);
    assert.equal(calls, 3); assert.equal((await s.service.list(REVIEW_OWNER)).length, 1); assert.ok(cursor().last_ordinal > 2);
  } finally { console.warn = warn; }
});
test("R3: a retry over a longer window still counts as the same segment; only the first failed window is given up", async () => {
  const s = await ready(); let calls = 0, bad = true;
  const cursor = () => s.db.sqlite.prepare("SELECT * FROM memory_review_cursor").get() as any;
  const options = { ...s.options, model: async () => { calls++; return { text: bad ? reply().slice(0, -2) : JSON.stringify({ changes: [{ ...add, messageId: "u3" }] }), tokens: 10 }; } };
  const warn = console.warn; console.warn = () => {};
  try {
    await runMemoryReview(s.message, s.env, options);
    assert.equal(cursor().last_ordinal, -1);
    // The learner writes two more lines; the retry window now ends later than the failed one.
    await s.index([{ id: "u1", role: "user", text: "My goal is to study geometry each week" }, { id: "a1", role: "assistant", text: "We can draw triangles" }, { id: "u2", role: "user", text: "I learn better by drawing a diagram" },
      { id: "u3", role: "user", text: "My goal is to study geometry each week" }, { id: "u4", role: "user", text: "I learn better by drawing a diagram" }], "2026-10-30T11:45:00.000Z");
    await scheduleMemoryReview(s.env, s.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
    await runMemoryReview(s.jobs[s.jobs.length - 1] as MemoryReviewMessage, s.env, options);
    assert.equal(calls, 2); assert.equal(cursor().last_ordinal, 2, "abandons up to the first failed window's end, not the longer one");
    assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
    bad = false;
    await scheduleMemoryReview(s.env, s.user, "conv", new Date(REVIEW_NOW.getTime() - 600000));
    await runMemoryReview(s.jobs[s.jobs.length - 1] as MemoryReviewMessage, s.env, options);
    assert.equal(calls, 3); assert.equal((await s.service.list(REVIEW_OWNER)).length, 1, "the lines after the abandoned window are reviewed");
  } finally { console.warn = warn; }
});
test("all outgoing strings filtered; AI classmate speech cannot be accepted as student evidence", async () => {
  const s = await ready();
  await s.index([{ id: "u1", role: "user", text: "draw https://school.cn ![pic](https://school.cn/p)" }, { id: "a1", role: "assistant", text: "I am a talented classmate" }, { id: "u2", role: "user", text: "my password is secretvalue" }], "2026-10-30T11:30:00.000Z", "teammates");
  let sent = "";
  await runMemoryReview(s.message, s.env, { ...s.options, model: async (_system, input) => {
    sent = input; return { text: reply({ changes: [{ ...add, messageId: "a1", quote: "I am a talented classmate" }, { ...add, text: "Phone 13812345678", messageId: "u1", quote: "draw" }] }), tokens: 1 };
  } });
  assert.match(sent, /AI classmate/); assert.doesNotMatch(sent, /https|password|secretvalue|pic/);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("student-written memories and deleted fingerprints are protected by the existing memory service", async () => {
  const s = await ready();
  const student = await s.service.add(REVIEW_OWNER, "user", { content: "Study geometry daily", kind: "goal" }, 100);
  const deleted = await s.service.add(REVIEW_OWNER, "ai", { content: add.text, kind: "goal" }, 100);
  assert.ok(student.ok && deleted.ok);
  await s.service.remove(REVIEW_OWNER, deleted.memory.id, "user");
  await runMemoryReview(s.message, s.env, { ...s.options, model: async () => ({ text: reply({ changes: [add, { op: "edit", entry: 1, text: "overwrite", ...ev }, { op: "remove", entry: 1, ...ev }] }), tokens: 1 }) });
  assert.deepEqual((await s.service.list(REVIEW_OWNER)).map(m => m.content), ["Study geometry daily"]);
});
test("idle delay requeues at most six times without consuming budget", async () => {
  const s = await ready(); await s.index(undefined, REVIEW_NOW.toISOString());
  for (let n = 0; n < 6; n++) assert.deepEqual(await runMemoryReview(s.message, s.env, s.options), { delaySeconds: 600 });
  assert.deepEqual(await runMemoryReview(s.message, s.env, s.options), {});
  assert.equal((s.db.sqlite.prepare("SELECT count(*) n FROM free_model_usage").get() as any).n, 0);
});
test("latest account settings, access and account fence stop a queued job before provider call", async () => {
  for (const condition of ["settings", "access", "fence"]) {
    const s = await ready(); let calls = 0;
    const options = { ...s.options, model: async () => { calls++; return { text: reply(), tokens: 1 }; } };
    if (condition === "settings") s.user.user_metadata = { memory_settings: { generate: false } };
    if (condition === "access") options.access = async () => ({ limit: 0, planKey: "free", developer: false });
    if (condition === "fence") options.assertActive = async () => { throw new Error("account_banned"); };
    try { await runMemoryReview(s.message, s.env, options); } catch (error) { assert.match(String(error), /account_banned/); }
    assert.equal(calls, 0, condition);
  }
});
test("switch changed during provider call prevents applying output", async () => {
  const s = await ready();
  await runMemoryReview(s.message, s.env, { ...s.options, model: async () => { s.user.user_metadata = { memory_settings: { reference: false } }; return { text: reply(), tokens: 1 }; } });
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("provider failure and 429 keep cursor and consume one reservation only", async () => {
  for (const limited of [false, true]) {
    const s = await ready(); let calls = 0;
    const options = { ...s.options, model: async () => { calls++; throw new OpenRouterError(limited); } };
    await runMemoryReview(s.message, s.env, options); await runMemoryReview(s.message, s.env, options);
    assert.equal(calls, 1); const row = s.db.sqlite.prepare("SELECT * FROM free_model_usage").get() as any;
    assert.equal(row.requests, 1); assert.equal(row.failures, limited ? 0 : 1);
  }
});
test("exams, tasks and portrait share existing validation/protection and are not duplicated", async () => {
  const s = await ready(); s.env.STUDENT_PLAN_ENABLED = "true";
  const payload = reply({ changes: [], exams: [{ input: { title: "Geometry test", examDate: "2026-11-05" }, ...ev }], tasks: [{ input: { kind: "homework", title: "Geometry practice", dueDate: "2026-11-01" }, ...ev }], portrait: { text: "Enjoys geometric reasoning", ...ev } });
  await runMemoryReview(s.message, s.env, { ...s.options, model: async () => ({ text: payload, tokens: 10 }) });
  await runMemoryReview(s.message, s.env, s.options);
  const store = createStudentPlanStore(s.db), plan = await store.getPlan(REVIEW_OWNER, REVIEW_NOW);
  assert.equal(plan.exams.length, 1); assert.equal(plan.tasks.length, 1); assert.equal(plan.profile?.portrait, "Enjoys geometric reasoning");
});
test("OpenRouter adapter refuses non-free models before fetch; transport is non-streaming, privacy constrained, bounded", async () => {
  let calls = 0;
  const fetchImpl = async (_url: any, init: any) => {
    calls++; const body = JSON.parse(init.body); assert.equal(body.stream, false); assert.deepEqual(body.provider, { data_collection: "deny" }); assert.ok(init.signal);
    return Response.json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }], usage: { total_tokens: 5 } });
  };
  for (const model of [undefined, "paid/model", "test:free/paid"]) await assert.rejects(createOpenRouterReviewModel({ OPENROUTER_API_KEY: "offline", MEMORY_REVIEW_MODEL: model }, fetchImpl)("system", "input"));
  assert.equal(calls, 0);
  assert.deepEqual(await createOpenRouterReviewModel({ OPENROUTER_API_KEY: "offline", MEMORY_REVIEW_MODEL: "test/model:free" }, fetchImpl)("system", "input"), { text: "{}", tokens: 5 });
  await assert.rejects(createOpenRouterReviewModel({ OPENROUTER_API_KEY: "offline", MEMORY_REVIEW_MODEL: "test:free" }, async () => new Response("", { status: 429 }))("s", "i"), (e: OpenRouterError) => e.rateLimited);
});

test("atomic operation checkpoints recover a mid-application failure without another provider call or resurrecting earlier memory", async () => {
  const s = await ready(); let calls = 0;
  s.db.sqlite.exec("CREATE TRIGGER fail_second_checkpoint BEFORE UPDATE OF applied ON memory_review_cursor WHEN NEW.applied=2 BEGIN SELECT RAISE(ABORT,'test_failure'); END;");
  const model = async () => { calls++; return { text: reply({ changes: [add, { ...add, text: "Studies geometry using triangles" }] }), tokens: 1 }; };
  await assert.rejects(runMemoryReview(s.message, s.env, { ...s.options, model }), /learning_memory_add_failed/);
  let memories = await s.service.list(REVIEW_OWNER); assert.equal(memories.length, 1);
  assert.equal((s.db.sqlite.prepare("SELECT applied FROM memory_review_cursor").get() as any).applied, 1);
  await s.service.remove(REVIEW_OWNER, memories[0]!.id, "user");
  s.db.sqlite.exec("DROP TRIGGER fail_second_checkpoint");
  await runMemoryReview(s.message, s.env, { ...s.options, model });
  memories = await s.service.list(REVIEW_OWNER);
  assert.deepEqual(memories.map(m => m.content), ["Studies geometry using triangles"]); assert.equal(calls, 1);
  assert.equal((s.db.sqlite.prepare("SELECT last_ordinal FROM memory_review_cursor").get() as any).last_ordinal, 2);
});
test("lost lease after model delivery cannot save output, apply changes or clear a newer worker's lease", async () => {
  const s = await ready();
  await assert.rejects(runMemoryReview(s.message, s.env, { ...s.options, model: async () => {
    s.db.sqlite.exec("UPDATE memory_review_cursor SET lease_id='new-worker',lease_until='2099-01-01T00:00:00.000Z'");
    return { text: reply(), tokens: 1 };
  } }), /memory_review_lease_lost/);
  const cursor = s.db.sqlite.prepare("SELECT * FROM memory_review_cursor").get() as any;
  assert.equal(cursor.lease_id, "new-worker"); assert.equal(cursor.response, null); assert.equal(cursor.last_ordinal, -1);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
});
test("lease CAS guards domain write and checkpoint together, including a lease stolen just before SQL execution", async () => {
  const s = await ready();
  const factory = (database: Parameters<NonNullable<typeof s.options.service>>[0]) => {
    const base = s.options.service(database);
    return { ...base, add: async (...args: Parameters<typeof base.add>) => {
      s.db.sqlite.exec("UPDATE memory_review_cursor SET lease_id='other',lease_until='2099-01-01T00:00:00.000Z'");
      return base.add(...args);
    } };
  };
  await assert.rejects(runMemoryReview(s.message, s.env, { ...s.options, service: factory, model: async () => ({ text: reply(), tokens: 1 }) }), /learning_memory_add_failed/);
  assert.equal((await s.service.list(REVIEW_OWNER)).length, 0);
  const cursor = s.db.sqlite.prepare("SELECT * FROM memory_review_cursor").get() as any;
  assert.equal(cursor.applied, 0); assert.equal(cursor.lease_id, "other");
});
test("student edit racing with an AI edit wins the transactional snapshot CAS and remains intact on replay", async () => {
  const s = await ready(); const original = await s.service.add(REVIEW_OWNER, "ai", { content: "Studies geometry daily", kind: "goal" }, 100); assert.ok(original.ok);
  let race = true, calls = 0;
  const factory = (database: Parameters<NonNullable<typeof s.options.service>>[0]) => {
    const base = s.options.service(database);
    return { ...base, update: async (...args: Parameters<typeof base.update>) => {
      if (race) { race = false; await s.service.update(REVIEW_OWNER, original.memory.id, "user", "Student keeps this exact wording"); }
      return base.update(...args);
    } };
  };
  const options = { ...s.options, service: factory, model: async () => { calls++; return { text: reply({ changes: [{ op: "edit", entry: 1, text: "Overwrite with AI wording", ...ev }] }), tokens: 1 }; } };
  await assert.rejects(runMemoryReview(s.message, s.env, options), /learning_memory_update_failed/);
  assert.equal((await s.service.list(REVIEW_OWNER))[0]!.content, "Student keeps this exact wording");
  await runMemoryReview(s.message, s.env, options);
  assert.equal((await s.service.list(REVIEW_OWNER))[0]!.content, "Student keeps this exact wording"); assert.equal(calls, 1);
});
test("saved student evidence survives history reindexing and prevents a resumed response from changing its input window", async () => {
  const s = await ready(); let calls = 0;
  s.db.sqlite.exec("CREATE TRIGGER pause_apply BEFORE UPDATE OF applied ON memory_review_cursor BEGIN SELECT RAISE(ABORT,'test_failure'); END;");
  const model = async () => { calls++; return { text: reply(), tokens: 1 }; };
  await assert.rejects(runMemoryReview(s.message, s.env, { ...s.options, model }));
  await s.index([{ id: "u1", role: "user", text: "This is different new text" }, { id: "u2", role: "user", text: "Replacement content" }]);
  s.db.sqlite.exec("DROP TRIGGER pause_apply");
  await runMemoryReview(s.message, s.env, { ...s.options, model });
  assert.equal((await s.service.list(REVIEW_OWNER))[0]!.content, add.text); assert.equal(calls, 1);
});
test("disabled portrait and user-authored portrait are never overwritten by review", async () => {
  for (const portrait of [null, "My own description"]) {
    const s = await ready(); s.env.STUDENT_PLAN_ENABLED = "true";
    const store = createStudentPlanStore(s.db);
    const userProfile = await store.saveProfile(REVIEW_OWNER, { portrait }, "user", null); assert.ok(userProfile.ok);
    await runMemoryReview(s.message, s.env, { ...s.options, model: async () => ({ text: reply({ changes: [], portrait: { text: "AI description", ...ev } }), tokens: 1 }) });
    const plan = await store.getPlan(REVIEW_OWNER, REVIEW_NOW);
    assert.equal(plan.profile?.portrait, portrait); assert.equal(plan.profile?.portraitDisabled, portrait === null);
  }
});
test("S8 is disabled for non-D1 memory storage and cannot write to a frozen/old memory copy", async () => {
  const s = await ready();
  for (const mode of [undefined, "supabase", "readonly"]) {
    let called = false;
    await runMemoryReview(s.message, { ...s.env, LEARNING_MEMORY_STORE: mode }, { ...s.options, model: async () => { called = true; return { text: reply(), tokens: 1 }; } });
    assert.equal(called, false);
  }
});

test("real queue consumer sends delayed memory delivery before ack and retries transport failures safely", async () => {
  const { consumeAsyncJobMessage } = await import("../cloudflare/api/jobs/consumer.ts");
  const s = await ready();
  for (const fail of [false, true]) {
    const actions: string[] = [];
    const env = { ...s.env, STUDY_JOBS: { send: async (message: any, options: any) => {
      assert.deepEqual(message, s.message); assert.deepEqual(options, { delaySeconds: 600 }); actions.push("send");
      if (fail) throw new Error("queue offline");
    } } };
    await consumeAsyncJobMessage({ body: s.message, ack: () => actions.push("ack"), retry: () => actions.push("retry") }, env, { review: async () => ({ delaySeconds: 600 }) });
    assert.deepEqual(actions, fail ? ["send", "retry"] : ["send", "ack"]);
  }
  let calls = 0;
  await consumeAsyncJobMessage({ body: { ...s.message, token: "not-a-uuid" }, ack: () => {}, retry: () => assert.fail("malformed job cannot retry") }, s.env, { review: async () => { calls++; return {}; } });
  assert.equal(calls, 0);
});

test("a confirmed save recovers a stale lost delivery with the same saved-response token rather than dropping its checkpoints", async () => {
  const s = await ready();
  s.db.sqlite.prepare("UPDATE memory_review_cursor SET response=?,entries='[]',lines='[]',target_ordinal=2,applied=1,pending_until='2026-10-30T10:00:00.000Z'").run(reply());
  await scheduleMemoryReview(s.env, s.user, "conv", REVIEW_NOW);
  assert.equal(s.jobs.length, 2); assert.deepEqual(s.jobs[1], s.message);
  const cursor = s.db.sqlite.prepare("SELECT response,applied FROM memory_review_cursor").get() as any;
  assert.equal(cursor.response, reply()); assert.equal(cursor.applied, 1);
});
test("editing an accepted learning preference produces another consent card instead of changing it automatically", async () => {
  const s = await ready();
  const original = await s.service.add(REVIEW_OWNER, "ai", { content: "Draw a diagram before geometry", kind: "preference" }, 100); assert.ok(original.ok);
  await runMemoryReview(s.message, s.env, { ...s.options, model: async () => ({ text: reply({ changes: [{ op: "edit", entry: 1, text: "Draw and label a diagram", ...ev }] }), tokens: 1 }) });
  assert.equal((await s.service.list(REVIEW_OWNER))[0]!.content, original.memory.content);
  assert.equal((s.db.sqlite.prepare("SELECT count(*) n FROM learning_proposals WHERE status='pending'").get() as any).n, 1);
});

test("real conversation save queues review only after confirmed receipt and successful text indexing", async () => {
  const { createConversationHandler } = await import("../cloudflare/api/handlers/conversations.ts");
  const { contentHash, conversationOperationId, stableJson } = await import("../shared/conversationCloud.ts");
  for (const condition of ["success", "conflict", "replayed", "index-failed", "history-off"]) {
    const s = await reviewSetup(), objects = new Map<string, any>();
    const r2: any = {
      put: async (key: string, bytes: Uint8Array, metadata: any) => { objects.set(key, { bytes: new Uint8Array(bytes), ...metadata }); return { key }; },
      head: async (key: string) => { const object = objects.get(key); return object ? { size: object.bytes.length, ...object } : null; },
    };
    const builder: any = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: null, error: null }) };
    const client: any = { from: () => builder, rpc: async (_name: string, params: any) => ({ data: condition === "conflict" ? { ok: false, reason: "conversation_conflict", revision: 1 }
      : { ok: true, revision: 1, contentHash: params.p_content_hash, ...(condition === "replayed" ? { replayed: true } : {}) }, error: null }) };
    const handler = createConversationHandler({ getClient: () => client, requireUser: async () => s.user, access: async () => ({ writable: true, images: false }) });
    const document = { schemaVersion: 1, imageMode: "text", assets: [], session: { id: "conv", historyType: "chat", subject: "math", problem: "Geometry",
      createdAt: REVIEW_NOW.toISOString(), updatedAt: REVIEW_NOW.toISOString(), messages: [{ id: "u1", role: "user", displayText: ev.quote }, { id: "a1", role: "assistant", displayText: "Let's draw" }, { id: "u2", role: "user", displayText: "A diagram helps me learn" }] } };
    const hash = await contentHash(stableJson(document));
    if (condition === "index-failed") s.db.sqlite.exec("DROP TABLE conversation_text_index");
    const response = await handler(new Request("https://test/api/conversations", { method: "POST", body: JSON.stringify({ action: "put", conversationId: "conv", expectedRevision: 0, operationId: await conversationOperationId("conv", 0, hash), document }) }),
      { ...s.env, R2_CONVERSATIONS: r2, HISTORY_SEARCH_ENABLED: condition === "history-off" ? undefined : "true" });
    assert.equal(response.status, condition === "conflict" ? 409 : 200, condition);
    // Only memory_review jobs count here; an index failure instead queues one history rebuild (docs/DSBOT_026_ADOPTION_PLAN.md R2).
    assert.equal(s.jobs.filter((job: any) => job.family === "memory_review").length, condition === "success" ? 1 : 0, condition);
    assert.equal(s.jobs.filter((job: any) => job.family === "history_reindex").length, condition === "index-failed" ? 1 : 0, condition);
    if (condition === "success") assert.equal((s.db.sqlite.prepare("SELECT count(*) n FROM conversation_text_index").get() as any).n, 3);
  }
});
