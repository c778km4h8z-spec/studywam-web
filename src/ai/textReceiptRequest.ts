import { textReceiptsCopy } from '../copy/textReceipts.ts';

type Dependencies = {
  owner: string | null;
  generationKey?: string;
  signal?: AbortSignal;
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  confirm?: (message: string) => boolean;
};
/** Keep a confirmed regeneration's identity across reloads, scoped to account.
 * Only metadata is persisted; the original conversation key is hashed locally.
 */
export async function textReceiptRequest<T>(send: (key?: string) => Promise<T>, options: Dependencies): Promise<T> {
  const { generationKey, owner, signal } = options;
  if (!generationKey || !owner) return send(generationKey);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(generationKey));
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const storageKey = `studywam-account-v1:${owner}:text-receipt:${hash}`;
  const storage = () => options.storage || window.localStorage;
  const localError = () => Object.assign(new Error(textReceiptsCopy.storageFailed), { reason: 'study_text_storage_failed' });
  let key: string;
  try { key = storage().getItem(storageKey) || generationKey; } catch { throw localError(); }
  signal?.throwIfAborted();
  try { return await send(key); }
  catch (error) {
    const reason = (error as { reason?: string })?.reason;
    if (reason !== 'study_text_completed' && reason !== 'study_text_uncertain') throw error;
    signal?.throwIfAborted();
    const confirm = options.confirm || ((message: string) => window.confirm(message));
    if (!confirm(reason === 'study_text_completed' ? textReceiptsCopy.completed : textReceiptsCopy.uncertain)) throw error;
    signal?.throwIfAborted();
    const next = crypto.randomUUID();
    // Persist BEFORE sending; storage failure must not create an untrackable call.
    try { storage().setItem(storageKey, next); } catch { throw localError(); }
    return send(next);
  }
}
