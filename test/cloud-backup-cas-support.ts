/** Local DB boundary for Worker contract tests; real SQL is tested separately. */
type Row = Record<string, any>;
export function memoryBackupRpc(tables: Record<string, Row[]>, name: string, args: Record<string, any>) {
  const rows = tables.study_records;
  if (name === "study_backup_prune_history") {
    const active = rows.filter((row) => row.user_id === args.p_user_id && row.record_type === "history" && !row.deleted_at)
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || String(b.id).localeCompare(String(a.id)));
    for (const row of active.slice(30)) Object.assign(row, { subject: null, payload: {}, deleted_at: args.p_deleted_at, updated_at: args.p_deleted_at });
    return { data: Math.max(0, active.length - 30), error: null };
  }
  if (name !== "study_backup_compare_and_set") throw new Error(`Unexpected RPC ${name}`);
  const index = rows.findIndex((row) => row.user_id === args.p_user_id && row.record_type === args.p_record_type && row.local_id === args.p_local_id);
  const current = index < 0 ? null : rows[index];
  const fields = ["id", "subject", "payload", "deleted_at", "updated_at", "created_at"];
  const matched = current ? args.p_expected && fields.every((key) => JSON.stringify(current[key] ?? null) === JSON.stringify(args.p_expected[key] ?? null)) : !args.p_expected;
  if (!matched) return { data: { applied: false }, error: null };
  const next = { id: current?.id || `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`,
    user_id: args.p_user_id, record_type: args.p_record_type, local_id: args.p_local_id, ...structuredClone(args.p_record) };
  if (index < 0) rows.push(next); else rows[index] = next;
  return { data: { applied: true }, error: null };
}
