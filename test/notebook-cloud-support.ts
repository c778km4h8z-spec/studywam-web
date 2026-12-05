// In-memory Supabase boundary; production handlers, validation and sync run unchanged.
type Row = Record<string, any>;
import { memoryBackupRpc } from "./cloud-backup-cas-support.ts";
export class NotebookCloudClient {
  tables: Record<string, Row[]> = {
    usage_entitlements: ["user-a", "user-b"].map((user_id) => ({ user_id, plan_key: "pro", unlocked: false,
      period_ends_at: "2027-01-01T00:00:00.000Z" })),
    payment_orders: [], study_records: [], study_backup_sync_state: [],
  };
  from(table: string) { return new NotebookQuery(this, table); }
  async rpc(name: string, args: Record<string, any>) { return memoryBackupRpc(this.tables, name, args); }
}
class NotebookQuery {
  client: NotebookCloudClient;
  table: string;
  filters: ((row: Row) => boolean)[] = [];
  orders: { column: string; ascending: boolean }[] = [];
  rangeValue: [number, number] | null = null;
  limitValue: number | null = null;
  updateValue: Row | null = null;
  constructor(client: NotebookCloudClient, table: string) { this.client = client; this.table = table; }
  select() { return this; }
  eq(key: string, value: unknown) { this.filters.push((row) => row[key] === value); return this; }
  in(key: string, values: unknown[]) { this.filters.push((row) => values.includes(row[key])); return this; }
  is(key: string, value: unknown) { return this.eq(key, value); }
  not(key: string, operator: string, value: unknown) {
    if (operator !== "is") throw new Error("unexpected filter");
    this.filters.push((row) => row[key] !== value); return this;
  }
  gt(key: string, value: string) { this.filters.push((row) => key === "id" ? row[key] > value : Date.parse(row[key]) > Date.parse(value)); return this; }
  or(expression: string) {
    const since = expression.match(/^updated_at\.gt\.(.+),record_type\.eq\.notebook$/)?.[1];
    if (!since) throw new Error("unexpected OR filter");
    this.filters.push((row) => row.record_type === "notebook" || Date.parse(row.updated_at) > Date.parse(since));
    return this;
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.orders.push({ column, ascending: options.ascending !== false }); return this;
  }
  range(from: number, to: number) { this.rangeValue = [from, to]; return this; }
  limit(value: number) { this.limitValue = value; return this; }
  update(value: Row) { this.updateValue = value; return this; }
  execute(): { data: Row[]; error: null } {
    let rows = (this.client.tables[this.table] || []).filter((row) => this.filters.every((filter) => filter(row)));
    if (this.updateValue) {
      rows.forEach((row) => Object.assign(row, structuredClone(this.updateValue)));
      return { data: [], error: null };
    }
    rows = structuredClone(rows);
    for (const { column, ascending } of [...this.orders].reverse()) rows.sort((a, b) => {
      const compare = (a[column] ?? "") < (b[column] ?? "") ? -1 : (a[column] ?? "") > (b[column] ?? "") ? 1 : 0;
      return ascending ? compare : -compare;
    });
    if (this.rangeValue) rows = rows.slice(this.rangeValue[0], this.rangeValue[1] + 1);
    if (this.limitValue !== null) rows = rows.slice(0, this.limitValue);
    return { data: rows, error: null };
  }
  async maybeSingle() { return { data: this.execute().data[0] || null, error: null }; }
  async upsert(input: Row | Row[]) {
    const rows = Array.isArray(input) ? input : [input];
    const target = this.client.tables[this.table];
    for (const row of rows) {
      const index = target.findIndex((old) => old.user_id === row.user_id && (this.table !== "study_records"
        || (old.record_type === row.record_type && old.local_id === row.local_id)));
      const next = { id: index < 0 ? `row-${target.length}` : target[index].id, ...structuredClone(row) };
      if (index < 0) target.push(next); else target[index] = next;
    }
    return { data: null, error: null };
  }
  then(resolve: (value: ReturnType<NotebookQuery["execute"]>) => unknown, reject?: (reason: unknown) => unknown) {
    return Promise.resolve(this.execute()).then(resolve, reject);
  }
}
