import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createSupabaseBackupStore, pushRecords } from "../cloudflare/api/backup/store.ts";
import { createD1BackupStore } from "../cloudflare/api/backup/d1Store.ts";
import type { BackupStore } from "../cloudflare/api/backup/types.ts";
import { createD1McpLearningStore, createSupabaseMcpLearningStore, D1_MCP_SQL, selectMcpLearningStore,
  type McpLearningStore, type ReviewBinding } from "../cloudflare/api/studyDomain/mcp.ts";
import { LearningStateService } from "../cloudflare/api/mcp/learningState.ts";
import { widgetReviewPatch } from "../cloudflare/api/mcp/widgets.ts";
import { canonicalTimestamp } from "../cloudflare/api/backup/d1Encoding.ts";
import { createTestD1 } from "./support-d1.ts";
import { pgClient, postgresStudyDb } from "./support-study-domain.ts";

// MCP 读写与复习卡：同一组调用分别跑 PGlite（write_mcp_learning_state、prepare / grade_mcp_review、评分保护触发器）
// 和 D1 版，回执与记录必须一致（docs/D1_STUDY_RECORDS_DESIGN_2026-10-18.md §2，PR 2b-3）。
// 服务端时钟写下的时间（updatedAt、expiresAt）两边不同，比较前去掉，另行断言先后关系。

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const now = () => new Date();
const PRELUDE = `create table public.account_restrictions(user_id uuid primary key references auth.users(id) on delete cascade,
  banned boolean not null default false, reason text, updated_by uuid, banned_at timestamptz);
create table public.admin_users(user_id uuid primary key);
create table public.payment_orders(order_id text primary key, user_id uuid references auth.users(id) on delete cascade,
  amount_cents integer, currency text, created_at timestamptz, status text);`;
const PG_FILES = ["cloud_backup", "notebooks", "cloud_backup_cas", "account_deletion", "mcp_learning_writes", "mcp_review_widgets"];

type Backend = {
  name: string; backup: BackupStore; mcp: McpLearningStore;
  ban(userId: string): Promise<void>;
  /** Rewrite a card's row directly with an older timestamp, as a stale browser upsert would. */
  staleWrite(userId: string, cardId: string, updatedAt: string): Promise<void>;
  close(): Promise<void>;
};

async function postgresBackend(): Promise<Backend> {
  const db = await postgresStudyDb([A, B], PG_FILES, PRELUDE);
  const client = pgClient(db);
  return {
    name: "postgres", backup: createSupabaseBackupStore(client), mcp: createSupabaseMcpLearningStore(client),
    ban: async (userId) => { await db.query("insert into public.account_restrictions(user_id, banned) values ($1, true)", [userId]); },
    staleWrite: async (userId, cardId, updatedAt) => {
      await db.query("update public.study_records set payload = payload || '{\"front\":\"stale\"}'::jsonb, updated_at = $3 where user_id = $1 and local_id = $2", [userId, cardId, updatedAt]);
    },
    close: () => db.close(),
  };
}

async function d1Backend(clock: () => Date = now): Promise<Backend & { d1: ReturnType<typeof createTestD1> }> {
  const d1 = createTestD1();
  for (const file of ["0002_study_records.sql", "0003_notebook_study_settings.sql", "0004_study_conversations.sql", "0005_study_mcp.sql"]) {
    d1.sqlite.exec(await readFile(new URL(`../d1/${file}`, import.meta.url), "utf8"));
  }
  const banned = new Set<string>();
  return {
    name: "d1", d1, backup: createD1BackupStore(d1), mcp: createD1McpLearningStore(d1, { now: clock, accountUsable: async (userId) => !banned.has(userId) }),
    ban: async (userId) => { banned.add(userId); },
    staleWrite: async (userId, cardId, updatedAt) => {
      d1.sqlite.prepare("update study_records set payload = json_set(payload, '$.front', 'stale'), updated_at = ? where user_id = ? and local_id = ?")
        .run(canonicalTimestamp(updatedAt), userId, cardId);
    },
    close: async () => d1.sqlite.close(),
  };
}

