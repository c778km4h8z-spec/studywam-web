/** Offline-testable H2 history backfill.
 * Online use needs separate user approval for pausing HISTORY_SEARCH_ENABLED, draining in-flight index writes,
 * this single backfill run, and later restoring the switch. Keep index writers frozen throughout the run.
 * D1 REST batch is sequential: an interrupted run can leave partial rows. Keep writers frozen and rerun failures.
 * Supabase keyset pages are a scan, not a snapshot; changes to directory rows can require another scan.
 *
 * After those approvals, from the repository root:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... CF_ACCOUNT_ID=... CF_D1_DATABASE_ID=... CF_API_TOKEN=... \
 *   node --experimental-strip-types scripts/d1/backfill-conversation-index.ts --confirm-online --confirm-index-writes-frozen
 * Optional: R2_CONVERSATIONS_BUCKET=... (defaults to studywam-candidate-conversations), --page-size=100 (1–200).
 * Without both flags the CLI refuses before creating clients or reading production data. This file never changes a switch.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { D1DatabaseLike } from "../../cloudflare/api/types.ts";
import { indexableConversation, indexableTeammatesDocument, indexConversation } from "../../cloudflare/api/history/index.ts";
import { contentHash, conversationId, hashPattern, MAX_CONVERSATION_BYTES, validateConversation } from "../../shared/conversationCloud.ts";
import { isTeammatesCloudId, validateTeammatesDocument } from "../../shared/teammatesCloud.ts";
import { createD1HttpDatabase } from "./adapters.ts";

export type ConversationPointer = { user_id: string; conversation_id: string; revision: number; content_hash: string; object_key: string };
export type Cursor = Pick<ConversationPointer, "user_id" | "conversation_id">;
export type BackfillReport = { read: number; indexed: number; noText: number; missing: number; badPath: number; badHash: number; badDocument: number; readFailed: number; indexFailed: number };
export type BackfillPorts = {
  page(cursor: Cursor | null, limit: number): Promise<ConversationPointer[]>;
  readObject(key: string): Promise<Response>;
  db: D1DatabaseLike;
  index?: typeof indexConversation;
};
export const MAX_BACKFILL_PAGE = 200;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function validPointer(row: ConversationPointer): boolean {
  if (!UUID.test(row.user_id) || !hashPattern.test(row.content_hash) || !Number.isSafeInteger(row.revision) || row.revision < 1) return false;
  try { conversationId(row.conversation_id); } catch { return false; }
  return row.object_key === `${row.user_id}/documents/${row.content_hash}.json`;
}

export async function boundedObjectBytes(response: Response): Promise<Uint8Array> {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_CONVERSATION_BYTES) throw new Error("object_too_large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("object_empty");
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > MAX_CONVERSATION_BYTES) { await reader.cancel(); throw new Error("object_too_large"); }
      parts.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

export async function backfillConversationIndex(ports: BackfillPorts, pageSize = 100): Promise<BackfillReport> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_BACKFILL_PAGE) throw new Error("invalid_page_size");
  const report: BackfillReport = { read: 0, indexed: 0, noText: 0, missing: 0, badPath: 0, badHash: 0, badDocument: 0, readFailed: 0, indexFailed: 0 };
  let cursor: Cursor | null = null;
  const pageEnds = new Set<string>();
  while (true) {
    const rows = await ports.page(cursor, pageSize);
    if (!Array.isArray(rows) || rows.length > pageSize) throw new Error("invalid_page");
    if (!rows.length) return report;
    const pageRows = new Set<string>();
    for (const row of rows) {
      const key = `${row.user_id}\0${row.conversation_id}`;
      if (pageRows.has(key) || cursor && key === `${cursor.user_id}\0${cursor.conversation_id}`) throw new Error("unstable_page");
      pageRows.add(key);
      cursor = { user_id: row.user_id, conversation_id: row.conversation_id };
      report.read++;
      if (!validPointer(row)) { report.badPath++; continue; }
      let response: Response;
      try { response = await ports.readObject(row.object_key); }
      catch { report.readFailed++; continue; }
      if (response.status === 404) { report.missing++; continue; }
      if (!response.ok) { report.readFailed++; continue; }
      let bytes: Uint8Array;
      try { bytes = await boundedObjectBytes(response); }
      catch { report.readFailed++; continue; }
      if (await contentHash(bytes) !== row.content_hash) { report.badHash++; continue; }
      let indexable;
      try {
        const document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        if (isTeammatesCloudId(row.conversation_id)) {
          validateTeammatesDocument(row.conversation_id, document);
          indexable = indexableTeammatesDocument(document);
        } else {
          validateConversation(document);
          if (document.session.id !== row.conversation_id) throw new Error("conversation_identity_mismatch");
          indexable = indexableConversation(document);
        }
      } catch { report.badDocument++; continue; }
      if (!indexable) { report.noText++; continue; } // Roster/head have no searchable content or prior index.
      if (!indexable.messages.length) report.noText++; // A now-empty ordinary conversation must clear older rows.
      try { await (ports.index ?? indexConversation)(ports.db, row.user_id, row.conversation_id, row.revision, indexable); report.indexed++; }
      catch { report.indexFailed++; }
    }
    const end = `${cursor!.user_id}\0${cursor!.conversation_id}`;
    if (pageEnds.has(end)) throw new Error("unstable_page");
    pageEnds.add(end);
    if (rows.length < pageSize) return report;
  }
}

export function backfillHasErrors(report: BackfillReport): boolean {
  return report.missing + report.badPath + report.badHash + report.badDocument + report.readFailed + report.indexFailed > 0;
}

/** This check runs before reading environment variables or creating clients. */
export function requireOnlineConfirmation(args: string[]): void {
  if (!args.includes("--confirm-online")) throw new Error("Refusing to connect: get the user's approval for this run, then pass --confirm-online.");
  if (!args.includes("--confirm-index-writes-frozen")) throw new Error("Refusing to connect: freeze history index writers, then pass --confirm-index-writes-frozen.");
}

