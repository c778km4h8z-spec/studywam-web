import test from "node:test";
import assert from "node:assert/strict";
import { reserveFreeModel, recordFreeModelFailure, readFreeModelUsage } from "../cloudflare/api/memory/freeModelUsage.ts";
import { reviewSetup, REVIEW_NOW, REVIEW_OWNER } from "./support-memory-review.ts";
const day = "2026-10-30";
test("atomic user limit: 40 concurrent reservations admit exactly ten and roll global quota back", async () => {
  const { db } = await reviewSetup();
  const results = await Promise.all(Array.from({ length: 40 }, () => reserveFreeModel(db, REVIEW_OWNER, day)));
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal((await readFreeModelUsage(db, REVIEW_NOW)).days[0]!.requests, 10);
});
test("atomic global limit: concurrent distinct students cannot exceed 950", async () => {
  const { db } = await reviewSetup();
  db.sqlite.exec(`INSERT INTO free_model_usage(day,purpose,requests) VALUES('${day}','memory_review',949)`);
  const results = await Promise.all(Array.from({ length: 20 }, (_, n) => reserveFreeModel(db, `u${n}`, day)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await readFreeModelUsage(db, REVIEW_NOW)).days[0]!.requests, 950);
});
test("800 warning is persisted and emitted once; 429 melts down the UTC day without recording failure", async () => {
  const { db } = await reviewSetup(); const logs: unknown[] = [];
  db.sqlite.exec(`INSERT INTO free_model_usage(day,purpose,requests) VALUES('${day}','memory_review',799)`);
  await Promise.all([reserveFreeModel(db, "a", day, (...args) => logs.push(args)), reserveFreeModel(db, "b", day, (...args) => logs.push(args))]);
  assert.equal(logs.length, 1);
  await recordFreeModelFailure(db, day, true);
  assert.equal(await reserveFreeModel(db, "c", day), false);
  const row = (await readFreeModelUsage(db, REVIEW_NOW)).days[0]!;
  assert.deepEqual([row.requests, row.failures, row.rate_limited], [801, 0, 1]);
  assert.equal(await reserveFreeModel(db, "a", "2026-10-31"), true);
});
test("seven UTC days include empty days; ordinary failures tracked separately", async () => {
  const { db } = await reviewSetup();
  await reserveFreeModel(db, "a", day); await recordFreeModelFailure(db, day, false);
  const usage = await readFreeModelUsage(db, REVIEW_NOW);
  assert.equal(usage.days.length, 7); assert.equal(usage.days[0]!.failures, 1);
  assert.equal(usage.average, 1 / 7); assert.equal(usage.days[6]!.day, "2026-10-24");
});
test("fenced accounts cannot reserve; transaction does not burn global quota", async () => {
  const { db } = await reviewSetup();
  db.sqlite.exec(`INSERT INTO study_domain_account_fences(user_id,reason,created_at) VALUES('a','deleting','2026-10-30T00:00:00.000Z')`);
  await assert.rejects(reserveFreeModel(db, "a", day), /study_account_fenced/);
  assert.equal((await readFreeModelUsage(db, REVIEW_NOW)).days[0]!.requests, 0);
});

test("429 preserves real requests; subsequent reservations change neither counter and next UTC day resumes", async () => {
  const { db } = await reviewSetup();
  assert.equal(await reserveFreeModel(db, REVIEW_OWNER, day), true);
  await recordFreeModelFailure(db, day, true);
  assert.equal(await reserveFreeModel(db, REVIEW_OWNER, day), false);
  assert.equal(await reserveFreeModel(db, "another", day), false);
  assert.equal((await readFreeModelUsage(db, REVIEW_NOW)).days[0]!.requests, 1);
  assert.equal((db.sqlite.prepare("SELECT requests FROM memory_review_user_usage WHERE user_id=? AND day=?").get(REVIEW_OWNER, day) as any).requests, 1);
  assert.equal((db.sqlite.prepare("SELECT count(*) n FROM memory_review_user_usage WHERE user_id='another'").get() as any).n, 0);
  assert.equal(await reserveFreeModel(db, REVIEW_OWNER, "2026-10-31"), true);
});
