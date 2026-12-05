import test from 'node:test';
import assert from 'node:assert/strict';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import { mcpWidgetHarness, cardStamp } from './helpers/mcpWidgetHarness.ts';
import { alice, bob } from './helpers/mcpHarness.ts';
import { pullRecords } from '../cloudflare/api/backup/store.ts';
import { createCloudBackupHandler } from '../cloudflare/api/handlers/cloud-backup.ts';

test('full pull recovers a widget grade committed after the previous query snapshot for both pilot and ordinary clients', async () => {
  const h = await mcpWidgetHarness();
  let interleave = true, observedFilter = '';
  const client = {
    from(table: string) {
      if (table === 'study_backup_sync_state') return { upsert: async () => ({ error: null }) };
      let owner = '', filter = '', start = 0, end = 200;
      const run = async () => {
        observedFilter = filter;
        const stamp = filter.match(/updated_at\.gt\.([^,]+)/)?.[1];
        const sql = `select * from study_records where user_id=$1${stamp ? " and (updated_at>$2 or record_type='notebook'" + (filter.includes('record_type.eq.flashcard') ? " or record_type='flashcard'" : '') + ')' : ''} order by updated_at,id limit ${end - start + 1} offset ${start}`;
        const rows = (await h.db.query<Record<string, unknown>>(sql, stamp ? [owner, stamp] : [owner])).rows;
        // Query sees the old row. The grade commits before the response time.
        if (interleave) {
          interleave = false;
          const args = { cardId: 'card', expectedUpdatedAt: cardStamp, operationId: 'interleaved_grade_001', choice: 'know', timeZone: 'UTC', source: 'widget_click' };
          const cap = (await h.service.prepare(args))._meta!.reviewGrant!.token;
          await h.service.grade({ ...args, token: cap });
        }
        return { data: rows.map(row => ({ ...row, updated_at: (row.updated_at as Date).toISOString(), created_at: (row.created_at as Date).toISOString() })), error: null };
      };
      const query = { select: () => query, eq: (_column: string, value: string) => { owner = value; return query; },
        or: (value: string) => { filter = value; return query; }, order: () => query,
        range: (a: number, b: number) => { start = a; end = b; return query; }, then: (resolve: (result: unknown) => unknown, reject: (error: unknown) => unknown) => run().then(resolve, reject) };
      return query;
    },
  } as unknown as SupabaseClient;
  const now = () => new Date(Date.now() + 1000);
  try {
    const first = await pullRecords(client, alice, {}, now);
    assert.equal(first.records[0].payload.reviewCount, 2);
    const closed = await pullRecords(client, alice, { since: first.syncedAt, includeWidgetReviews: true }, now);
    assert.equal(closed.records[0].payload.reviewCount, 3); assert.equal(closed.pullMode, 'full');
    assert.equal(observedFilter, '');
    const pilot = await pullRecords(client, alice, { since: first.syncedAt }, now, true);
    assert.equal(pilot.records[0].payload.reviewCount, 3); assert.equal(pilot.pullMode, 'full'); assert.equal(observedFilter, '');
    const foreign = await pullRecords(client, bob, { since: first.syncedAt }, now, true);
    assert.deepEqual(foreign.records, []);
  } finally { await h.db.close(); }
});

test('backup handler full recovery keeps verified identity scope independently of pilot gates and request flags', async () => {
  const h = await mcpWidgetHarness(); let filters: string[] = [];
  const client = {
    rpc: async (name: string) => { assert.equal(name, 'study_backup_prune_history'); return { data: 0, error: null }; },
    from(table: string) {
      if (table === 'study_backup_sync_state') return { upsert: async () => ({ error: null }) };
      const query = { select: () => query, eq: () => query, is: () => query, order: () => query, in: () => query,
        or: (value: string) => { filters.push(value); return query; }, range: () => query,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve) };
      return query;
    },
  } as unknown as SupabaseClient;
  const handler = createCloudBackupHandler({ getClient: () => client, requireUser: async () => ({ id: alice } as User), getProductMode: async () => 'all_free' });
  const request = () => new Request('https://study.test/api/cloud-backup', { method: 'POST', body: JSON.stringify({ action: 'pull', since: cardStamp, includeWidgetReviews: true, userId: bob }) });
  try {
    for (const [flag, mode, list, allowed] of [[undefined, 'all', undefined, false], ['true', 'off', undefined, false],
      ['true', 'allowlist', JSON.stringify([bob]), false], ['true', 'allowlist', JSON.stringify([alice]), true]] as const) {
      h.env.STUDY_MCP_WIDGETS_ENABLED = flag; h.env.STUDY_MCP_LEARNING_WRITES_MODE = mode; h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS = list;
      filters = [];
      assert.equal((await handler(request(), h.env)).status, 200);
      assert.deepEqual(filters, [], `full pulls do not use a timestamp or pilot filter (pilot=${allowed})`);
    }
  } finally { await h.db.close(); }
});