export function supabaseConversationPage(client: SupabaseClient): BackfillPorts["page"] {
  return async (cursor, limit) => {
    const base = () => client.from("study_conversations").select("user_id,conversation_id,revision,content_hash,object_key");
    if (cursor) {
      const same = await base().eq("user_id", cursor.user_id).gt("conversation_id", cursor.conversation_id)
        .order("conversation_id", { ascending: true }).limit(limit);
      if (same.error || !Array.isArray(same.data)) throw new Error("supabase_read_failed");
      if (same.data.length === limit) return same.data as ConversationPointer[];
      const later = await base().gt("user_id", cursor.user_id).order("user_id", { ascending: true })
        .order("conversation_id", { ascending: true }).limit(limit - same.data.length);
      if (later.error || !Array.isArray(later.data)) throw new Error("supabase_read_failed");
      return [...same.data, ...later.data] as ConversationPointer[];
    }
    const first = await base().order("user_id", { ascending: true }).order("conversation_id", { ascending: true }).limit(limit);
    if (first.error || !Array.isArray(first.data)) throw new Error("supabase_read_failed");
    return first.data as ConversationPointer[];
  };
}

export function cloudflareR2Reader(config: { accountId: string; bucket: string; apiToken: string; fetch?: typeof fetch }): BackfillPorts["readObject"] {
  const doFetch = config.fetch ?? fetch;
  return (key) => doFetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(config.accountId)}/r2/buckets/${encodeURIComponent(config.bucket)}/objects/${key.split("/").map(encodeURIComponent).join("/")}`,
    { method: "GET", headers: { Authorization: `Bearer ${config.apiToken}` } });
}

export async function runBackfillCli(args: string[], env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): Promise<BackfillReport> {
  requireOnlineConfirmation(args);
  const need = (name: string) => { const value = env[name]; if (!value) throw new Error(`missing environment variable ${name}`); return value; };
  const pageFlag = args.find(arg => arg.startsWith("--page-size="));
  const pageSize = pageFlag ? Number(pageFlag.slice("--page-size=".length)) : 100;
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_BACKFILL_PAGE) throw new Error("invalid_page_size");
  const accountId = need("CF_ACCOUNT_ID"), apiToken = need("CF_API_TOKEN");
  const client = createClient(need("SUPABASE_URL"), need("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const db = createD1HttpDatabase({ accountId, databaseId: need("CF_D1_DATABASE_ID"), apiToken, fetch: fetcher as any });
  return backfillConversationIndex({ page: supabaseConversationPage(client), readObject: cloudflareR2Reader({ accountId,
    bucket: env.R2_CONVERSATIONS_BUCKET || "studywam-candidate-conversations", apiToken, fetch: fetcher }), db }, pageSize);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  try {
    const report = await runBackfillCli(process.argv.slice(2));
    console.log(JSON.stringify(report)); // Counts only; never print account IDs, keys, or document content.
    if (backfillHasErrors(report)) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error && /^(Refusing to connect|missing environment variable|invalid_page_size)/.test(error.message) ? error.message : "backfill_failed");
    process.exitCode = 1;
  }
}
