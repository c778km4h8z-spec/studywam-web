import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mcpWidgetHarness, seedWidgetToken, widgetHttp, widgetStubHtml, cardStamp, cardPayload } from './helpers/mcpWidgetHarness.ts';
import { alice, bob } from './helpers/mcpHarness.ts';
import { LearningWidgetService, widgetReviewPatch, widgetSchemas } from '../cloudflare/api/mcp/widgets.ts';
import { createLearningServer } from '../cloudflare/api/mcp/server.ts';
import { MCP_WIDGET_URI } from '../shared/mcpWidgets.ts';
import { mcpWidgetsEnabled } from '../shared/runtimeFlags.ts';
import { transitionReviewCard, reviewCardQuality, selectReviewCardReason } from '../shared/reviewCard.ts';
import { sm2Update } from '../src/study/sm2.ts';
import { mergeCloudStudyRecords } from '../src/cloudStudySync.ts';
import { readWidgetData } from '../src/mcp-widgets/payload.ts';

const click = { cardId: 'card', expectedUpdatedAt: cardStamp, operationId: 'widget_review_000001', timeZone: 'UTC', choice: 'know' as const, source: 'widget_click' as const };

test('widget ingress accepts the same bounded record and node IDs that the service can return', () => {
  const id = 'a'.repeat(256);
  const card = readWidgetData({ structuredContent: { kind: 'review_card', locale: 'en', gradingEnabled: false, timeZone: 'UTC', notice: '',
    card: { id, front: 'Recall', back: 'Answer', subject: 'math', chapter: '', updatedAt: cardStamp, nextReview: null, reviewCount: 0, reason: { kind: 'new' } } } });
  assert.equal(card?.kind, 'review_card');
  const nodes = readWidgetData({ structuredContent: { kind: 'solution_nodes', locale: 'en', conversationId: id, notice: '', nextOffset: null,
    nodes: [{ id: 'n'.repeat(300), label: 'Step', state: 'open' }] } });
  assert.equal(nodes?.kind, 'solution_nodes');
});

test('widget flag defaults closed and temporary review contract uses T2 quality3/0 with reveal-before-grade', () => {
  for (const value of [undefined, '', '1', 'TRUE', ' true', 'off']) assert.equal(mcpWidgetsEnabled({ STUDY_MCP_WIDGETS_ENABLED: value }), false);
  assert.equal(mcpWidgetsEnabled({ STUDY_MCP_WIDGETS_ENABLED: 'true' }), true);
  assert.equal(reviewCardQuality('know'), 3); assert.equal(reviewCardQuality('again'), 0);
  assert.equal(transitionReviewCard('recalling', { type: 'saved', choice: 'know' }), 'recalling');
  assert.equal(transitionReviewCard(transitionReviewCard('recalling', { type: 'reveal' }), { type: 'saved', choice: 'know' }), 'scored');
  assert.deepEqual(selectReviewCardReason({ reviewCount: 0 }), { kind: 'new' });
  assert.deepEqual(selectReviewCardReason({ reviewCount: 2, dueAt: '2026-10-12', today: '2026-10-13' }), { kind: 'overdue', days: 1 });
});

test('default-off HTTP leaves existing tools/resources intact and denies forged cached widget writes before storage', async () => {
  const h = await mcpWidgetHarness(), token = 'a'.repeat(64); await seedWidgetToken(h, token);
  try {
    for (const value of [undefined, 'off', '1', 'TRUE']) {
      h.env.STUDY_MCP_WIDGETS_ENABLED = value;
      assert.equal((await widgetHttp(h, token, 'tools/list')).data.result!.tools.length, 11);
      assert.equal((await widgetHttp(h, token, 'resources/list')).data.result!.resources.some((r: any) => r.uri === MCP_WIDGET_URI), false);
      for (const [name, args] of [['show_review_card', { cardId: 'card' }], ['prepare_review_grade', click], ['grade_review_card', { ...click, token: '0'.repeat(64) }]] as const) {
        const result = (await widgetHttp(h, token, 'tools/call', { name, arguments: args })).data.result!;
        assert.equal(result.isError, true);
        assert.equal(JSON.parse(result.content[0].text).reason, 'mcp_widgets_disabled');
      }
    }
    assert.equal(h.writes(), 0);
    assert.equal(h.assetRequests.length, 0);
    const resources = await widgetHttp(h, token, 'resources/read', { uri: MCP_WIDGET_URI });
    assert.ok(resources.data.error);
    assert.equal(h.assetRequests.length, 0);
  } finally { await h.db.close(); }
});

