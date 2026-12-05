import type { CloudflareEnv } from '../types.ts';

type GateEnv = Pick<CloudflareEnv, 'STUDY_MCP_LEARNING_WRITES_MODE' | 'STUDY_MCP_LEARNING_WRITES_USER_IDS'>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Server-authenticated UUID only. No inferred mode or client-provided identity. */
export function learningWritesAllowed(env: GateEnv, authenticatedUserId: string): boolean {
  if (typeof authenticatedUserId !== 'string' || !uuid.test(authenticatedUserId)) return false;
  const mode = env.STUDY_MCP_LEARNING_WRITES_MODE;
  const raw = env.STUDY_MCP_LEARNING_WRITES_USER_IDS;
  // Full opening is a separate explicit choice; a leftover pilot list is ambiguous.
  if (mode === 'all') return raw === undefined;
  if (mode !== 'allowlist' || typeof raw !== 'string' || raw.length > 5000) return false;
  try {
    const ids: unknown = JSON.parse(raw);
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100
      || ids.some(id => typeof id !== 'string' || !uuid.test(id))) return false;
    const normalized = ids.map(id => (id as string).toLowerCase());
    if (new Set(normalized).size !== normalized.length) return false;
    return normalized.includes(authenticatedUserId.toLowerCase());
  } catch { return false; }
}

export interface LearningWriteGate {
  /** Re-evaluated for discovery and immediately before a write. */
  isAllowed: () => boolean;
  /** Re-authenticate token, account, entitlement and scope before accessing storage. */
  beforeWrite: () => Promise<void>;
}