function contract(name: string, scenario: (backend: Backend) => Promise<unknown>) {
  test(`contract: ${name}`, async () => {
    const results: unknown[] = [];
    for (const make of [postgresBackend, () => d1Backend()]) {
      const backend = await make();
      try { results.push(await scenario(backend)); } finally { await backend.close(); }
    }
    assert.deepEqual(results[1], results[0]);
  });
}

async function pushOk(store: BackupStore, userId: string, records: unknown[]) {
  const result = await pushRecords(store, userId, { records }, now);
  assert.deepEqual(result.failed, []);
}
const book = (id: string, sections: string[] = ["s1"], deletedAt: string | null = null) => ({ recordType: "notebook", localId: id,
  updatedAt: "2026-10-10T00:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z", ...(deletedAt ? { deletedAt } : {}),
  payload: { id, name: id, cover: "blue", sortOrder: 0, createdAt: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-10T00:00:00.000Z",
    sections: sections.map((section, i) => ({ id: section, name: section, sortOrder: i })) } });
const card = (id: string, extra: Record<string, unknown> = {}) => ({ recordType: "flashcard", localId: id, subject: "math",
  updatedAt: "2026-10-13T10:00:00.000Z", createdAt: "2026-10-01T00:00:00.000Z",
  payload: { id, front: "Undo addition?", back: "Subtract", easiness: 2.5, repetition: 2, interval: 6, reviewCount: 4,
    nextReview: "2026-10-13", status: "active", updatedAt: "2026-10-13T10:00:00.000Z", keep: { me: true }, ...extra } });
const op = (n: number) => `operation_${String(n).padStart(10, "0")}`;
const hash = (n: number) => n.toString(16).padStart(64, "0");
/** Clock-written fields differ between the two databases; compare everything else. */
const strip = (value: any): any => {
  if (Array.isArray(value)) return value.map(strip);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !["updatedAt", "expiresAt", "updated_at", "dateAdded", "nextReview"].includes(key) || typeof value[key] !== "string")
    // The service answers with the caller's own expectedUpdatedAt; only the instant matters here.
    .map(([key, item]) => [key, key === "expectedUpdatedAt" && typeof item === "string" ? canonicalTimestamp(item) : strip(item)]));
};
const full = async (mcp: McpLearningStore, userId: string, types: string[]) =>
  strip(await mcp.readPage(userId, { types, thin: false, offset: 0, limit: 50 }));

contract("learning writes: create, replay, reuse, placement checks and stuck points", async ({ backup, mcp }) => {
  await pushOk(backup, A, [book("book-1"), book("gone", [], "2026-10-11T00:00:00.000Z")]);
  const write = (tool: string, n: number, input: Record<string, unknown>, userId = A) =>
    mcp.writeLearningState(userId, tool, op(n), hash(n), { operationId: op(n), ...input });
  const placed = { notebookId: "book-1", sectionId: "s1", subject: "math", chapter: "Algebra", timeZone: "UTC" };
  const results = [
    await write("create_flashcard", 1, { ...placed, front: "Q", back: "A" }),
    await write("create_flashcard", 1, { ...placed, front: "Q", back: "A" }), // replay
    await mcp.writeLearningState(A, "create_flashcard", op(1), hash(99), { operationId: op(1), ...placed, front: "Q2", back: "A" }), // reused
    await write("save_wrong_question", 2, { ...placed, sectionId: null, problem: "Solve x + 1 = 2" }),
    await write("save_wrong_question", 3, { ...placed, notebookId: "gone", problem: "p" }),
    await write("save_wrong_question", 4, { ...placed, notebookId: "missing", problem: "p" }),
    await write("save_wrong_question", 5, { ...placed, sectionId: "s9", problem: "p" }),
    await write("save_wrong_question", 6, { ...placed, subject: "art", problem: "p" }),
    await write("save_wrong_question", 7, { ...placed, problem: "" }),
    await write("save_wrong_question", 8, { ...placed, problem: "p", extra: 1 }),
    await write("unknown_tool", 9, {}),
    await mcp.writeLearningState(A, "create_flashcard", op(10), hash(10), { operationId: op(11), ...placed, front: "Q", back: "A" }),
    await write("create_flashcard", 12, { ...placed, front: "Q", back: "A" }, B), // B has no such notebook
  ];
  const [wrong] = await mcp.readPage(A, { types: ["mistake"], thin: false, offset: 0, limit: 1 });
  const stuck = (n: number, input: Record<string, unknown>) => write("record_stuck_point", n, { questionId: wrong.local_id, expectedUpdatedAt: wrong.updated_at, text: "Stuck on step 2", ...input });
  const stuckResults = [
    await stuck(20, { expectedUpdatedAt: "2026-01-01T00:00:00.000Z" }),
    await stuck(21, { questionId: "nope" }),
    await stuck(22, { text: "" }),
    await stuck(23, {}),
    await stuck(24, {}), // the version moved on: conflict
  ];
  const created = [results[0], results[3], stuckResults[3]] as Array<Record<string, any>>;
  assert.deepEqual(created.map((receipt) => receipt.status), ["learning_state_saved", "learning_state_saved", "learning_state_saved"]);
  assert.deepEqual([(results[1] as any).replayed, (results[2] as any).reason, (stuckResults[4] as any).reason], [true, "operation_reused", "learning_version_conflict"]);
  const [after] = await mcp.readPage(A, { types: ["mistake"], thin: false, offset: 0, limit: 1 });
  assert.ok(Date.parse(after.updated_at as string) > Date.parse(wrong.updated_at as string), "the stuck point moves the version forward");
  assert.ok(created.every((receipt) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(receipt.updatedAt)));
  return { results: strip(results), stuckResults: strip(stuckResults), records: await full(mcp, A, ["mistake", "flashcard"]), other: await full(mcp, B, ["flashcard"]) };
});

