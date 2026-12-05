import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  releaseTokenUsage,
  settleTokenUsage,
} from "../cloudflare/compat/_lib/deepseek-billing.js";
import {
  executionAttemptOf,
  isExecutionLost,
  updateOwnedJob,
} from "../cloudflare/compat/_lib/job-execution-fencing.ts";

type AnyRecord = Record<string, any>;
type Filter = [key: string, operator: "eq" | "in" | "is", value: unknown];

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const diagnosticPath = fileURLToPath(
  new URL("../claude/diagnostics/study-claim-delayed-response.ts", import.meta.url),
);
const diagnosticResultPath = fileURLToPath(
  new URL("../claude/diagnostics/study-claim-delayed-response.result.json", import.meta.url),
);

function ownedClient(initialRow: AnyRecord) {
  let row = { ...initialRow };
  const requests: AnyRecord[] = [];
  const client: AnyRecord = {
    requests,
    snapshot: () => ({ ...row }),
    from(table: string) {
      let changes: AnyRecord = {};
      const filters: Filter[] = [];
      const query: AnyRecord = {
        update(value: AnyRecord) {
          changes = value;
          return query;
        },
        eq(key: string, value: unknown) {
          filters.push([key, "eq", value]);
          return query;
        },
        in(key: string, values: unknown[]) {
          filters.push([key, "in", values]);
          return query;
        },
        is(key: string, value: unknown) {
          filters.push([key, "is", value]);
          return query;
        },
        select() {
          return query;
        },
        async maybeSingle() {
          requests.push({ table, changes: { ...changes }, filters: [...filters] });
          const matches = filters.every(([key, operator, value]) => {
            if (operator === "eq") return row[key] === value;
            if (operator === "in") return Array.isArray(value) && value.includes(row[key]);
            return value === null ? row[key] == null : row[key] === value;
          });
          if (!matches) return { data: null, error: null };
          row = { ...row, ...changes };
          return { data: { ...row }, error: null };
        },
      };
      return query;
    },
  };
  return client;
}

function job(overrides: AnyRecord = {}) {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    attempt_count: 2,
    status: "running",
    provider_started_at: null,
    heartbeat_at: "2026-09-11T00:00:00.000Z",
    ...overrides,
  };
}

async function assertExecutionLost(action: () => Promise<unknown>) {
  await assert.rejects(action, (error: unknown) => {
    assert.equal(isExecutionLost(error), true);
    return true;
  });
}

let diagnosticPromise: Promise<AnyRecord> | null = null;

function delayedClaimDiagnostic() {
  if (!diagnosticPromise) {
    diagnosticPromise = (async () => {
      await execFileAsync(
        process.execPath,
        ["--experimental-strip-types", diagnosticPath],
        { cwd: repoRoot, maxBuffer: 4 * 1024 * 1024 },
      );
      return JSON.parse(await readFile(diagnosticResultPath, "utf8")) as AnyRecord;
    })();
  }
  return diagnosticPromise;
}

const pricing = {
  provider: "deepseek",
  model: "deepseek-v4.1-flash",
  rates: {
    inputPerToken: 0.001,
    cachedInputPerToken: 0.001,
    outputPerToken: 0.001,
    reasoningPerToken: 0.001,
    imagePerToken: 0.001,
  },
  imageTokenReservePerImage: 4096,
  maxCompletionTokens: 384000,
};

function reservation() {
  return {
    reservationKey: "cf-job-001-reservation",
    reservedCredits: 100,
    status: "provider_started",
    usage: {
      quotaLimit: 1000,
      quotaUsed: 0,
      topupBalance: 0,
      usedCount: 0,
      topupGranted: 0,
    },
  };
}

test("CF-JOB-001 delayed claim response is fenced before provider dispatch", async () => {
  const evidence = await delayedClaimDiagnostic();
  assert.equal(evidence.fixed, true);
  assert.equal(evidence.reproduced, false);
  assert.equal(evidence.providerCallsForOneJob <= 1, true);
  assert.deepEqual(evidence.claimAttempts, [1, 2]);
});

test("CF-JOB-001 legitimate reclaim advances the epoch without a duplicate provider call", async () => {
  const evidence = await delayedClaimDiagnostic();
  assert.deepEqual(evidence.claimAttempts, [1, 2]);
  assert.equal(evidence.providerCallsForOneJob, 1);
  assert.deepEqual(evidence.workerStatuses, [202, 202]);
});

