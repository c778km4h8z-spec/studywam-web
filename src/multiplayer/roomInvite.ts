import { normalizeInviteCode } from "../../shared/multiplayer.ts";

/** Invite links always point at the production site, whatever page they were made on. */
export const INVITE_LINK_BASE = "https://studywam.com/teammates";

export const inviteLink = (code: string): string => `${INVITE_LINK_BASE}?join=${encodeURIComponent(normalizeInviteCode(code))}`;

/** What "copy" puts on the clipboard: the 6-character code and nothing else. */
export const inviteCopyText = (code: string): string => normalizeInviteCode(code);

/** The share sheet's text, and the clipboard fallback when there is no share sheet: message, then the link. */
export const inviteShareFallbackText = (message: string, code: string): string => `${message}\n${inviteLink(code)}`;

type ShareNavigator = { share?: (data: { title?: string; text?: string; url?: string }) => Promise<void>; clipboard?: { writeText: (text: string) => Promise<void> } };
export type ShareOutcome = "shared" | "copied" | "cancelled" | "failed";

/** Share through the system sheet when there is one; otherwise copy the message with the link. */
export async function shareInvite(nav: ShareNavigator | undefined, input: { code: string; title: string; message: string }): Promise<ShareOutcome> {
  if (nav?.share) {
    try { await nav.share({ title: input.title, text: input.message, url: inviteLink(input.code) }); return "shared"; }
    catch (cause) { if ((cause as { name?: string } | null)?.name === "AbortError") return "cancelled"; }
  }
  if (!nav?.clipboard) return "failed";
  try { await nav.clipboard.writeText(inviteShareFallbackText(input.message, input.code)); return "copied"; }
  catch { return "failed"; }
}