contract("review grants: prepare, rotate, reuse, grade, replay and the graded-card protection", async ({ backup, mcp, ban, staleWrite }) => {
  await pushOk(backup, A, [card("card"), card("other")]);
  await pushOk(backup, B, [card("bob-card")]);
  const [row] = await mcp.readPage(A, { types: ["flashcard"], thin: false, offset: 0, limit: 1 });
  const binding = (extra: Partial<ReviewBinding> = {}): ReviewBinding => ({ userId: A, clientId: "https://chatgpt.com/client", operationId: op(1),
    cardId: "card", expectedUpdatedAt: row.updated_at as string, timeZone: "UTC", choice: "know", ...extra });
  const patch = widgetReviewPatch(row.payload as Record<string, unknown>, "know", "UTC", new Date("2026-10-19T00:00:00Z"));
  const steps = [
    await mcp.prepareReview(binding(), hash(1)),
    await mcp.prepareReview(binding(), hash(2)), // lost issuance: rotate the token
    await mcp.prepareReview(binding({ choice: "again" }), hash(3)),
    await mcp.prepareReview(binding({ operationId: op(2), expectedUpdatedAt: "2026-01-01T00:00:00.000Z" }), hash(4)),
    await mcp.prepareReview(binding({ operationId: op(3), cardId: "missing" }), hash(5)),
    await mcp.prepareReview(binding({ operationId: op(4), timeZone: "Mars/Olympus" }), hash(6)),
    await mcp.gradeReview(binding(), hash(1), patch), // the rotated-out token
    await mcp.gradeReview(binding(), hash(2), { ...patch!, reviewCount: 99 }),
    await mcp.gradeReview(binding(), hash(2), { ...patch!, extra: 1 }),
    await mcp.gradeReview(binding(), hash(2), { ...patch!, nextReview: "2026-02-30" }),
    await mcp.gradeReview(binding(), hash(2), patch),
    await mcp.gradeReview(binding(), hash(2), patch), // replay
    await mcp.prepareReview(binding(), hash(7)), // a completed grant replays, never rotates
    await mcp.gradeReview(binding({ userId: B }), hash(2), patch),
  ];
  const [graded] = await mcp.readPage(A, { types: ["flashcard"], thin: false, localId: "card", offset: 0, limit: 1 });
  assert.equal((steps[10] as any).status, "review_saved");
  assert.ok(Date.parse(graded.updated_at as string) >= Date.parse(row.updated_at as string) + 2);
  // A stale browser write (older version) of a graded card is silently skipped; an ungraded card is not protected.
  await staleWrite(A, "card", "2026-10-01T00:00:00.000Z");
  await staleWrite(A, "other", "2026-10-01T00:00:00.000Z");
  const protectedFront = [(await mcp.card(A, "card"))?.payload, (await mcp.card(A, "other"))?.payload].map((payload: any) => payload?.front);
  await ban(A);
  const banned = [await mcp.prepareReview(binding({ operationId: op(5), cardId: "other" }), hash(8)), await mcp.gradeReview(binding(), hash(2), patch)];
  assert.deepEqual(steps.map((step: any) => step.status ?? step.reason), ["review_ready", "review_ready", "operation_reused", "learning_version_conflict",
    "learning_record_not_found", "invalid_review", "review_grant_invalid", "invalid_review", "invalid_review", "invalid_review", "review_saved",
    "review_saved", "review_saved", "review_grant_invalid"]);
  assert.deepEqual(protectedFront, ["Undo addition?", "stale"]);
  assert.deepEqual(banned, [{ reason: "account_unavailable" }, { reason: "account_unavailable" }]);
  return { steps: strip(steps), graded: strip(graded), protectedFront, banned };
});