test("CF-JOB-001 normal single executor passes the provider-start gate once", async () => {
  const client = ownedClient(job({ attempt_count: 1 }));
  let providerCalls = 0;
  const gated = await updateOwnedJob(
    client,
    "study_reply_jobs",
    job({ attempt_count: 1 }).id,
    1,
    { provider_started_at: "2026-09-12T00:00:00.000Z" },
    { expectedStatus: "running", providerNotStarted: true },
  );
  providerCalls += 1;
  assert.equal(providerCalls, 1);
  assert.equal(gated.provider_started_at, "2026-09-12T00:00:00.000Z");
  assert.equal(client.snapshot().attempt_count, 1);
});

test("CF-JOB-001 stale heartbeat cannot refresh a newer executor", async () => {
  const client = ownedClient(job({ heartbeat_at: "2026-09-12T01:00:00.000Z" }));
  await assertExecutionLost(() => updateOwnedJob(
    client,
    "study_reply_jobs",
    job().id,
    1,
    { heartbeat_at: "2026-09-12T02:00:00.000Z" },
    { expectedStatus: "running" },
  ));
  assert.equal(client.snapshot().heartbeat_at, "2026-09-12T01:00:00.000Z");
});

test("CF-JOB-001 stale provider-start is fenced and does not call the provider", async () => {
  const client = ownedClient(job());
  let providerCalls = 0;
  await assertExecutionLost(async () => {
    const gated = await updateOwnedJob(
      client,
      "study_reply_jobs",
      job().id,
      1,
      { provider_started_at: "2026-09-12T03:00:00.000Z" },
      { expectedStatus: "running", providerNotStarted: true },
    );
    providerCalls += 1;
    return gated;
  });
  assert.equal(providerCalls, 0);
  assert.equal(client.snapshot().provider_started_at, null);
});

test("CF-JOB-001 stale success/completion cannot overwrite the current attempt", async () => {
  const client = ownedClient(job());
  await assertExecutionLost(() => updateOwnedJob(
    client,
    "study_reply_jobs",
    job().id,
    1,
    { status: "succeeded", response: { content: "stale" } },
    { expectedStatus: "running" },
  ));
  assert.equal(client.snapshot().status, "running");
  assert.equal(client.snapshot().response, undefined);
});

test("CF-JOB-001 stale failure cannot replace the current attempt", async () => {
  const client = ownedClient(job());
  await assertExecutionLost(() => updateOwnedJob(
    client,
    "study_reply_jobs",
    job().id,
    1,
    { status: "failed", error_reason: "stale_failure" },
    { expectedStatus: "running" },
  ));
  assert.equal(client.snapshot().status, "running");
  assert.equal(client.snapshot().error_reason, undefined);
});

test("CF-JOB-001 stale settlement handoff stops before billing mutation", async () => {
  const calls: AnyRecord[] = [];
  const client = {
    rpc(name: string, args: AnyRecord) {
      calls.push({ name, args });
      return Promise.resolve({ data: [], error: null });
    },
  };
  const executionFence = {
    jobId: job().id,
    executionAttempt: 1,
    recordRpc: "record_study_reply_provider_usage_if_owner",
    settlementRpc: "settle_study_reply_token_usage_if_owner",
    releaseRpc: "release_study_reply_token_usage_if_owner",
  };

  await assertExecutionLost(() => settleTokenUsage(
    client,
    "44444444-4444-4444-8444-444444444444",
    reservation(),
    { prompt_tokens: 100, completion_tokens: 20 },
    0,
    { pricing, executionFence },
  ));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, executionFence.recordRpc);
  assert.equal(calls[0].args.p_execution_attempt, 1);

  await assertExecutionLost(() => releaseTokenUsage(
    client,
    "44444444-4444-4444-8444-444444444444",
    reservation(),
    "stale_executor",
    { executionFence },
  ));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].name, executionFence.releaseRpc);
  assert.equal(calls[1].args.p_job_id, executionFence.jobId);
});

test("CF-JOB-001 current normal completion accepts only the current epoch", async () => {
  const client = ownedClient(job({ attempt_count: 3 }));
  const completed = await updateOwnedJob(
    client,
    "study_reply_jobs",
    job({ attempt_count: 3 }).id,
    executionAttemptOf(job({ attempt_count: 3 })),
    { status: "succeeded", response: { content: "current" } },
    { expectedStatus: "running" },
  );
  assert.equal(completed.status, "succeeded");
  assert.deepEqual(completed.response, { content: "current" });
  assert.equal(client.snapshot().attempt_count, 3);
});
