import { createHash } from "node:crypto";
import { createSupabasePaymentRepository } from "./_lib/payment-repository.js";
import { getSupabaseAdminClient } from "./_lib/supabase.js";

const DEFAULT_BATCH_SIZE = 25;
const MAX_BATCH_SIZE = 100;
const DAY_MS = 86_400_000;

type MaintenanceClient = ReturnType<typeof getSupabaseAdminClient>;
type PaymentRepository = ReturnType<typeof createSupabasePaymentRepository>;

type MaintenanceSummary = {
  expired: number;
  expiryFailed: number;
  proofsDeleted: number;
  proofCleanupFailed: number;
  operationsDeleted: number;
  operationsCleanupSkipped: boolean;
  taskFailures: string[];
};

function boundedBatchSize(value: unknown) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isInteger(parsed) && parsed > 0
    ? Math.min(parsed, MAX_BATCH_SIZE)
    : DEFAULT_BATCH_SIZE;
}

function stableValue(prefix: string, orderId: string) {
  return createHash("sha256").update(`${prefix}:${orderId}`).digest("hex");
}

function rpcRows<T>(response: { data: T[] | null; error: unknown }, task: string): T[] {
  if (response.error) throw Object.assign(new Error(`${task}_failed`), { cause: response.error });
  return response.data || [];
}

function rpcNumber(response: { data: number | null; error: unknown }, task: string): number {
  if (response.error) throw Object.assign(new Error(`${task}_failed`), { cause: response.error });
  return Number(response.data || 0);
}

function errorName(cause: unknown) {
  return cause instanceof Error ? cause.name : "Error";
}

export async function runPaymentMaintenance({
  client = getSupabaseAdminClient(),
  repository = createSupabasePaymentRepository(client),
  batchSize = boundedBatchSize(process.env.PAYMENT_MAINTENANCE_BATCH_SIZE),
  operationRetentionDays = process.env.PAYMENT_OPERATION_RETENTION_DAYS,
  now = () => new Date(),
}: {
  client?: MaintenanceClient;
  repository?: PaymentRepository;
  batchSize?: number;
  operationRetentionDays?: unknown;
  now?: () => Date;
} = {}): Promise<MaintenanceSummary> {
  const size = boundedBatchSize(batchSize);
  const summary: MaintenanceSummary = {
    expired: 0,
    expiryFailed: 0,
    proofsDeleted: 0,
    proofCleanupFailed: 0,
    operationsDeleted: 0,
    operationsCleanupSkipped: true,
    taskFailures: [],
  };

  try {
    const due = rpcRows<{ order_id: string }>(
      await client.rpc("payment_orders_expiry_due", { p_batch_size: size }),
      "expiry_query",
    );
    for (const row of due) {
      try {
        await repository.expirePaymentOrder({
          operationId: stableValue("payment-maintenance-expire", row.order_id),
          requestDigest: stableValue("payment-maintenance-expire-request", row.order_id),
          orderId: row.order_id,
        });
        summary.expired += 1;
      } catch (cause) {
        summary.expiryFailed += 1;
        console.error("[payment-maintenance] order expiry deferred", {
          orderId: row.order_id,
          errorName: errorName(cause),
        });
      }
    }
  } catch (cause) {
    summary.taskFailures.push("expiry");
    console.error("[payment-maintenance] expiry task failed", { errorName: errorName(cause) });
  }

  try {
    const due = rpcRows<{
      order_id: string;
      proof_path: string;
      canonical_path: string;
    }>(
      await client.rpc("payment_proof_cleanup_due", {
        p_batch_size: size,
        p_include_policy_pending: false,
      }),
      "proof_cleanup_query",
    );
    for (const row of due) {
      try {
        if (!row.proof_path || row.proof_path !== row.canonical_path) {
          throw new Error("invalid_proof_path");
        }
        // The repository treats Storage Not Found as success. Business state
        // was committed before this best-effort cleanup and is never reverted.
        await repository.deleteProof(row.proof_path);
        await repository.markPaymentProofDeleted(row.order_id);
        summary.proofsDeleted += 1;
      } catch (cause) {
        summary.proofCleanupFailed += 1;
        try {
          await repository.recordPaymentProofCleanupFailure(row.order_id);
        } catch (metadataCause) {
          console.error("[payment-maintenance] proof cleanup metadata deferred", {
            orderId: row.order_id,
            errorName: errorName(metadataCause),
          });
        }
        console.error("[payment-maintenance] proof cleanup deferred", {
          orderId: row.order_id,
          errorName: errorName(cause),
        });
      }
    }
  } catch (cause) {
    summary.taskFailures.push("proof_cleanup");
    console.error("[payment-maintenance] proof cleanup task failed", { errorName: errorName(cause) });
  }

  const retentionDays = Number.parseInt(String(operationRetentionDays || ""), 10);
  if (Number.isInteger(retentionDays) && retentionDays > 0) {
    summary.operationsCleanupSkipped = false;
    try {
      const cutoff = new Date(now().getTime() - retentionDays * DAY_MS).toISOString();
      summary.operationsDeleted = rpcNumber(
        await client.rpc("cleanup_payment_operations_due", {
          p_before: cutoff,
          p_batch_size: size,
        }),
        "operations_cleanup",
      );
    } catch (cause) {
      summary.taskFailures.push("operations_cleanup");
      console.error("[payment-maintenance] operations cleanup task failed", {
        errorName: errorName(cause),
      });
    }
  }

  return summary;
}