contract("reads: thin projection, filters, order and paging through LearningStateService", async ({ backup, mcp }) => {
  await pushOk(backup, A, [book("book-1"), book("book-2"),
    { recordType: "mistake", localId: "m2", subject: "math", updatedAt: "2026-10-12T00:00:00.000Z",
      payload: { id: "m2", problem: "P2", notebookId: "book-1", sectionId: "s1", status: "active", nextReview: "2026-10-12", stuckPoint: { text: "x", source: "student" } } },
    { recordType: "mistake", localId: "m1", subject: "physics", updatedAt: "2026-10-12T00:00:00.000Z",
      payload: { id: "m1", problem: "P1", notebookId: "book-2", status: "mastered", nextReview: "2026-11-01" } },
    card("c1", { notebookId: "book-1", nextReview: "2026-10-01" }),
    { recordType: "mistake", localId: "m3", updatedAt: "2026-10-12T00:00:00.000Z", deletedAt: "2026-10-12T00:00:00.000Z", payload: { id: "m3" } },
  ]);
  const thin = await mcp.readPage(A, { types: ["mistake", "flashcard", "notebook"], thin: true, offset: 0, limit: 50 });
  const service = new LearningStateService({} as never, A, () => new Date("2026-10-19T00:00:00Z"), undefined, mcp);
  const call = async (name: any, args: Record<string, unknown>) => {
    const { observedAt: _o, ...rest } = await service.call(name, args) as Record<string, unknown>;
    return strip(rest);
  };
  assert.deepEqual(thin.map((row) => `${row.record_type}:${row.local_id}`), ["flashcard:c1", "mistake:m1", "mistake:m2", "notebook:book-1", "notebook:book-2"]);
  assert.deepEqual(thin.find((row) => row.local_id === "m2")!.stuckPoint, { text: "x", source: "student" });
  return {
    thin: strip(thin),
    filtered: strip(await mcp.readPage(A, { types: ["mistake"], thin: false, notebookId: "book-1", subject: "math", offset: 0, limit: 50 })),
    page: strip(await mcp.readPage(A, { types: ["mistake", "flashcard"], thin: true, offset: 1, limit: 1 })),
    overview: await call("get_learning_overview", { timeZone: "UTC" }),
    wrong: await call("list_wrong_questions", { notebookId: "book-1" }),
    detail: await call("get_wrong_question", { questionId: "m2" }),
    due: await call("list_due_reviews", { timeZone: "UTC" }),
    notebooks: await call("list_notebooks", { limit: 1 }),
    context: await call("get_notebook_context", { notebookId: "book-1", timeZone: "UTC" }),
  };
});

