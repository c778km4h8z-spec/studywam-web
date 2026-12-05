import type { SupabaseClient } from '@supabase/supabase-js';
import { textReceiptServerCopy as copy } from '../../../shared/copy/serverTextReceipts.ts';

type Client = Pick<SupabaseClient, 'rpc'>;
function failure(reason: string, message: string, statusCode = 409) {
  return Object.assign(new Error(message), { reason, statusCode });
}
const unavailable = () => failure('study_text_receipt_unavailable', copy.unavailable, 503);
export type TextReceipt = Awaited<ReturnType<typeof claimTextReceipt>>;
export async function claimTextReceipt(client: Client, userId: string, requestKey: unknown, now = Date.now) {
  if (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 512) {
    throw failure('study_text_key_invalid', copy.invalid, 400);
  }
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(requestKey));
  const key = Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  const token = crypto.randomUUID();
  const args = { p_user: userId, p_key: key, p_token: token };
  const rpc = async (name: string, extra = {}) => {
    try {
      const { data, error } = await client.rpc(`study_text_receipt_${name}`, { ...args, ...extra }).abortSignal(AbortSignal.timeout(8_000));
      if (error) throw unavailable();
      return data;
    } catch { throw unavailable(); }
  };
  const rows = await rpc('claim');
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) throw unavailable();
  if (row.status === 'completed') throw failure('study_text_completed', copy.completed);
  if (row.status === 'needs_reconcile' || (row.status === 'failed' && row.dispatch_started_at)
    || (row.dispatch_started_at && now() - Date.parse(row.heartbeat_at) > 90_000)) {
    throw failure('study_text_uncertain', copy.uncertain);
  }
  if (row.execution_token !== token) throw failure('study_generation_in_progress', copy.running);
  const expires = Date.parse(row.expires_at);
  if (!Number.isFinite(expires) || expires - now() < 60_000) throw unavailable();
  let timer: ReturnType<typeof setInterval> | undefined;
  let heartbeat: Promise<unknown> = Promise.resolve();
  let finished = false;
  let began = false;
  return {
    async begin() {
      if (expires - now() < 60_000 || await rpc('begin') !== true) throw unavailable();
      began = true;
      timer = setInterval(() => {
        heartbeat = heartbeat.then(() => rpc('heartbeat')).catch(() => {
          console.error('[text-receipt]', { action: 'heartbeat_failed' });
        });
      }, 15_000);
      (timer as { unref?: () => void }).unref?.();
    },
    remainingMs() {
      const remaining = expires - now() - 30_000;
      if (!began || remaining <= 1_000) throw unavailable();
      return remaining;
    },
    async finish(success: boolean, billingStatus?: string) {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      await heartbeat;
      const billing = billingStatus === 'settled' ? 'settled' : billingStatus === 'released' ? 'released'
        : success && !billingStatus ? 'skipped' : 'unknown';
      const status = success ? 'completed' : began && billing === 'unknown' ? 'needs_reconcile' : 'failed';
      try {
        if (await rpc('finish', { p_status: status, p_billing_status: billing }) !== true) throw unavailable();
      } catch {
        // Keep the dispatch marker. A missing completion receipt must never
        // turn a delivered answer into an automatic second provider call.
        console.error('[text-receipt]', { action: 'finish_failed' });
      }
    },
  };
}

export async function expireTextReceipts(client: Client) {
  const { error } = await client.rpc('expire_study_text_receipts');
  if (error) throw new Error('text_receipt_cleanup_failed');
}
