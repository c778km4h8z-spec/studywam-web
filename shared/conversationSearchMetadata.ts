import { canonicalSession, contentHash, hashPattern, stableJson, type ConversationDocument } from "./conversationCloud.ts";
import { searchStatusFrom, storedSearchStatus, type StoredSearchStatus } from "./webSearch.ts";

export const MAX_CONVERSATION_SEARCH_METADATA_BYTES = 64 * 1024;
export type ConversationSearchEntry = {
  messageId: string;
  role: "user" | "assistant";
  messageHash: string;
  webSearch?: true;
  /** "searched" is stored as an empty list: the database already accepts that shape, and no source is ever kept. */
  searchSources?: never[];
  searchStatus?: Exclude<StoredSearchStatus, "searched">;
};
/** The sidecar form of a message's status, and back. A non-empty list from an older writer also reads as searched. */
const entryFields = (status: StoredSearchStatus) => status === "searched" ? { searchSources: [] as never[] } : { searchStatus: status };
const entryStatus = (entry: { searchSources?: unknown; searchStatus?: unknown }): StoredSearchStatus | undefined =>
  Array.isArray(entry.searchSources) ? "searched" : storedSearchStatus(entry);
export type ConversationSearchMetadata = { schemaVersion: 1; entries: ConversationSearchEntry[] };
export function conversationSearchMetadataEnabled(env: { CONVERSATION_SEARCH_METADATA_ENABLED?: unknown }): boolean {
  return env.CONVERSATION_SEARCH_METADATA_ENABLED === "true";
}
export async function conversationMessageVersions(session: ConversationDocument["session"]): Promise<Record<string, string>> {
  return Object.fromEntries(await Promise.all(session.messages.map(async message => [message.id, await contentHash(stableJson(message))])));
}
function invalid(): never { throw new Error("invalid_conversation_search_metadata"); }
/** Only the search status is kept. A source list from an older writer is accepted and then dropped (it shows as
 * "searched"); queries, snippets and unknown fields fail closed. */
export function validateConversationSearchMetadata(value: unknown): asserts value is ConversationSearchMetadata {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const raw = value as Record<string, any>;
  if (raw.schemaVersion !== 1 || !Array.isArray(raw.entries) || Object.keys(raw).some(key => !["schemaVersion", "entries"].includes(key))
    || new TextEncoder().encode(stableJson(raw)).length > MAX_CONVERSATION_SEARCH_METADATA_BYTES) invalid();
  const ids = new Set<string>();
  for (const entry of raw.entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || typeof entry.messageId !== "string" || !entry.messageId || entry.messageId.length > 256
      || ids.has(entry.messageId) || !["user", "assistant"].includes(entry.role) || typeof entry.messageHash !== "string" || !hashPattern.test(entry.messageHash)
      || Object.keys(entry).some(key => !["messageId", "role", "messageHash", "webSearch", "searchSources", "searchStatus"].includes(key))) invalid();
    if (entry.role === "user") {
      if (entry.webSearch !== true || entry.searchSources !== undefined || entry.searchStatus !== undefined) invalid();
    } else {
      if (entry.webSearch !== undefined || (entry.searchSources === undefined && entry.searchStatus === undefined)) invalid();
      if (entry.searchSources !== undefined && !Array.isArray(entry.searchSources)) invalid();
      if (entry.searchStatus !== undefined && (entry.searchStatus === "searching" || searchStatusFrom(entry.searchStatus) !== entry.searchStatus)) invalid();
    }
    ids.add(entry.messageId);
  }
}
export async function buildConversationSearchMetadata(rawSession: any, wireSession: ConversationDocument["session"]): Promise<ConversationSearchMetadata | undefined> {
  const versions = await conversationMessageVersions(wireSession);
  const entries: ConversationSearchEntry[] = [];
  for (let index = 0; index < wireSession.messages.length; index++) {
    const message = wireSession.messages[index];
    const raw = rawSession.messages[index];
    const status = storedSearchStatus(raw);
    const fields = message.role === "user" ? (raw.webSearch === true ? { webSearch: true as const } : {}) : (status ? entryFields(status) : {});
    if (Object.keys(fields).length) entries.push({ messageId: message.id, role: message.role, messageHash: versions[message.id], ...fields });
  }
  if (!entries.length) return undefined;
  const metadata: ConversationSearchMetadata = { schemaVersion: 1, entries };
  validateConversationSearchMetadata(metadata);
  return metadata;
}
/** Old writers can advance a body without touching this table; stale versions are never displayed. */
export async function matchingConversationSearchMetadata(value: unknown, session: ConversationDocument["session"], requireAll = false): Promise<ConversationSearchMetadata> {
  validateConversationSearchMetadata(value);
  const versions = await conversationMessageVersions(session);
  const entries = value.entries.filter(entry => versions[entry.messageId] === entry.messageHash
    && session.messages.find(message => message.id === entry.messageId)?.role === entry.role);
  if (requireAll && entries.length !== value.entries.length) invalid();
  return { schemaVersion: 1, entries: entries.flatMap(entry => {
    if (entry.role === "user") return [entry];
    const status = entryStatus(entry);
    return status ? [{ messageId: entry.messageId, role: entry.role, messageHash: entry.messageHash, ...entryFields(status) }] : [];
  }) };
}
export function attachConversationSearchMetadata(session: ConversationDocument["session"], metadata: ConversationSearchMetadata): ConversationDocument["session"] {
  const byId = new Map(metadata.entries.map(entry => [entry.messageId, entry]));
  return { ...session, messages: session.messages.map(message => {
    const { webSearch: _webSearch, searchSources: _sources, searchStatus: _status, ...body } = message as typeof message & { searchSources?: unknown };
    const entry = byId.get(message.id), status = entry && entryStatus(entry);
    return { ...body, ...(entry?.webSearch ? { webSearch: true } : {}), ...(status ? { searchStatus: status } : {}) };
  }) };
}
/** An old local writer omits metadata. Retain cloud entries only for the identical full message. */
export async function preserveConversationSearchMetadata(remote: ConversationSearchMetadata | undefined, local: any): Promise<any> {
  if (!remote) return local;
  const matching = await matchingConversationSearchMetadata(remote, canonicalSession(local));
  const withRemote = attachConversationSearchMetadata(local, matching);
  return { ...local, messages: local.messages.map((message: any, index: number) => {
    // A new result supplies an entire per-message metadata snapshot. Omitted
    // failure status must clear an older status when new sources succeed.
    if (message.webSearch === true || storedSearchStatus(message)) return message;
    return { ...withRemote.messages[index], ...message };
  }) };
}
