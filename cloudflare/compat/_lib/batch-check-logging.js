// Batch-check jobs may carry photos and a student's private work in their
// payload.  Keep operational logs deliberately small and allow-listed: these
// records are for diagnosing lifecycle failures, never for reconstructing a
// request.

function safeIdentifier(value, maxLength = 160) {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized && /^[a-zA-Z0-9._:-]+$/.test(normalized)
    ? normalized.slice(0, maxLength)
    : null;
}

function safeInteger(value) {
  if (value === null || value === undefined || value === "") return null;
  return Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : null;
}

function safeBoolean(value) {
  return typeof value === "boolean" ? value : null;
}

export function classifyBatchCheckError(error) {
  const reason = String(error?.reason || error?.code || "");
  const upstreamStatus = Number.isInteger(error?.upstreamStatus)
    ? error.upstreamStatus
    : Number.isInteger(error?.workerStatus)
      ? error.workerStatus
      : null;

  let errorType = "internal_error";
  if (reason === "network_error" || reason === "batch_check_enqueue_unreachable") {
    errorType = "network_error";
  } else if (reason === "ai_provider_timeout") {
    errorType = "provider_timeout";
  } else if (reason === "ai_rate_limited" || upstreamStatus === 429) {
    errorType = "provider_429";
  } else if (upstreamStatus !== null && upstreamStatus >= 500) {
    errorType = "provider_5xx";
  } else if (["ai_output_truncated", "empty_ai_response", "invalid_response"].includes(reason)) {
    errorType = "invalid_response";
  } else if (["ai_output_invalid", "parse_error", "batch_check_parse_failed"].includes(reason)) {
    errorType = "parse_error";
  } else if (["worker_auth_required", "worker_secret_missing", "qwen_api_key_missing", "auth_error"].includes(reason)) {
    errorType = "auth_error";
  } else if (["provider_result_unknown", "needs_reconcile", "provider_result_unpersisted"].includes(reason)) {
    errorType = "needs_reconcile";
  }

  return {
    errorType,
    errorCode: safeIdentifier(reason),
    upstreamStatus,
    providerRequestId: safeIdentifier(error?.providerRequestId),
  };
}

export function logBatchCheckEvent(level, event, fields = {}) {
  const classified = fields.error ? classifyBatchCheckError(fields.error) : {};
  const record = {
    event: safeIdentifier(event),
    stage: safeIdentifier(fields.stage),
    jobId: safeIdentifier(fields.jobId),
    provider: safeIdentifier(fields.provider),
    providerModel: safeIdentifier(fields.providerModel),
    mode: safeIdentifier(fields.mode),
    attempt: safeInteger(fields.attempt),
    elapsedMs: safeInteger(fields.elapsedMs),
    errorName: safeIdentifier(fields.errorName || fields.error?.name),
    billingRpc: safeIdentifier(fields.billingRpc || fields.error?.billingRpc),
    dbCode: safeIdentifier(fields.dbCode || fields.error?.dbCode || fields.error?.code),
    dbHttpStatus: safeInteger(fields.dbHttpStatus ?? fields.error?.dbHttpStatus),
    ledgerStatus: safeIdentifier(fields.ledgerStatus || fields.error?.ledgerStatus),
    ledgerReason: safeIdentifier(fields.ledgerReason || fields.error?.ledgerReason),
    errorType: fields.errorType || classified.errorType || null,
    errorCode: safeIdentifier(fields.errorCode) || classified.errorCode || null,
    parseFailureCode: safeIdentifier(fields.parseFailureCode || fields.error?.parseFailureCode),
    upstreamStatus: safeInteger(fields.upstreamStatus) ?? classified.upstreamStatus ?? null,
    providerRequestId: safeIdentifier(fields.providerRequestId) || classified.providerRequestId || null,
    providerResponseReceived: safeBoolean(fields.providerResponseReceived),
    providerUsagePresent: safeBoolean(fields.providerUsagePresent),
  };
  // Production logs intentionally omit error messages and stacks because an
  // upstream/DB error may reflect private request data. Local development may
  // opt into the stack for diagnosis without changing the production record.
  if (process.env.CONTEXT === "dev" && typeof fields.error?.stack === "string") {
    console.error("[batch-check][dev-stack]", fields.error.stack);
  }
  // JSON.stringify omits undefined but we intentionally retain nulls. A stable
  // shape makes log queries reliable without exposing prompts, image data,
  // auth headers, secrets, or provider error bodies.
  const logger = typeof console[level] === "function" ? console[level] : console.info;
  logger("[batch-check]", JSON.stringify(record));
  return record;
}
