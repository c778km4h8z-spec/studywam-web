import test from "node:test";
import assert from "node:assert/strict";
import { maintainTeammateRounds, ROUND_MAINTENANCE_STALE_MS } from "../cloudflare/api/teammates/roundMaintenance.ts";
import { deleteRound, indexRound, listIndexedRounds, readRound, writeRound } from "../cloudflare/api/teammates/roundStore.ts";
import { ROUND_JOB_TTL_MS } from "../shared/teammateRoundJob.ts";
import { AT, OWNER, memoryBucket, memoryQueue, roundJob } from "./support-teammate-round.ts";

const T0 = Date.parse(AT);
const ROUND = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
async function store(bucket: any, n: number, change: (job: any) => void = () => {}) {
  const job = roundJob({}, value => { value.id = ROUND(n); change(value); });
  await writeRound(bucket, OWNER, job);
  await indexRound(bucket, OWNER, job.id);
  return job;
}

test("Submitting indexes a round; deleting it removes the index too", async () => {
  const bucket = memoryBucket() as any;
  await store(bucket, 1);
  assert.deepEqual(await listIndexedRounds(bucket), [{ ownerId: OWNER, roundId: ROUND(1) }]);
  await deleteRound(bucket, OWNER, ROUND(1));
  assert.deepEqual(await listIndexedRounds(bucket), []);
  assert.equal(bucket.objects.size, 0);
});

test("Maintenance removes expired rounds and dangling index entries, and re-queues stalled running rounds", async () => {
  const bucket = memoryBucket() as any, queue = memoryQueue();
  await store(bucket, 1);                                                             // running, stalled
  await store(bucket, 2, job => { job.status = "done"; });                            // finished, not merged yet: kept
  await store(bucket, 3, job => { job.updatedAt = new Date(T0 - ROUND_JOB_TTL_MS).toISOString(); job.createdAt = job.updatedAt; }); // expired
  await indexRound(bucket, OWNER, ROUND(4));                                          // its round is gone (account deleted)
  await store(bucket, 5, job => { job.updatedAt = new Date(T0 + ROUND_MAINTENANCE_STALE_MS).toISOString(); }); // running, recent
  bucket.objects.set("someone/else.json", { text: "{}", etag: "x" });                 // not a round: untouched
  const result = await maintainTeammateRounds({ R2_CONVERSATIONS: bucket, STUDY_JOBS: queue } as any, new Date(T0 + ROUND_MAINTENANCE_STALE_MS + 1));
  assert.deepEqual(result, { checked: 5, removed: 2, requeued: 1 });
  assert.deepEqual(queue.sent, [{ message: { family: "teammate_round", ownerId: OWNER, roundId: ROUND(1) } }]);
  assert.ok(await readRound(bucket, OWNER, ROUND(2)));
  assert.equal(await readRound(bucket, OWNER, ROUND(3)), null);
  assert.deepEqual((await listIndexedRounds(bucket)).map(item => item.roundId).sort(), [ROUND(1), ROUND(2), ROUND(5)].sort());
  assert.ok(bucket.objects.has("someone/else.json"));
});

test("Without the bucket maintenance does nothing", async () => {
  assert.deepEqual(await maintainTeammateRounds({} as any), { checked: 0, removed: 0, requeued: 0 });
});
