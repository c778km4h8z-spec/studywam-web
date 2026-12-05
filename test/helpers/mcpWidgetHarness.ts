import { readFile } from 'node:fs/promises';
import { learningStateHarness } from './learningStateHarness.ts';
import { alice } from './mcpHarness.ts';
import { contentHash, canonicalSession, type ConversationDocument } from '../../shared/conversationCloud.ts';
import { LearningService } from '../../cloudflare/api/mcp/learning.ts';
import { LearningWidgetService } from '../../cloudflare/api/mcp/widgets.ts';
import { handleMcp } from '../../cloudflare/api/mcp/server.ts';

export const widgetStubHtml = '<!doctype html><html><body>Review widget fixture</body></html>';

export const cardStamp = '2026-10-10T12:00:00.000Z';
export const cardPayload = { id: 'card', front: 'Which operation undoes adding two?', back: 'Subtract two from both sides.',
  subject: 'math', chapter: 'Equations', notebookId: 'book', sectionId: 'section', updatedAt: cardStamp,
  easiness: 2.5, repetition: 2, interval: 6, reviewCount: 2, nextReview: '2026-10-12', status: 'active',
  selfClaim: { source: 'student' }, sourceConversationId: 'native-conversation', privateField: 'PRIVATE_EXTRA' };

export async function mcpWidgetHarness() {
  const h = await learningStateHarness();
  await h.db.exec('drop table study_records; create function auth.uid() returns uuid language sql as $$ select null::uuid $$; alter table account_restrictions add column deleting boolean default false;');
  for (const file of ['supabase_cloud_backup.sql', 'supabase_notebooks.sql', 'supabase_mcp_review_widgets.sql'])
    await h.db.exec(await readFile(new URL(`../../${file}`, import.meta.url), 'utf8'));
  await h.seed('card', 'flashcard', cardPayload);
  await h.db.query('update study_records set updated_at=$1', [cardStamp]);
  const assetRequests: Request[] = [];
  h.env.ASSETS = { fetch: async request => {
    assetRequests.push(new Request(request));
    return new Response(widgetStubHtml, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  } };
  const original = h.client.rpc;
  let writes = 0, loseResponse = false;
  h.client.rpc = (name: string, p: Record<string, unknown>) => {
    if (!['prepare_mcp_review', 'grade_mcp_review'].includes(name)) return original(name, p);
    writes++;
    const keys = ['user_id', 'client_id', 'operation_id', 'card_id', 'expected_updated_at', 'time_zone', 'choice', 'token_hash', ...(name === 'grade_mcp_review' ? ['patch'] : [])];
    const promise = (async () => {
      try {
        const result = await h.db.query<{ value: Record<string, unknown> }>(`select ${name}(${keys.map((_, i) => `$${i + 1}`).join(',')}) as value`, keys.map(k => p[`p_${k}`]));
        if (name === 'grade_mcp_review' && loseResponse) { loseResponse = false; return { data: null, error: new Error('Lost response after commit') }; }
        return { data: result.rows[0]!.value, error: null };
      } catch (error) { return { data: null, error }; }
    })();
    return Object.assign(promise, { abortSignal: () => promise });
  };
  const document: ConversationDocument = { schemaVersion: 1, imageMode: 'text', assets: [], session: canonicalSession({
    id: 'native-conversation', historyType: 'chat', subject: 'math', createdAt: cardStamp, updatedAt: cardStamp,
    messages: [{ id: 'msg-100-user', role: 'user', displayText: 'I subtract two from both sides.' },
      { id: 'msg-101-assistant', role: 'assistant', displayText: 'Good.', evaluation: { schemaVersion: 1, targetMessageId: 'msg-100-user', source: 'ai', verdict: 'got_it' } }],
  }) };
  const archive = new LearningService(async () => ({ ok: true, document }), 'https://study.test');
  return { ...h, assetRequests, archive, document, service: new LearningWidgetService(h.client, alice, h.env.STUDY_MCP_CLIENT_ID!, archive),
    writes: () => writes, loseResponse: () => { loseResponse = true; } };
}

export async function seedWidgetToken(h: Awaited<ReturnType<typeof mcpWidgetHarness>>, token: string, user = alice, scope = 'study:read study:write') {
  await h.db.query('insert into study_mcp_tokens values($1,$2,$3,$4,$5,$6,$7)', [await contentHash(token), user,
    h.env.STUDY_MCP_CLIENT_ID, 'https://study.test', 'https://study.test/mcp', scope, new Date(Date.now() + 3600000).toISOString()]);
}

export async function widgetHttp(h: Awaited<ReturnType<typeof mcpWidgetHarness>>, token: string, method: string, params: unknown = {}) {
  const response = await handleMcp(new Request('https://study.test/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), h.env, () => h.client);
  return { status: response.status, data: await response.json() as { result?: Record<string, any>; error?: unknown } };
}
