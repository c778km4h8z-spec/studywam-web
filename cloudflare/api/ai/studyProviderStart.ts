import { executionLostError, rpcOwnedRow } from "../../compat/_lib/job-execution-fencing.ts";
import { timed } from "./deepseek-billing.js";
import { tokenBillingError, validateTokenProviderStartedRow } from "./deepseek-billing.js";

const RPC = "start_study_reply_provider_with_reservation";
let missingCombinedRpc = false;

type Reservation = { reservationKey: string; reservedCredits: number; status: string };
type CombinedRow = { job?: Record<string, unknown>; ledger?: Record<string, unknown> | null };

function isMissingCombinedRpc(error: Record<string, unknown>, responseStatus: unknown): boolean {
  const code = String(error.code || "");
  const status = Number(error.status ?? responseStatus);
  if (code === "PGRST202") return true;
  if (code === "42883") return String(error.message || "").includes(RPC);
  if (status === 404 && !code) return true;
  // Some proxies drop the PostgREST code; its message still names the cache miss.
  return !code && /could not find the function|schema cache/i.test(String(error.message || ""));
}

/** Returns null only when the additive migration is absent. */
export async function startStudyReplyProviderCombined(
  client: { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data?: unknown; error?: unknown; status?: unknown }> },
  job: { id: string; user_id: string },
  executionAttempt: number,
  payloadSnapshot: Record<string, unknown>,
  reservation: Reservation,
  provider: string,
  providerModel: string,
): Promise<Record<string, unknown> | null> {
  if (missingCombinedRpc) return null;
  let response: { data?: unknown; error?: unknown; status?: unknown };
  try { response = await timed("provider_start_combined", () => client.rpc(RPC, {
    p_job_id: job.id,
    p_user_id: job.user_id,
    p_execution_attempt: executionAttempt,
    p_provider: provider,
    p_provider_model: providerModel,
    p_reservation_key: reservation.reservationKey,
    p_reserved_credits: reservation.reservedCredits || null,
    p_request_payload: payloadSnapshot,
  })); } catch (error) { response = { error }; }
  if (response.error) {
    const error = response.error as Record<string, unknown>;
    if (isMissingCombinedRpc(error, response.status)) {
      missingCombinedRpc = true;
      return null;
    }
    // A ledger refusal raises to roll back the earlier job writes. Restore
    // its row so both paths use the same validation and public diagnostics.
    if (error.code === "P0001" && error.message === "study_provider_ledger_rejected") {
      try {
        const row = JSON.parse(String(error.details || ""));
        validateTokenProviderStartedRow(row, reservation);
      } catch (cause) {
        if ((cause as Record<string, unknown>)?.reason === "usage_service_error") throw cause;
      }
    }
    tokenBillingError(error, RPC);
  }
  const row = rpcOwnedRow(response.data) as CombinedRow | null;
  if (!row?.job) throw executionLostError();
  if (!row.job.cancel_requested_at) validateTokenProviderStartedRow(row.ledger, reservation);
  return row.job;
}

export function resetStudyProviderStartRpcForTest(): void {
  missingCombinedRpc = false;
}
