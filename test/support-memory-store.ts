import type { MemoryRow, MemoryStore, StoreResult } from "../cloudflare/api/memory/service.ts";

/** 按 SQL 函数的规则实现的内存版，用来测服务与接口层。数据库本身的规则见 learning-memory-database.test.ts。 */
export function memoryStore() {
  const rows: (MemoryRow & { user: string; fingerprint: string; previous?: string; deleted_by?: string })[] = [];
  let seq = 0;
  const now = () => new Date(Date.UTC(2026, 8, 19, 0, 0, seq++)).toISOString();
  const find = (user: string, id: string) => rows.find((r) => r.user === user && r.id === id);
  const store: MemoryStore = {
    async listActive(user) { return rows.filter((r) => r.user === user && r.status === "active"); },
    async activeEvidence(user, id) { const row = find(user, id); return row?.status === "active" ? row.evidence : null; },
    async add(user, input, limit): Promise<StoreResult> {
      const same = rows.filter((r) => r.user === user && r.fingerprint === input.fingerprint);
      if (same.some((r) => r.status === "active")) return { ok: false, reason: "duplicate" };
      if (input.source === "ai" && same.length) return { ok: false, reason: "forgotten" };
      if (rows.filter((r) => r.user === user && r.status === "active").length >= limit) return { ok: false, reason: "limit_reached" };
      const row = { id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, "0")}`, user, source: input.source, kind: input.kind,
        subject: input.subject, content: input.content, fingerprint: input.fingerprint, evidence: input.evidence,
        status: "active" as const, created_at: now(), updated_at: now(), last_used_at: null };
      rows.push(row);
      return { ok: true, memory: row };
    },
    async update(user, id, actor, content, fingerprint) {
      const row = find(user, id);
      if (!row || row.status !== "active") return { ok: false, reason: "not_found" };
      if (actor === "ai" && row.source !== "ai") return { ok: false, reason: "forbidden" };
      row.previous = row.content || ""; row.content = content; row.fingerprint = fingerprint;
      return { ok: true, memory: row };
    },
    async remove(user, id, actor) {
      const row = find(user, id);
      if (!row || row.status !== "active") return { ok: false, reason: "not_found" };
      if (actor === "ai" && row.source !== "ai") return { ok: false, reason: "forbidden" };
      row.status = "deleted"; row.deleted_by = actor;
      return { ok: true, memory: row };
    },
    async undo(user, id, operation) {
      const row = find(user, id);
      if (!row) return { ok: false, reason: "not_found" };
      if (operation === "update" && row.previous === undefined) return { ok: false, reason: "nothing_to_undo" };
      if (operation === "update") { row.content = row.previous!; delete row.previous; }
      if (operation === "add") { row.status = "deleted"; row.deleted_by = "undo"; }
      if (operation === "forget") { if (row.deleted_by !== "ai") return { ok: false, reason: "nothing_to_undo" }; row.status = "active"; }
      return { ok: true, memory: row };
    },
    async clearAll(user) {
      const active = rows.filter((r) => r.user === user && r.status === "active");
      active.forEach((r) => { r.status = "deleted"; r.deleted_by = "user"; });
      return active.length;
    },
    async listPage(user, { subject, offset, limit }) {
      return rows.filter((r) => r.user === user && r.status === "active" && (!subject || r.subject === subject))
        .sort((a, b) => (a.id < b.id ? -1 : 1)).slice(offset, offset + limit + 1)
        .map((r) => ({ id: r.id, source: r.source, kind: r.kind, subject: r.subject, content: r.content, status: r.status, updated_at: r.updated_at }));
    },
    async exportPage(user, offset, limit) {
      return rows.filter((r) => r.user === user && r.status === "active").slice(offset, offset + limit)
        .map((r) => ({ source: r.source, kind: r.kind, subject: r.subject, content: r.content, evidence: r.evidence, created_at: r.created_at, updated_at: r.updated_at }));
    },
    async touch(user, ids, at) {
      rows.filter((r) => r.user === user && r.status === "active" && ids.includes(r.id)).forEach((r) => { r.last_used_at = at; });
    },
  };
  return { store, rows };
}

