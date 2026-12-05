import { contentHash, hashPattern, type ConversationAsset } from "../../shared/conversationCloud.ts";

// Performance hints only, never an authorization source. The Worker rechecks
// entitlement, ownership, metadata AND bytes. No image bytes are cached here.
const accounts = new Map<string, Map<string, Pick<ConversationAsset, "hash" | "size" | "type">>>();
const versions = new WeakMap<object, { data: string; hash: Promise<string> }>();
export function setAttachmentReferenceCapability(ownerId: string, enabled: boolean) {
  if (!enabled) { accounts.delete(ownerId); return; }
  if (!accounts.has(ownerId)) {
    if (accounts.size >= 4) accounts.delete(accounts.keys().next().value!);
    accounts.set(ownerId, new Map());
  }
}
export function rememberConfirmedAttachments(ownerId: string, assets: Array<Pick<ConversationAsset, "hash" | "size" | "type">>) {
  const confirmed = accounts.get(ownerId);
  if (!confirmed) return;
  for (const asset of assets) {
    if (!hashPattern.test(asset.hash)) continue;
    if (confirmed.size >= 512 && !confirmed.has(asset.hash)) confirmed.delete(confirmed.keys().next().value!);
    confirmed.set(asset.hash, { hash: asset.hash, type: asset.type, size: asset.size });
  }
}
export function hasConfirmedAttachment(ownerId: string, hash: string, size: number, type: string) {
  const asset = accounts.get(ownerId)?.get(hash);
  return asset?.size === size && asset.type === type;
}
export function forgetConfirmedAttachments(ownerId: string, hashes: string[]) {
  for (const hash of hashes) accounts.get(ownerId)?.delete(hash);
}
export function attachmentOwnerFromToken(token: string): string | undefined {
  // Selection only. The server authenticates the token; never trust this ID
  // for storage keys or permissions. Unknown tokens retain the inline path.
  try {
    const claims = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof claims.sub === "string" ? claims.sub : undefined;
  } catch { return; }
}
async function imageHash(source: { data: string }) {
  let version = versions.get(source);
  if (!version || version.data !== source.data) {
    version = { data: source.data, hash: (async () => {
      const decoded = atob(source.data);
      return contentHash(Uint8Array.from(decoded, c => c.charCodeAt(0)));
    })() };
    versions.set(source, version);
  }
  return version.hash;
}
/** Transport-only copy. Canonical messages and job-deduplication input stay inline. */
export async function referenceStudyImages(messages: unknown[], ownerId: string | undefined): Promise<unknown[]> {
  const confirmed = ownerId ? accounts.get(ownerId) : undefined;
  if (!confirmed?.size) return messages;
  const result = [];
  for (const message of messages as any[]) {
    if (!Array.isArray(message?.content)) { result.push(message); continue; }
    const content = [];
    for (const block of message.content) {
      if (block?.type !== "image" || block.source?.type !== "base64" || typeof block.source.data !== "string") {
        content.push(block); continue;
      }
      const hash = await imageHash(block.source);
      const asset = confirmed.get(hash);
      content.push(asset && asset.type === block.source.media_type ? {
        type: "image", source: { type: "study_attachment", attachmentId: hash, media_type: asset.type, size: asset.size },
      } : block);
    }
    result.push({ ...message, content });
  }
  return result;
}
