export interface IdempotentBillingRpcClient {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{
    data?: unknown;
    error?: unknown;
    status?: unknown;
  }>;
}

export interface BillingRpcDiagnostics {
  billingRpc: string;
  dbCode: string | null;
  dbHttpStatus: number | null;
  migrationError: boolean;
}

type BillingRpcErrorShape = {
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  name?: unknown;
  message?: unknown;
};

const TRANSIENT_SQLSTATES = new Set([
  "40001", // serialization_failure
  "40P01", // deadlock_detected
  "55P03", // lock_not_available
  "53300", // too_many_connections
  "57014", // query_canceled / statement timeout
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
]);
const TRANSIENT_POSTGREST_CODES = new Set(["PGRST000", "PGRST001", "PGRST002", "PGRST003"]);

const MIGRATION_CODES = new Set([
  "42P01", // undefined_table
  "42883", // undefined_function
  "PGRST202", // function missing from schema cache
  "PGRST204", // column missing from schema cache
  "PGRST205", // table missing from schema cache
]);

const PERMANENT_ERROR_TEXT = /permission denied|not authorized|violates .*constraint|check constraint|foreign key constraint|unique constraint|does not exist|schema cache|could not find the function|invalid input syntax/i;
const NETWORK_ERROR_TEXT = /fetch failed|network|socket|connection reset|connection refused|temporar|timed? ?out|timeout|aborted/i;

function safeIdentifier(value: unknown): string | null {
  return typeof value === "string" && /^[a-zA-Z0-9._:-]{1,96}$/.test(value)
    ? value
    : null;
}

/** Attach only allow-listed billing and ledger identifiers to an application error. */
export function addTokenBillingDiagnostics(
  target: object,
  source: unknown = {},
  rpcName: unknown = null,
  ledgerRow: unknown = null,
): object {
  const targetRecord = target as Record<string, unknown>;
  const sourceRecord = source && typeof source === "object" ? source as Record<string, unknown> : {};
  const rowRecord = ledgerRow && typeof ledgerRow === "object" ? ledgerRow as Record<string, unknown> : {};
  const billingRpc = safeIdentifier(sourceRecord.billingRpc || rpcName);
  const dbCode = safeIdentifier(sourceRecord.dbCode || sourceRecord.code);
  const dbHttpStatus = Number(sourceRecord.dbHttpStatus ?? sourceRecord.status);
  if (billingRpc) targetRecord.billingRpc = billingRpc;
  if (dbCode) targetRecord.dbCode = dbCode;
  if (Number.isInteger(dbHttpStatus) && dbHttpStatus >= 100 && dbHttpStatus <= 599) {
    targetRecord.dbHttpStatus = dbHttpStatus;
  }
  const ledgerStatus = safeIdentifier(rowRecord.status || sourceRecord.ledgerStatus);
  const ledgerReason = safeIdentifier(rowRecord.reason || sourceRecord.ledgerReason);
  if (ledgerStatus) targetRecord.ledgerStatus = ledgerStatus;
  if (ledgerReason) targetRecord.ledgerReason = ledgerReason;
  return target;
}

function safeHttpStatus(error: BillingRpcErrorShape): number | null {
  const value = Number(error.status ?? error.statusCode);
  return Number.isInteger(value) && value >= 100 && value <= 599 ? value : null;
}

function migrationError(error: BillingRpcErrorShape, dbCode: string | null, status: number | null): boolean {
  if (dbCode && MIGRATION_CODES.has(dbCode)) return true;
  if (dbCode) return false;
  if (status === 404) return true;
  return typeof error.message === "string"
    && /schema cache|could not find the function|function .* does not exist|relation .* does not exist/i.test(error.message);
}

function transientError(error: BillingRpcErrorShape, dbCode: string | null, status: number | null): boolean {
  if (dbCode) {
    return dbCode.startsWith("08") || TRANSIENT_SQLSTATES.has(dbCode) || TRANSIENT_POSTGREST_CODES.has(dbCode);
  }
  if (migrationError(error, dbCode, status)) return false;
  const message = typeof error.message === "string" ? error.message : "";
  if (PERMANENT_ERROR_TEXT.test(message)) return false;
  if (status !== null) return [408, 425, 429, 500, 502, 503, 504].includes(status);
  const name = typeof error.name === "string" ? error.name : "";
  return name === "TypeError" || name === "FetchError" || NETWORK_ERROR_TEXT.test(message);
}

function diagnosticsFor(error: unknown, rpcName: string, responseStatus?: unknown): BillingRpcDiagnostics {
  const source = error && typeof error === "object" ? error as BillingRpcErrorShape : {};
  const status = safeHttpStatus(source) ?? safeHttpStatus({ status: responseStatus });
  const dbCode = safeIdentifier(source.code);
  return {
    billingRpc: safeIdentifier(rpcName) || "unknown_rpc",
    dbCode,
    dbHttpStatus: status,
    migrationError: migrationError(source, dbCode, status),
  };
}

export class TokenBillingRpcError extends Error implements BillingRpcDiagnostics {
  readonly billingRpc: string;
  readonly dbCode: string | null;
  readonly dbHttpStatus: number | null;
  readonly migrationError: boolean;

  constructor(diagnostics: BillingRpcDiagnostics) {
    super("Token billing RPC failed");
    this.name = "TokenBillingRpcError";
    this.billingRpc = diagnostics.billingRpc;
    this.dbCode = diagnostics.dbCode;
    this.dbHttpStatus = diagnostics.dbHttpStatus;
    this.migrationError = diagnostics.migrationError;
  }
}

const DEFAULT_RETRY_DELAYS_MS = [200, 600] as const;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/**
 * Retry only the four SQL-idempotent token ledger operations. Each attempt
 * receives the same reservation key and argument object. Returned business
 * rows are never retried; only transient transport/Postgres errors are.
 */
export async function callIdempotentTokenBillingRpc<TData = unknown>(
  client: IdempotentBillingRpcClient,
  rpcName: string,
  args: Record<string, unknown>,
  options: {
    delay?: (milliseconds: number) => Promise<void>;
  } = {},
): Promise<{ data: TData | undefined; error: TokenBillingRpcError | null }> {
  const delay = options.delay || wait;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let result: { data?: TData; error?: unknown; status?: unknown };
    try {
      result = await client.rpc(rpcName, args) as { data?: TData; error?: unknown; status?: unknown };
    } catch (cause) {
      const diagnostics = diagnosticsFor(cause, rpcName);
      const shape = cause && typeof cause === "object" ? cause as BillingRpcErrorShape : {};
      if (attempt < 3 && transientError(shape, diagnostics.dbCode, diagnostics.dbHttpStatus)) {
        await delay(DEFAULT_RETRY_DELAYS_MS[attempt - 1]);
        continue;
      }
      return { data: undefined, error: new TokenBillingRpcError(diagnostics) };
    }

    if (!result?.error) return { data: result?.data, error: null };
    const diagnostics = diagnosticsFor(result.error, rpcName, result.status);
    const shape = result.error && typeof result.error === "object"
      ? result.error as BillingRpcErrorShape
      : {};
    if (attempt < 3 && transientError(shape, diagnostics.dbCode, diagnostics.dbHttpStatus)) {
      await delay(DEFAULT_RETRY_DELAYS_MS[attempt - 1]);
      continue;
    }
    return { data: result.data, error: new TokenBillingRpcError(diagnostics) };
  }

  return {
    data: undefined,
    error: new TokenBillingRpcError({
      billingRpc: safeIdentifier(rpcName) || "unknown_rpc",
      dbCode: null,
      dbHttpStatus: null,
      migrationError: false,
    }),
  };
}
