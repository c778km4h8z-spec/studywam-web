import test from "node:test";
import assert from "node:assert/strict";
import { runPaymentMaintenance } from "../cloudflare/compat/payment-maintenance-scheduled.ts";

function fixture({ expiryRows = [], cleanupRows = [], deleteFailures = 0 } = {}) {
  const calls = { rpc: [], expire: [], deleted: [], marked: [], failures: [] };
  let remainingDeleteFailures = deleteFailures;
  const client = {
    async rpc(name, args) {
      calls.rpc.push({ name, args });
      if (name === "payment_orders_expiry_due") return { data: expiryRows, error: null };
      if (name === "payment_proof_cleanup_due") return { data: cleanupRows, error: null };
      if (name === "cleanup_payment_operations_due") return { data: 3, error: null };
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  const repository = {
    async expirePaymentOrder(input) { calls.expire.push(input); },
    async deleteProof(path) {
      calls.deleted.push(path);
      if (remainingDeleteFailures > 0) {
        remainingDeleteFailures -= 1;
        throw new Error("storage unavailable");
      }
    },
    async markPaymentProofDeleted(orderId) { calls.marked.push(orderId); },
    async recordPaymentProofCleanupFailure(orderId) { calls.failures.push(orderId); },
  };
  return { client, repository, calls };
}

test("scheduler 对过期订单使用稳定 operation key，重复轮次保持可重试", async () => {
  const f = fixture({ expiryRows: [{ order_id: "MSC-260910-ABC234" }] });
  const first = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });
  const second = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });

  assert.equal(first.expired, 1);
  assert.equal(second.expired, 1);
  assert.equal(f.calls.expire.length, 2);
  assert.equal(f.calls.expire[0].operationId, f.calls.expire[1].operationId);
  assert.equal(f.calls.expire[0].requestDigest, f.calls.expire[1].requestDigest);
});

test("proof 第一次删除失败保留 retry，第二次成功后标记 deleted", async () => {
  const order = {
    order_id: "MSC-260910-DEF345",
    proof_path: "user-1/MSC-260910-DEF345",
    canonical_path: "user-1/MSC-260910-DEF345",
  };
  const f = fixture({ cleanupRows: [order], deleteFailures: 1 });
  const first = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });
  const second = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });

  assert.equal(first.proofCleanupFailed, 1);
  assert.deepEqual(f.calls.failures, [order.order_id]);
  assert.equal(f.calls.marked.length, 1);
  assert.equal(f.calls.marked[0], order.order_id);
  assert.equal(second.proofsDeleted, 1);
});

test("单条 proof 失败不会阻止同一批次后续记录", async () => {
  const cleanupRows = [
    { order_id: "bad", proof_path: "wrong/path", canonical_path: "expected/path" },
    { order_id: "good", proof_path: "u/good", canonical_path: "u/good" },
  ];
  const f = fixture({ cleanupRows });
  const result = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });

  assert.equal(result.proofCleanupFailed, 1);
  assert.equal(result.proofsDeleted, 1);
  assert.deepEqual(f.calls.failures, ["bad"]);
  assert.deepEqual(f.calls.marked, ["good"]);
});

test("payment_operations 只有显式配置 retention 才按有限 batch 清理", async () => {
  const f = fixture();
  const skipped = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: null,
  });
  const enabled = await runPaymentMaintenance({
    client: f.client,
    repository: f.repository,
    operationRetentionDays: "30",
    batchSize: 12,
    now: () => new Date("2026-09-10T00:00:00.000Z"),
  });

  assert.equal(skipped.operationsCleanupSkipped, true);
  assert.equal(enabled.operationsCleanupSkipped, false);
  assert.equal(enabled.operationsDeleted, 3);
  const cleanupCall = f.calls.rpc.find((call) => call.name === "cleanup_payment_operations_due");
  assert.equal(cleanupCall.args.p_batch_size, 12);
  assert.equal(cleanupCall.args.p_before, "2026-08-11T00:00:00.000Z");
});
