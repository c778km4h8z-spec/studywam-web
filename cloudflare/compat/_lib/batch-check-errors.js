import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
const MISSING_SCHEMA_CODES = new Set(["42P01", "42883", "PGRST202", "PGRST205"]);

export function isBatchCheckSchemaMissing(error) {
  return MISSING_SCHEMA_CODES.has(String(error?.code || "").toUpperCase());
}

export function publicBatchCheckError(error, fallbackMessage) {
  if (isBatchCheckSchemaMissing(error)) {
    return {
      statusCode: 503,
      reason: "database_migration_required",
      message: jobsServerCopy.serverUpgrading,
    };
  }
  const statusCode = Number(error?.statusCode) || 500;
  const exposeMessage = statusCode >= 400 && statusCode < 500;
  return {
    statusCode,
    reason: error?.reason || "internal_error",
    // 4xx messages are validation/product copy authored by this service. A 5xx
    // may contain Supabase/provider details, so only expose its stable reason.
    message: exposeMessage ? error.message : fallbackMessage,
  };
}