test('read-only UI has one portable resource, accurate metadata and no authorization token or storage mutation', async () => {
  const h = await mcpWidgetHarness(), token = 'a'.repeat(64); await seedWidgetToken(h, token);
  h.env.STUDY_MCP_WIDGETS_ENABLED = 'true';
  try {
    const tools = (await widgetHttp(h, token, 'tools/list')).data.result!.tools;
    assert.equal(tools.length, 13);
    const show = tools.find((t: any) => t.name === 'show_review_card');
    assert.equal(show.annotations.readOnlyHint, true); assert.equal(show._meta.ui.resourceUri, MCP_WIDGET_URI);
    assert.ok(show.outputSchema.properties.card);
    const result = (await widgetHttp(h, token, 'tools/call', { name: 'show_review_card', arguments: { cardId: 'card' } })).data.result!;
    assert.equal(result.structuredContent.gradingEnabled, false);
    assert.equal(result.structuredContent.card.front, cardPayload.front);
    assert.equal(result.structuredContent.card.reason.kind, 'overdue');
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_EXTRA|selfClaim|sourceConversationId|reviewGrant/);
    assert.equal(h.writes(), 0);
    assert.equal(h.assetRequests.length, 0);
    const resource = (await widgetHttp(h, token, 'resources/read', { uri: MCP_WIDGET_URI })).data.result!.contents[0];
    assert.equal(resource.mimeType, 'text/html;profile=mcp-app'); assert.equal(resource.text, widgetStubHtml);
    assert.equal(h.assetRequests.length, 1);
    assert.equal(h.assetRequests[0]!.url, 'https://study.test/mcp-review-widget.txt');
    assert.deepEqual(resource._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
    for (const name of ['prepare_review_grade', 'grade_review_card']) {
      assert.equal((await widgetHttp(h, token, 'tools/call', { name, arguments: { ...click, ...(name === 'grade_review_card' ? { token: 'a'.repeat(64) } : {}) } })).data.result!.isError, true);
    }
    assert.equal(h.writes(), 0);
  } finally { await h.db.close(); }
});

test('pilot HTTP prepares app-only capability, computes SM2 from server state and merges the authoritative receipt', async () => {
  const h = await mcpWidgetHarness(), token = 'a'.repeat(64); await seedWidgetToken(h, token);
  h.env.STUDY_MCP_WIDGETS_ENABLED = 'true'; h.env.STUDY_MCP_LEARNING_WRITES_MODE = 'allowlist'; h.env.STUDY_MCP_LEARNING_WRITES_USER_IDS = JSON.stringify([alice]);
  try {
    const tools = (await widgetHttp(h, token, 'tools/list')).data.result!.tools;
    assert.equal(tools.length, 18);
    for (const name of ['prepare_review_grade', 'grade_review_card']) {
      const tool = tools.find((t: any) => t.name === name);
      assert.equal(tool.annotations.readOnlyHint, false); assert.deepEqual(tool._meta.ui.visibility, ['app']);
      assert.equal(tool.annotations.destructiveHint, name === 'grade_review_card'); assert.ok(tool.outputSchema);
      assert.equal(tool._meta.ui.resourceUri, undefined); assert.equal(tool._meta['openai/visibility'], 'private');
      assert.deepEqual(tool.securitySchemes[0].scopes, ['study:read', 'study:write']);
    }
    const prepare = (await widgetHttp(h, token, 'tools/call', { name: 'prepare_review_grade', arguments: click })).data.result!;
    const cap = prepare._meta.reviewGrant.token;
    assert.match(cap, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(prepare.structuredContent) + JSON.stringify(prepare.content), new RegExp(cap));
    const response = (await widgetHttp(h, token, 'tools/call', { name: 'grade_review_card', arguments: { ...click, token: cap } })).data.result!;
    assert.equal(response.structuredContent.status, 'review_saved');
    assert.equal(response.structuredContent.interval, sm2Update(cardPayload, 3).interval);
    const row = (await h.db.query<any>('select * from study_records where local_id=$1', ['card'])).rows[0];
    assert.equal(row.payload.reviewCount, 3); assert.equal(row.payload.privateField, 'PRIVATE_EXTRA');
    assert.deepEqual(row.payload.selfClaim, cardPayload.selfClaim); assert.equal(row.payload.sourceConversationId, cardPayload.sourceConversationId);
    assert.equal(row.updated_at.toISOString(), row.payload.updatedAt);
    const merged = mergeCloudStudyRecords({ entries: [], flashcards: [cardPayload], historySessions: [] }, [{ recordType: 'flashcard', localId: 'card', subject: 'math', payload: row.payload, updatedAt: row.payload.updatedAt, deletedAt: null }]);
    assert.equal(merged.flashcards[0]?.reviewCount, 3);
    assert.doesNotMatch(JSON.stringify((await h.db.query('select * from study_mcp_review_grants')).rows), new RegExp(cap));
  } finally { await h.db.close(); }
});