test("D1 only: an expired grant cannot grade; the original capability still replays after the card changes", async () => {
  let clock = new Date("2026-10-19T00:00:00.000Z");
  const backend = await d1Backend(() => clock);
  try {
    await pushOk(backend.backup, A, [card("card")]);
    const [row] = await backend.mcp.readPage(A, { types: ["flashcard"], thin: false, offset: 0, limit: 1 });
    const binding: ReviewBinding = { userId: A, clientId: "c", operationId: op(1), cardId: "card", expectedUpdatedAt: row.updated_at as string, timeZone: "UTC", choice: "again" };
    const patch = widgetReviewPatch(row.payload as Record<string, unknown>, "again", "UTC", clock);
    assert.equal((await backend.mcp.prepareReview(binding, hash(1))).status, "review_ready");
    clock = new Date(clock.getTime() + 5 * 60_000 + 1);
    assert.deepEqual(await backend.mcp.gradeReview(binding, hash(1), patch), { reason: "review_grant_expired" });
    const second = { ...binding, operationId: op(2) };
    assert.equal((await backend.mcp.prepareReview(second, hash(2))).status, "review_ready");
    const saved = await backend.mcp.gradeReview(second, hash(2), patch);
    assert.equal(saved.status, "review_saved");
    // Later the card is edited and deleted; the receipt still replays with the original capability only.
    await pushOk(backend.backup, A, [{ ...card("card"), updatedAt: "2027-01-01T00:00:00.000Z", deletedAt: "2027-01-01T00:00:00.000Z" }]);
    clock = new Date(clock.getTime() + 60 * 60_000);
    assert.deepEqual(await backend.mcp.gradeReview(second, hash(2), null), { ...saved, replayed: true });
    assert.deepEqual(await backend.mcp.gradeReview(second, hash(3), null), { reason: "review_grant_invalid" });
  } finally { await backend.close(); }
});

test("D1 only: a write whose guard fails leaves neither the record nor the receipt", async () => {
  const backend = await d1Backend();
  try {
    await pushOk(backend.backup, A, [book("book-1")]);
    // Tombstone the notebook between the store's read and its batch: simulate by tombstoning first, then
    // writing with a stale read is impossible from outside, so check the guard directly.
    const statements = [
      backend.d1.prepare(D1_MCP_SQL.notebookGuard).bind(A, "book-1", 999),
      backend.d1.prepare(D1_MCP_SQL.insertWriteReceipt).bind(A, op(1), hash(1), "{}"),
    ];
    await assert.rejects(backend.d1.batch(statements), /cas_miss/);
    assert.equal(Number(backend.d1.sqlite.prepare("select count(*) n from study_mcp_learning_writes").get()!.n), 0);
  } finally { await backend.close(); }
});

test("every D1 MCP statement is scoped by user_id", () => {
  const variants = [{ types: ["mistake"], thin: true }, { types: ["mistake", "flashcard"], thin: false, notebookId: "b", subject: "math", localId: "x" }];
  const texts = [...variants.map((spec) => D1_MCP_SQL.readPage(spec)), ...Object.entries(D1_MCP_SQL).filter(([name]) => name !== "readPage" && name !== "casGuard")
    .flatMap(([, statement]) => (Array.isArray(statement) ? statement : [statement]) as string[])];
  for (const text of texts) {
    assert.match(text, /user_id = \?1|VALUES \(\?1|SELECT \?1, \?2/, text.slice(0, 60));
    for (const from of text.matchAll(/FROM (study_records|study_mcp_\w+)\b([^)]*)/g)) assert.match(from[2], /user_id = \?[12]/, from[0]);
  }
});

test("readonly refuses MCP writes and reviews but serves reads; unknown or unbound modes fail closed", async () => {
  const readonly = selectMcpLearningStore({ STUDY_RECORDS_STORE: "readonly" }, {} as never);
  await assert.rejects(readonly.writeLearningState(A, "create_flashcard", op(1), hash(1), {}));
  await assert.rejects(readonly.prepareReview({} as ReviewBinding, hash(1)));
  await assert.rejects(readonly.gradeReview({} as ReviewBinding, hash(1), null));
  assert.equal(typeof readonly.readPage, "function");
  assert.throws(() => selectMcpLearningStore({ STUDY_RECORDS_STORE: "nope" }, {} as never), (error: any) => error.statusCode === 503);
  assert.throws(() => selectMcpLearningStore({ STUDY_RECORDS_STORE: "d1" }, {} as never), (error: any) => error.reason === "study_records_store_unbound");
});
