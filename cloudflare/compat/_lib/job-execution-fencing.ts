import { jobsServerCopy } from "../../../shared/copy/serverJobs.ts";
export const EXECUTION_LOST_REASON = "execution_lost";

type AnyRecord = Record<string, any>;

export type ExecutionFence = {
  jobId: string;
  executionAttempt: number;
  recordRpc: string;
  settlementRpc: string;
  releaseRpc: string;
};

export function executionLostError(message = jobsServerCopy.executionMoved) {
  return Object.assign(new Error(message), {
    reason: EXECUTION_LOST_REASON,
    executionLost: true,
  });
}

export function isExecutionLost(error: unknown): boolean {
  const candidate = error as AnyRecord | null;
  return candidate?.executionLost === true
    || candidate?.reason === EXECUTION_LOST_REASON;
}

function validAttempt(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0;
}

function applyOwnershipFilters(
  query: any,
  table: string,
  jobId: string,
  executionAttempt: number,
  {
    expectedStatus,
    expectedStatuses,
    providerNotStarted = false,
  }: {
    expectedStatus?: string;
    expectedStatuses?: string[];
    providerNotStarted?: boolean;
  } = {},
) {
  if (!validAttempt(executionAttempt)) {
    throw executionLostError(`Job ${table}/${jobId} has no valid execution epoch`);
  }
  let scoped = query
    .eq("id", jobId)
    .eq("attempt_count", executionAttempt);
  if (expectedStatus) scoped = scoped.eq("status", expectedStatus);
  else if (Array.isArray(expectedStatuses) && expectedStatuses.length > 0) {
    scoped = scoped.in("status", expectedStatuses);
  }
  if (providerNotStarted) scoped = scoped.is("provider_started_at", null);
  return scoped;
}

export async function updateOwnedJob(
  client: any,
  table: string,
  jobId: string,
  executionAttempt: number,
  fields: AnyRecord,
  {
    now = () => new Date(),
    expectedStatus,
    expectedStatuses,
    providerNotStarted = false,
  }: {
    now?: () => Date;
    expectedStatus?: string;
    expectedStatuses?: string[];
    providerNotStarted?: boolean;
  } = {},
): Promise<AnyRecord> {
  const query = applyOwnershipFilters(
    client.from(table).update({ ...fields, updated_at: now().toISOString() }),
    table,
    jobId,
    executionAttempt,
    { expectedStatus, expectedStatuses, providerNotStarted },
  );
  const result = await query.select("*").maybeSingle();
  if (result.error) throw result.error;
  if (!result.data) throw executionLostError();
  return result.data;
}

export async function updateOwnedJobIfCurrent(
  client: any,
  table: string,
  jobId: string,
  executionAttempt: number,
  fields: AnyRecord,
  options: {
    now?: () => Date;
    expectedStatus?: string;
    expectedStatuses?: string[];
    providerNotStarted?: boolean;
  } = {},
): Promise<AnyRecord | null> {
  const now = options.now || (() => new Date());
  const query = applyOwnershipFilters(
    client.from(table).update({ ...fields, updated_at: now().toISOString() }),
    table,
    jobId,
    executionAttempt,
    options,
  );
  const result = await query.select("*").maybeSingle();
  if (result.error) throw result.error;
  return result.data || null;
}

export function executionAttemptOf(job: AnyRecord): number {
  const rawValue = job?.executionAttempt ?? job?.attempt_count;
  const value = rawValue === undefined || rawValue === null || rawValue === ""
    ? 0
    : Number(rawValue);
  if (!Number.isInteger(value) || value < 0) throw executionLostError();
  return value;
}

export function rpcOwnedRow(data: unknown): AnyRecord | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row === "object" && !Array.isArray(row)
    ? row as AnyRecord
    : null;
}

export function requireOwnedRpcRow(data: unknown): AnyRecord {
  const row = rpcOwnedRow(data);
  if (!row) throw executionLostError();
  return row;
}