test('client click marker alone, extra fields, foreign card/account/client and changed choice cannot authorize a score', async () => {
  const h = await mcpWidgetHarness();
  try {
    await assert.rejects(h.service.grade({ ...click, token: 'a'.repeat(64) }), (e: any) => e.reason === 'review_grant_invalid');
    for (const key of ['userId', 'interval', 'selfClaim', 'status', 'reviewCount']) assert.equal(widgetSchemas.grade_review_card.safeParse({ ...click, token: 'a'.repeat(64), [key]: 5 }).success, false);
    assert.equal(widgetSchemas.prepare_review_grade.safeParse({ ...click, source: 'model' }).success, false);
    const result = await h.service.prepare(click), cap = result._meta!.reviewGrant!.token;
    for (const change of [{ choice: 'again' }, { cardId: 'foreign' }, { expectedUpdatedAt: '2026-10-10T12:01:00.000Z' }, { timeZone: 'Asia/Shanghai' }])
      await assert.rejects(h.service.grade({ ...click, token: cap, ...change }), (e: any) => e.reason === 'review_grant_invalid');
    for (const [user, client] of [[bob, h.env.STUDY_MCP_CLIENT_ID!], [alice, 'studywam-claude']]) {
      const foreign = new LearningWidgetService(h.client, user!, client!, h.archive);
      await assert.rejects(foreign.grade({ ...click, token: cap }), (e: any) => e.reason === 'review_grant_invalid');
    }
    const row = (await h.db.query<any>('select payload from study_records where local_id=$1', ['card'])).rows[0];
    assert.equal(row.payload.reviewCount, 2);
  } finally { await h.db.close(); }
});

test('lost grade response retries exact capability after expiry and deletion without rewriting later state', async () => {
  const h = await mcpWidgetHarness();
  try {
    const cap = (await h.service.prepare(click))._meta!.reviewGrant!.token;
    h.loseResponse(); await assert.rejects(h.service.grade({ ...click, token: cap }));
    await h.db.query('update study_mcp_review_grants set expires_at=$1', ['2000-01-01T00:00:00Z']);
    await h.db.query('update study_records set deleted_at=now(),payload=$1,updated_at=now()', [{}]);
    const retry = await h.service.grade({ ...click, token: cap });
    assert.equal((retry.structuredContent as any).replayed, true);
    const row = (await h.db.query<any>('select * from study_records')).rows[0];
    assert.ok(row.deleted_at); assert.deepEqual(row.payload, {});
  } finally { await h.db.close(); }
});

test('every write rechecks actual token, client, scopes, gate, identity and ban immediately after rate admission', async () => {
  for (const change of ['flag', 'gate', 'token', 'client', 'scopes', 'identity', 'ban'] as const) {
    const h = await mcpWidgetHarness(), token = 'a'.repeat(64); await seedWidgetToken(h, token);
    h.env.STUDY_MCP_WIDGETS_ENABLED = 'true'; h.env.STUDY_MCP_LEARNING_WRITES_MODE = 'all';
    const original = h.client.rpc;
    h.client.rpc = (name: string, p: Record<string, unknown>) => name !== 'limit_study_mcp' ? original(name, p) : (async () => {
      const result = await original(name, p);
      if (change === 'flag') h.env.STUDY_MCP_WIDGETS_ENABLED = 'off';
      if (change === 'gate') h.env.STUDY_MCP_LEARNING_WRITES_MODE = 'off';
      if (change === 'token') await h.db.exec('delete from study_mcp_tokens');
      if (change === 'client') await h.db.exec("update study_mcp_tokens set client_id='invalid-client'");
      if (change === 'scopes') await h.db.exec("update study_mcp_tokens set scope='study:write'");
      if (change === 'identity') await h.db.query('update study_mcp_tokens set user_id=$1', [bob]);
      if (change === 'ban') await h.db.query('insert into account_restrictions values($1,true,$2,false)', [alice, 'Synthetic ban']);
      return result;
    })();
    try {
      assert.equal((await widgetHttp(h, token, 'tools/call', { name: 'prepare_review_grade', arguments: click })).data.result!.isError, true, change);
      assert.equal(h.writes(), 0, change);
    } finally { await h.db.close(); }
  }
});

