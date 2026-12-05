/**
 * Roll learning memories back from D1 to Supabase (docs/D1_MIGRATION_PLAN.md section 3, step 5).
 *
 * WHEN: after a cutover that must be undone. Set LEARNING_MEMORY_STORE to `readonly` first so D1 stops changing,
 * run this, run verify-learning-memories.ts, then set the variable back to `supabase`. Needs the user's explicit
 * approval for this run: it reads the production D1 database and writes production Supabase.
 * Same rules as the copy: upsert by id, every column kept, repeatable, counts only. A user who was deleted from
 * Supabase Auth in the meantime cannot get rows back (foreign key); the run stops and names the short id.
 *
 * RUN (online, after approval): same variables as copy-learning-memories.ts
 *   node --experimental-strip-types scripts/d1/reverse-learning-memories.ts --confirm-online [--skip-duplicates]
 */
import { copyMemories, type CopyOptions, type CopyReport, type MemoryEndpoint } from "./learningMemories.ts";
import { connectOnline } from "./online.ts";

export async function reverseLearningMemories(d1: MemoryEndpoint, supabase: MemoryEndpoint, options: CopyOptions = {}): Promise<CopyReport> {
  return copyMemories(d1, supabase, options);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const args = process.argv.slice(2);
  const { supabase, d1 } = await connectOnline(args);
  const report = await reverseLearningMemories(d1, supabase, { onDuplicate: args.includes("--skip-duplicates") ? "skip" : "abort", log: console.log });
  console.log(`done: read ${report.read}, written ${report.written}, skipped duplicates ${report.skippedDuplicates}`);
}
