/**
 * Compare learning memories in Supabase and D1 (docs/D1_MIGRATION_PLAN.md section 3, steps 3-4).
 *
 * Reports first any user with two active rows sharing a fingerprint in the source (D1 cannot hold them), then
 * per-user row counts, rows missing or extra on either side, and SHA-256 comparisons per row: content+status+
 * fingerprint, and separately kind/source/subject/evidence/the deleted and previous fields, created_at. Rows that are tombstones on
 * both sides but were cleared by the 30-day purge on only one side are counted as informational.
 * Prints statistics and short (8 character) ids only, never content. Exit code 1 when anything differs.
 *
 * WHEN: after the copy while writes are frozen, and again after the cutover. Reading production data needs the
 * user's approval for this run.
 * RUN (online, after approval): same variables as copy-learning-memories.ts
 *   node --experimental-strip-types scripts/d1/verify-learning-memories.ts --confirm-online
 */
import { verifyMemories, type MemoryEndpoint, type VerifyReport } from "./learningMemories.ts";
import { connectOnline } from "./online.ts";

export async function verifyLearningMemories(supabase: MemoryEndpoint, d1: MemoryEndpoint, options: { pageSize?: number; log?: (line: string) => void } = {}): Promise<VerifyReport> {
  return verifyMemories(supabase, d1, options);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { supabase, d1 } = await connectOnline(process.argv.slice(2));
  const report = await verifyLearningMemories(supabase, d1, { log: console.log });
  process.exitCode = report.ok ? 0 : 1;
}