test('cached SDK tools and resources become unavailable when the widget gate closes', async () => {
  const h = await mcpWidgetHarness(); let open = true;
  const server = createLearningServer(h.archive, ['study:read', 'study:write'], async () => {}, undefined, 'en', undefined, undefined,
    { service: h.service, isEnabled: () => open, canGrade: () => open, beforeWrite: async () => {}, loadHtml: async () => widgetStubHtml });
  const client = new Client({ name: 'widget-cache', version: '1' }), [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  try {
    assert.ok((await client.listTools()).tools.some(t => t.name === 'grade_review_card'));
    open = false;
    assert.equal((await client.callTool({ name: 'prepare_review_grade', arguments: click })).isError, true);
    assert.equal((await client.listTools()).tools.some(t => t.name === 'grade_review_card'), false);
    assert.equal((await client.listResources()).resources.some(r => r.uri === MCP_WIDGET_URI), false);
    await assert.rejects(client.readResource({ uri: MCP_WIDGET_URI }));
    assert.equal(h.writes(), 0);
  } finally { await client.close(); await server.close(); await h.db.close(); }
});

test('server scheduling uses timezone calendar days and the same SM2 for both choices, refusing unusable state', () => {
  for (const choice of ['know', 'again'] as const) for (const timeZone of ['Pacific/Kiritimati', 'America/Los_Angeles']) {
    const patch = widgetReviewPatch(cardPayload, choice, timeZone, new Date('2026-10-13T23:30:00Z'))!;
    const expected = sm2Update(cardPayload, choice === 'know' ? 3 : 0);
    assert.equal(patch.interval, expected.interval); assert.equal(patch.easiness, expected.easiness);
    assert.equal(patch.reviewCount, 3);
    assert.equal(patch.nextReview, timeZone === 'Pacific/Kiritimati' ? choice === 'know' ? '2026-10-29' : '2026-10-15' : choice === 'know' ? '2026-10-28' : '2026-10-14');
  }
  for (const broken of [{ easiness: NaN }, { repetition: -1 }, { interval: Infinity }, { reviewCount: '2' }]) assert.equal(widgetReviewPatch({ ...cardPayload, ...broken }, 'know', 'UTC', new Date()), null);
});

test('widget resource rejects missing scope, rate denial and closure after admission without loading HTML', async () => {
  const h = await mcpWidgetHarness();
  try {
    for (const scenario of ['scope', 'rate', 'closure'] as const) {
      let open = true, loads = 0, admissions = 0;
      const server = createLearningServer(h.archive, scenario === 'scope' ? ['study:write'] : ['study:read'], async () => {
        admissions++;
        if (scenario === 'rate') throw new Error('rate denied');
        if (scenario === 'closure') open = false;
      }, undefined, 'en', undefined, undefined, {
        service: h.service, isEnabled: () => open, canGrade: () => false, beforeWrite: async () => {},
        loadHtml: async () => { loads++; return widgetStubHtml; },
      });
      const client = new Client({ name: 'widget-gates', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await server.connect(a); await client.connect(b);
      try {
        await client.listResources(); await client.listTools();
        assert.equal(loads, 0, scenario);
        await assert.rejects(client.readResource({ uri: MCP_WIDGET_URI }));
        assert.equal(loads, 0, scenario);
        assert.equal(admissions, scenario === 'scope' ? 0 : 1, scenario);
      } finally { await client.close(); await server.close(); }
    }
  } finally { await h.db.close(); }
});

test('HTTP widget reads fail instead of serving missing, redirected or wrong-type assets', async () => {
  const h = await mcpWidgetHarness(), token = 'a'.repeat(64); await seedWidgetToken(h, token);
  h.env.STUDY_MCP_WIDGETS_ENABLED = 'true';
  try {
    for (const failure of ['missing', 'redirect', 'wrong-type', 'network'] as const) {
      let loads = 0;
      h.env.ASSETS = { fetch: async () => {
        loads++;
        if (failure === 'network') throw new Error('asset fetch failed');
        return new Response('ASSET_ERROR_PAGE', { status: failure === 'missing' ? 404 : failure === 'redirect' ? 307 : 200,
          headers: { 'Content-Type': failure === 'wrong-type' ? 'text/html' : 'text/plain' } });
      } };
      const result = await widgetHttp(h, token, 'resources/read', { uri: MCP_WIDGET_URI });
      assert.ok(result.data.error, failure);
      assert.equal(result.data.result, undefined, failure);
      assert.equal(loads, 1, failure);
      assert.doesNotMatch(JSON.stringify(result.data), /ASSET_ERROR_PAGE/);
    }
  } finally { await h.db.close(); }
});
