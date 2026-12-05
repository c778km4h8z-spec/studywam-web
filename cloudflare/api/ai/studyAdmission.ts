import type { SupabaseClient } from "@supabase/supabase-js";
import { PLAN_CATALOG, featureForStudyMode, type PlanKey } from "../../../shared/billing.ts";
import { estimateProviderReservation } from "../../../shared/providerTokenBilling.ts";
import { accountBannedError, invalidSessionError } from "../supabase.ts";
import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
import { featureAccessUnavailableError, featureLockedError } from "../../compat/_lib/feature-access.ts";
import { reservationFromRow, tokenBillingError, tokenBillingUsage, throwTokenUsageAccessError, timed } from "./deepseek-billing.js";

export function featurePlansForMode(mode: string): PlanKey[] | null {
  const feature = featureForStudyMode(mode);
  return feature ? Object.values(PLAN_CATALOG).filter(plan => plan.features[feature]).map(plan => plan.key) : null;
}
export type ReservationRow = Record<string, unknown> & { ok: boolean; reservation_key: string; reserved_credits: number };
export type Admission =
  | { kind: "admitted"; productMode: "subscriptions"; row: ReservationRow; providerStarted: boolean }
  | { kind: "billing_skipped"; productMode: "all_free" }
  | { kind: "unavailable" };
let warnedMissing = false;

function missingAdmissionRpc(error: { code?: string; message?: string }): boolean {
  if (error.code !== "PGRST202" && !/Could not find the function/i.test(error.message || "")) return false;
  if (!warnedMissing) { console.warn("study_admission_rpc_missing"); warnedMissing = true; }
  return true;
}

function checkAccessRejection(row: Record<string, unknown> | null, mode: string): void {
  const feature = featureForStudyMode(mode);
  switch (row?.admission) {
    case "account_missing": throw Object.assign(invalidSessionError(), { statusCode: 401 });
    case "account_banned": throw Object.assign(accountBannedError(
      typeof row.ban_reason === "string" ? row.ban_reason : accountServerCopy.policyViolation,
    ), { statusCode: 403 });
    case "entitlement_missing": throw featureAccessUnavailableError(feature);
    case "feature_locked": throw featureLockedError(feature);
  }
}

export async function studyAccessDecision(client: Pick<SupabaseClient, "rpc">, userId: string, mode: string): Promise<"ok" | "billing_skipped" | "unavailable"> {
  const { data, error } = await timed("study_access_decision", () => client.rpc("study_access_decision", {
    p_target_user_id: userId, p_feature_plans: featurePlansForMode(mode),
  }));
  if (error) {
    if (missingAdmissionRpc(error)) return "unavailable";
    tokenBillingError(error);
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  checkAccessRejection(row, mode);
  if (row?.admission === "ok" || row?.admission === "billing_skipped") return row.admission;
  return tokenBillingError({ message: "Invalid access decision response" });
}

export async function admitStudyAnswer(client: Pick<SupabaseClient, "rpc" | "from">, input: {
  userId: string; mode: string; reservationKey: string; requestedModel: string;
  reservedCredits: number; provider: string; providerModel: string; markStarted: boolean;
}): Promise<Admission> {
  const { data, error } = await timed("admit_study_answer", () => client.rpc("admit_study_answer", {
    p_target_user_id: input.userId, p_feature_plans: featurePlansForMode(input.mode),
    p_reservation_key: input.reservationKey, p_requested_model: input.requestedModel,
    p_reserved_credits: input.reservedCredits, p_provider: input.provider,
    p_provider_model: input.providerModel, p_mark_started: input.markStarted,
  }));
  if (error) {
    if (missingAdmissionRpc(error)) return { kind: "unavailable" };
    tokenBillingError(error);
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  checkAccessRejection(row, input.mode);
  switch (row?.admission) {
    case "billing_skipped": return { kind: "billing_skipped", productMode: "all_free" };
    case "reservation_rejected":
      await throwTokenUsageAccessError(client, input.userId, row, tokenBillingUsage(row, input.requestedModel, "subscriptions"));
      break;
    case "ok":
      if (row.ok === true) return { kind: "admitted", productMode: "subscriptions", row: row as ReservationRow, providerStarted: row.provider_started === true };
  }
  return tokenBillingError(error || { message: "Invalid admission response" });
}

/** Share estimation and reservation conversion with the legacy billing path. */
export async function reserveAdmittedStudyAnswer(
  client: Pick<SupabaseClient, "rpc" | "from">,
  input: { userId: string; mode: string; modelKey: string; markStarted: boolean } & Parameters<typeof estimateProviderReservation>[0],
) {
  const estimate = estimateProviderReservation(input);
  const reservationKey = crypto.randomUUID();
  const admission = await admitStudyAnswer(client, {
    userId: input.userId, mode: input.mode, reservationKey, requestedModel: input.modelKey,
    reservedCredits: estimate.reservedCredits, provider: input.pricing.provider,
    providerModel: input.pricing.model, markStarted: input.markStarted,
  });
  if (admission.kind !== "admitted") return { admission, reservation: null };
  const reservation = reservationFromRow(admission.row, { estimate, pricing: input.pricing,
    maxTokens: input.maxTokens, modelKey: input.modelKey, productMode: admission.productMode, reservationKey });
  if (admission.providerStarted) reservation.status = "provider_started";
  return { admission, reservation };
}
