/**
 * Copy learning memories from Supabase to D1 (docs/D1_MIGRATION_PLAN.md section 3, step 3).
 *
 * WHEN: only after LEARNING_MEMORY_STORE has been set to `readonly` (writes frozen), and only with the user's
 * explicit approval for this run: it reads production Supabase data and writes the production D1 database.
 * Repeatable: rows are upserted by id with every column kept as is (id, deleted_*, previous_*, fingerprint,
 * last_used_at); timestamps become ISO strings ending in Z. If the same user has two active rows with one
 * fingerprint the run stops before writing anything and lists the groups (short ids only), unless
 * --skip-duplicates is passed, which copies only the oldest row of each group. Prints counts, never content.
 *
 * RUN (online, after approval):
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... CF_ACCOUNT_ID=... CF_D1_DATABASE_ID=... CF_API_TOKEN=... \
 *   node --experimental-strip-types scripts/d1/copy-learning-memories.ts --confirm-online [--skip-duplicates]
 * Without --confirm-online the script refuses to start. Tests call copyLearningMemories() with local databases.
 */
import { copyMemories, type CopyOptions, type CopyReport, type MemoryEndpoint } from "./learningMemories.ts";
import { connectOnline } from "./online.ts";

export async function copyLearningMemories(supabase: MemoryEndpoint, d1: MemoryEndpoint, options: CopyOptions = {}): Promise<CopyReport> {
  return copyMemories(supabase, d1, options);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const args = process.argv.slice(2);
  const { supabase, d1 } = await connectOnline(args);
  const report = await copyLearningMemories(supabase, d1, { onDuplicate: args.includes("--skip-duplicates") ? "skip" : "abort", log: console.log });
  console.log(`done: read ${report.read}, written ${report.written}, skipped duplicates ${report.skippedDuplicates}`);
}
