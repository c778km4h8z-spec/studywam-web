import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import React, { act } from 'react';
import { createServer } from 'vite';
import type { ReviewWidgetData, WidgetToolResult } from '../shared/mcpWidgets.ts';
import { McpAppsBridge, MCP_APPS_PROTOCOL } from '../src/mcp-widgets/bridge.ts';
import { readWidgetData, type ReviewAttempt } from '../src/mcp-widgets/payload.ts';
import { mount, window } from './support-dom.ts';

function review(gradingEnabled = true): WidgetToolResult {
  return { structuredContent: {
    kind: 'review_card', locale: 'en', gradingEnabled, timeZone: 'UTC', notice: 'Cloud fixture',
    card: { id: 'card-1', front: 'What balances the forces?', back: 'Equal and opposite forces.', subject: 'Physics',
      chapter: 'Motion', updatedAt: '2026-10-13T00:00:00.000Z', nextReview: '2026-10-13', reviewCount: 1, reason: { kind: 'overdue', days: 1 } },
  } };
}
function prepared(args: Record<string, unknown>): WidgetToolResult {
  return { structuredContent: { status: 'review_ready', expiresAt: '2026-10-13T00:10:00.000Z',
    cardId: String(args.cardId), operationId: String(args.operationId), expectedUpdatedAt: String(args.expectedUpdatedAt),
    timeZone: String(args.timeZone), choice: args.choice as ReviewAttempt['choice'] },
  _meta: { reviewGrant: { token: 'private-widget-token', operationId: String(args.operationId), cardId: String(args.cardId),
    expectedUpdatedAt: String(args.expectedUpdatedAt), timeZone: String(args.timeZone) } } };
}
function saved(args: Record<string, unknown>): WidgetToolResult {
  return { structuredContent: { status: 'review_saved', cardId: String(args.cardId), operationId: String(args.operationId),
    choice: args.choice as ReviewAttempt['choice'], updatedAt: '2026-10-13T00:01:00.000Z', nextReview: '2026-10-16',
    interval: 3, repetition: 2, easiness: 2.5, reviewCount: 2, replayed: false, notice: 'Cloud saved fixture' } };
}

test('review reason objects use only the shared six kinds and rebuild bounded saved facts', () => {
  const base = review(false).structuredContent as ReviewWidgetData;
  const valid = [{ kind: 'stuck', text: 'a sign', ignored: 'drop me' }, { kind: 'break', ignored: true },
    { kind: 'source', title: 'A saved question', ignored: 1 }, { kind: 'overdue', days: 1, ignored: true },
    { kind: 'scheduled', interval: 3, ignored: true }, { kind: 'new', ignored: true }];
  for (const reason of valid) {
    const parsed = readWidgetData({ structuredContent: { ...base, card: { ...base.card, reason } } });
    assert.equal(parsed?.kind, 'review_card');
    if (parsed?.kind !== 'review_card') throw new Error('review_fixture_missing');
    const { ignored: _ignored, ...expected } = reason;
    assert.deepEqual(parsed.card.reason, expected);
  }
  for (const reason of ['due', 'new', null, { kind: 'due' }, { kind: 'stuck', text: '' }, { kind: 'stuck', text: 'a'.repeat(1_001) },
    { kind: 'source', title: ' ' }, { kind: 'overdue', days: -1 }, { kind: 'overdue', days: 0.5 },
    { kind: 'scheduled', interval: Infinity }, { kind: 'scheduled', interval: 36_501 }]) {
    assert.equal(readWidgetData({ structuredContent: { ...base, card: { ...base.card, reason } } }), null);
  }
});
async function component() {
  const vite = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'silent' });
  const { McpWidget } = await vite.ssrLoadModule('/src/mcp-widgets/McpWidget.tsx');
  return { McpWidget, close: () => vite.close() };
}

test('the six shared reason kinds use centralized copy and treat source or stuck text as safe text', async () => {
  const module = await component();
  try {
    const reasons: [ReviewWidgetData['card']['reason'], RegExp][] = [
      [{ kind: 'stuck', text: '<img src=x> a sign' }, /last time you were stuck at/],
      [{ kind: 'break' }, /learning turn was interrupted/],
      [{ kind: 'source', title: '<script> A saved question' }, /revisit this card from/],
      [{ kind: 'overdue', days: 1 }, /1 day past/],
      [{ kind: 'scheduled', interval: 3 }, /3 days between recalls/],
      [{ kind: 'new' }, /no saved review yet/],
    ];
    for (const [reason, expected] of reasons) {
      const result = review(false); (result.structuredContent as ReviewWidgetData).card.reason = reason;
      const view = await mount(() => React.createElement(module.McpWidget, { result }));
      try {
        assert.match(view.find('.mcp-widget-reason').textContent ?? '', expected);
        assert.equal(view.findAll('img, script').length, 0);
      } finally { view.unmount(); }
    }
  } finally { await module.close(); }
});

test('review requires recall then reveal; gates and unsupported hosts remain read-only without calls', async () => {
  const module = await component();
  try {
    for (const [enabled, canCall] of [[false, true], [true, false]] as const) {
      let calls = 0;
      const view = await mount(() => React.createElement(module.McpWidget, { result: review(enabled), canCallTools: canCall,
        bridge: { callTool: async () => { calls++; return {}; } } }));
      try {
        assert.doesNotMatch(view.html(), /Equal and opposite/);
        assert.equal(view.findAll('button').length, 1);
        await view.click('button');
        assert.match(view.html(), /Equal and opposite/);
        assert.equal(view.findAll('button:disabled').length, 2);
        await view.click('button:last-of-type');
        assert.equal(calls, 0);
        assert.match(view.container.textContent ?? '', /unchanged/);
      } finally { view.unmount(); }
    }
  } finally { await module.close(); }
});

test('a click alone prepares then grades once; receipt matches request and no learning data is persisted', async () => {
  const module = await component();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const initialStorage = { ...window.localStorage };
  const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args }); return name === 'prepare_review_grade' ? prepared(args) : saved(args);
  } };
  const view = await mount(() => React.createElement(module.McpWidget, { result: review(), canCallTools: true, bridge }));
  try {
    assert.equal(calls.length, 0);
    await view.click('button');
    assert.equal(calls.length, 0);
    await view.click('.mcp-review-actions button:last-child');
    assert.deepEqual(calls.map(call => call.name), ['prepare_review_grade', 'grade_review_card']);
    assert.equal(calls[0].args.choice, 'know');
    assert.equal(calls[0].args.source, 'widget_click');
    assert.equal(calls[1].args.token, 'private-widget-token');
    const { token: _token, ...gradeArgs } = calls[1].args;
    assert.deepEqual(gradeArgs, calls[0].args);
    assert.match(view.container.textContent ?? '', /saved in the cloud/);
    assert.match(view.container.textContent ?? '', /Oct 16, 2026/);
    assert.equal(view.find('time').getAttribute('datetime'), '2026-10-16');
    assert.equal(view.findAll('.mcp-review-actions').length, 0);
    await act(async () => { await new Promise(resolve => window.setTimeout(resolve, 25)); });
    assert.equal(window.document.activeElement?.getAttribute('data-testid'), 'review-saved');
    assert.deepEqual({ ...window.localStorage }, initialStorage);
  } finally { view.unmount(); await module.close(); }
});

test('prepare retry preserves operation, choice, card version and timezone; raw errors and grant tokens are not rendered', async () => {
  const module = await component();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (calls.length === 1) throw new Error('sensitive-server-token');
    return name === 'prepare_review_grade' ? prepared(args) : saved(args);
  } };
  const view = await mount(() => React.createElement(module.McpWidget, { result: review(), canCallTools: true, bridge }));
  try {
    await view.click('button'); await view.click('.mcp-review-actions button:first-child');
    assert.match(view.find('[role="alert"]').textContent ?? '', /not been confirmed/);
    assert.doesNotMatch(view.html(), /sensitive-server-token|private-widget-token/);
    assert.equal(view.findAll('.mcp-review-actions button:disabled').length, 2);
    assert.equal(window.document.activeElement?.getAttribute('data-testid'), 'review-retry');
    await view.click('.mcp-widget-failure button');
    assert.deepEqual(calls[0].args, calls[1].args);
    assert.equal(calls[2].args.choice, 'again');
    assert.equal(calls.length, 3);
  } finally { view.unmount(); await module.close(); }
});

test('lost grade response retries the same token and operation, with no second prepare or automatic resend', async () => {
  const module = await component();
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === 'prepare_review_grade') return prepared(args);
    if (calls.length === 2) throw new Error('timeout');
    return saved(args);
  } };
  const view = await mount(() => React.createElement(module.McpWidget, { result: review(), canCallTools: true, bridge }));
  try {
    await view.click('button'); await view.click('.mcp-review-actions button:last-child');
    assert.equal(calls.length, 2);
    await view.rerender(); assert.equal(calls.length, 2);
    await view.click('.mcp-widget-failure button');
    assert.deepEqual(calls[1], calls[2]);
    assert.match(view.container.textContent ?? '', /saved in the cloud/);
  } finally { view.unmount(); await module.close(); }
});

test('only exact expired or invalid grant failures re-prepare on the next explicit retry with the immutable operation', async () => {
  const module = await component();
  try {
    for (const reason of ['review_grant_expired', 'review_grant_invalid', 'review_grant_expired ', 'review_grant_invalid ', 'broken-json']) {
      const calls: { name: string; args: Record<string, unknown> }[] = [];
      const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args });
        if (name === 'prepare_review_grade') return prepared(args);
        if (calls.length === 2) return { isError: true, content: [{ type: 'text', text: reason === 'broken-json' ? '{secret' : JSON.stringify({ status: 'not_confirmed', reason }) }] };
        return saved(args);
      } };
      const view = await mount(() => React.createElement(module.McpWidget, { result: review(), canCallTools: true, bridge }));
      try {
        await view.click('button'); await view.click('[data-testid="review-know"]');
        assert.equal(calls.length, 2);
        assert.doesNotMatch(view.html(), /review_grant_expired|review_grant_invalid|secret/);
        await view.rerender(); assert.equal(calls.length, 2);
        await view.click('[data-testid="review-retry"]');
        if (reason === 'review_grant_expired' || reason === 'review_grant_invalid') {
          assert.equal(calls.length, 4); assert.equal(calls[2].name, 'prepare_review_grade');
          assert.deepEqual(calls[0].args, calls[2].args); assert.deepEqual(calls[1].args, calls[3].args);
        } else { assert.equal(calls.length, 3); assert.deepEqual(calls[1], calls[2]); }
        assert.match(view.container.textContent ?? '', /saved in the cloud/);
      } finally { view.unmount(); }
    }
  } finally { await module.close(); }
});

test('card front, revealed answer and node labels reuse rich text math output without external KaTeX font assets', async () => {
  const module = await component();
  const result = review(false);
  const card = (result.structuredContent as ReviewWidgetData).card;
  card.front = 'Recall **force** from $F=ma$.';
  card.back = 'Rearrange it:\n$$a=\\frac{F}{m}$$\nThen explain the units.';
  const view = await mount(() => React.createElement(module.McpWidget, { result }));
  try {
    assert.equal(view.findAll('math').length, 1);
    assert.match(view.find('strong').textContent ?? '', /force/);
    assert.equal(view.findAll('.mcp-review-back').length, 0);
    await view.click('[data-testid="review-reveal"]');
    assert.equal(view.findAll('math').length, 2);
    assert.equal(view.findAll('math[display="block"]').length, 1);
    assert.equal(view.findAll('mfrac').length, 1);
    assert.equal(view.findAll('.katex-html[aria-hidden="true"]').length, 2);
    assert.equal(view.findAll('script, link, img, iframe').length, 0);
  } finally { view.unmount(); }
  const nodes: WidgetToolResult = { structuredContent: { kind: 'solution_nodes', locale: 'en', conversationId: 'n', notice: '',
    nodes: [{ id: 'n1', label: 'Keep $x^2$ and $\\ce{H2O}$ in your working.', state: 'open' }], nextOffset: null } };
  const nodeView = await mount(() => React.createElement(module.McpWidget, { result: nodes }));
  try {
    assert.equal(nodeView.findAll('math').length, 2);
    assert.equal(nodeView.findAll('msup').length, 1);
    assert.ok(nodeView.findAll('msub').length >= 1);
  } finally { nodeView.unmount(); await module.close(); }
  const css = await readFile(new URL('../src/mcp-widgets/widget.css', import.meta.url), 'utf8');
  assert.match(css, /\.katex-html\s*\{\s*display: none/);
  assert.match(css, /\.katex-mathml[^}]*position: static[^}]*clip: auto[^}]*overflow: visible/);
  assert.match(css, /\.katex-display[^}]*overflow-x: auto/);
  assert.doesNotMatch(css, /@font-face|url\(/);
});

test('widget math rendering escapes HTML and rejects trusted KaTeX links or attributes, with plain fallback intact', async () => {
  const module = await component();
  const result = review(false);
  const card = (result.structuredContent as ReviewWidgetData).card;
  card.front = 'Read <img src=x onerror="window.widgetXss=1"> and $x^2$.';
  card.back = String.raw`$\href{javascript:alert(1)}{tap}$ $\htmlClass{injected}{x}$ <script>window.widgetXss=1</script>`;
  const view = await mount(() => React.createElement(module.McpWidget, { result }));
  try {
    assert.match(view.find('.mcp-review-front').textContent ?? '', /<img src=x/);
    await view.click('[data-testid="review-reveal"]');
    assert.equal(view.findAll('img, script, a, .injected, [onerror]').length, 0);
    assert.match(view.find('.mcp-review-back').textContent ?? '', /<script>/);
  } finally { view.unmount(); }
  card.front = 'Plain <img src=x> content\nkeeps the second line.';
  const plain = await mount(() => React.createElement(module.McpWidget, { result }));
  try {
    assert.equal(plain.findAll('img, math').length, 0);
    assert.match(plain.find('.mcp-review-front').textContent ?? '', /\nkeeps the second line/);
  } finally { plain.unmount(); await module.close(); }
});

test('pending card stays fixed through result replacement and rapid clicks; unrelated receipts cannot complete it', async () => {
  const module = await component();
  let result = review();
  let finish: ((result: unknown) => void) | undefined;
  const calls: string[] = [];
  const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    if (name === 'prepare_review_grade') return prepared(args);
    return new Promise(resolve => { finish = resolve; });
  } };
  const view = await mount(() => React.createElement(module.McpWidget, { result, canCallTools: true, bridge }));
  try {
    await view.click('button'); await view.click('.mcp-review-actions button:last-child');
    await view.click('.mcp-review-actions button:first-child');
    result = review(); (result.structuredContent as ReviewWidgetData).card.id = 'card-2';
    (result.structuredContent as ReviewWidgetData).card.front = 'Another card';
    await view.rerender();
    assert.equal(calls.length, 2);
    assert.match(view.container.textContent ?? '', /What balances/);
    assert.doesNotMatch(view.container.textContent ?? '', /Another card/);
    assert.match(view.container.textContent ?? '', /new content/);
    await act(async () => { finish?.(saved({ cardId: 'card-2', operationId: 'other', choice: 'know' })); });
    await view.rerender();
    assert.match(view.find('[role="alert"]').textContent ?? '', /not been confirmed/);
    assert.doesNotMatch(view.container.textContent ?? '', /saved in the cloud/);
  } finally { view.unmount(); await module.close(); }
});

test('prepare can recover the matching committed receipt without re-grading; mismatched grant is rejected', async () => {
  const module = await component();
  try {
    for (const recover of [true, false]) {
      const calls: string[] = [];
      const bridge = { callTool: async (name: string, args: Record<string, unknown>) => {
        calls.push(name);
        if (recover) return saved(args);
        const bad = prepared(args); bad._meta!.reviewGrant!.cardId = 'other'; return bad;
      } };
      const view = await mount(() => React.createElement(module.McpWidget, { result: review(), canCallTools: true, bridge }));
      try {
        await view.click('button'); await view.click('.mcp-review-actions button:last-child');
        assert.deepEqual(calls, ['prepare_review_grade']);
        assert.equal(view.findAll('[role="alert"]').length, recover ? 0 : 1);
      } finally { view.unmount(); }
    }
  } finally { await module.close(); }
});

test('node four states have shape and localized text, neutral interruption, no writes, and preserve student text', async () => {
  const module = await component();
  let calls = 0;
  const result: WidgetToolResult = { structuredContent: { kind: 'solution_nodes', locale: 'zh', conversationId: 'c1', notice: '',
    nodes: ['open', 'got_it', 'stuck', 'break'].map((state, index) => ({ id: String(index), label: `line ${index}\nsecond line`, state: state as 'open' })), nextOffset: 4 } };
  const view = await mount(() => React.createElement(module.McpWidget, { result, hostContext: { theme: 'dark', locale: 'en-US' },
    canCallTools: true, bridge: { callTool: async () => { calls++; return {}; } } }));
  try {
    assert.equal(view.findAll('button').length, 0);
    assert.equal(view.findAll('[data-node-state]').length, 4);
    assert.deepEqual(view.findAll('.mcp-node-glyph').map(element => element.textContent), ['○', '●', '◎', '▪']);
    assert.match(view.container.textContent ?? '', /Open|Got it|Was stuck|Interrupted/);
    assert.match(view.container.textContent ?? '', /processing stopped in that turn/);
    assert.match(view.container.textContent ?? '', /Further nodes/);
    assert.equal(view.find('.mcp-widget').getAttribute('data-theme'), 'night');
    assert.match(view.find('.mcp-node-label').textContent ?? '', /\nsecond line/);
    assert.equal(calls, 0);
  } finally { view.unmount(); await module.close(); }
});

test('reduced motion disables answer animation, and host locale changes translate without restarting recall', async () => {
  const module = await component();
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = (() => ({ matches: true, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  let hostContext = { locale: 'en', theme: 'light' };
  const view = await mount(() => React.createElement(module.McpWidget, { result: review(false), hostContext }));
  try {
    await view.click('button');
    assert.equal(view.findAll('.is-revealed').length, 0);
    hostContext = { locale: 'zh-CN', theme: 'dark' }; await view.rerender();
    assert.match(view.container.textContent ?? '', /答案/);
    assert.equal(view.findAll('.mcp-review-back').length, 1);
    assert.equal(view.find('.mcp-widget').getAttribute('lang'), 'zh-CN');
  } finally { view.unmount(); window.matchMedia = originalMatchMedia; await module.close(); }
});

function host(timeoutMs = 100) {
  const target = new window.EventTarget();
  const messages: { payload: Record<string, unknown>; origin: string }[] = [];
  const parent = { postMessage: (payload: Record<string, unknown>, origin: string) => messages.push({ payload, origin }) };
  const runtime = { parent, crypto: window.crypto, setTimeout: window.setTimeout.bind(window), clearTimeout: window.clearTimeout.bind(window),
    addEventListener: target.addEventListener.bind(target), removeEventListener: target.removeEventListener.bind(target) } as unknown as Window;
  const send = (data: unknown, source: unknown = parent, origin = 'https://sandbox.example') => target.dispatchEvent(new window.MessageEvent('message', { data, source: source as Window, origin }));
  const bridge = new McpAppsBridge(runtime, timeoutMs);
  const connect = async () => {
    const promise = bridge.initialize();
    send({ jsonrpc: '2.0', id: messages[0].payload.id, result: { protocolVersion: MCP_APPS_PROTOCOL, hostCapabilities: { serverTools: {} }, hostContext: { theme: 'light', locale: 'en', containerDimensions: { width: 400 } } } });
    await promise;
  };
  return { target, parent, runtime, messages, send, bridge, connect };
}

test('MCP Apps handshake pins parent and origin; pre-handshake, sibling and changed-origin messages are ignored', async () => {
  const h = host();
  try {
    const initialize = h.bridge.initialize();
    assert.equal(h.messages[0].payload.method, 'ui/initialize');
    assert.equal((h.messages[0].payload.params as Record<string, unknown>).protocolVersion, MCP_APPS_PROTOCOL);
    h.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review() });
    h.send({ jsonrpc: '2.0', id: h.messages[0].payload.id, result: { protocolVersion: MCP_APPS_PROTOCOL } }, {});
    assert.equal(h.bridge.getSnapshot().status, 'connecting');
    h.send({ jsonrpc: '2.0', id: h.messages[0].payload.id, result: { protocolVersion: MCP_APPS_PROTOCOL, hostCapabilities: { serverTools: {} } } });
    await initialize;
    assert.equal(h.messages[1].payload.method, 'ui/notifications/initialized');
    assert.equal(h.messages[1].origin, 'https://sandbox.example');
    h.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review() }, {}, 'https://sandbox.example');
    h.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review() }, h.parent, 'https://wrong.example');
    assert.equal(h.bridge.getSnapshot().result, undefined);
    h.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review() });
    assert.deepEqual(h.bridge.getSnapshot().result, review());
  } finally { h.bridge.dispose(); }
});

test('bridge merges host context, deduplicates size, proxies exact arguments, and teardown cleans pending requests', async () => {
  const h = host();
  await h.connect();
  h.send({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { theme: 'dark', containerDimensions: { maxHeight: 600 } } });
  assert.deepEqual(h.bridge.getSnapshot().hostContext, { theme: 'dark', locale: 'en', containerDimensions: { width: 400, maxHeight: 600 } });
  h.bridge.notifySize(390, 500); h.bridge.notifySize(390, 500); h.bridge.notifySize(0, 0);
  assert.equal(h.messages.filter(message => message.payload.method === 'ui/notifications/size-changed').length, 1);
  const args = { cardId: 'c', token: 'secret' };
  const call = h.bridge.callTool('grade_review_card', args);
  const message = h.messages.at(-1)!.payload;
  assert.deepEqual(message.params, { name: 'grade_review_card', arguments: args });
  h.send({ jsonrpc: '2.0', id: message.id, result: { isError: false } });
  assert.deepEqual(await call, { isError: false });
  const pending = h.bridge.callTool('grade_review_card', args);
  const assertion = assert.rejects(pending, /bridge_disposed/);
  h.send({ jsonrpc: '2.0', id: 'teardown', method: 'ui/resource-teardown', params: {} });
  await assertion;
  const count = h.messages.length;
  h.send({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: review() });
  h.bridge.notifySize(390, 600);
  assert.equal(h.messages.length, count);
});

test('unsupported protocol and timeout fail closed; optional legacy globals need detected capabilities', async () => {
  const h = host(10);
  await h.bridge.initialize();
  assert.equal(h.bridge.getSnapshot().status, 'unavailable');
  await assert.rejects(h.bridge.callTool('anything', {}), /unavailable/);
  h.bridge.dispose();
  const legacy = host();
  Object.assign(legacy.runtime, { parent: legacy.runtime, openai: { theme: 'dark', locale: 'zh', toolOutput: review().structuredContent,
    toolResponseMetadata: { reviewGrant: { token: 'legacy' } }, callTool: async () => ({ ok: true }) } });
  try {
    await legacy.bridge.initialize();
    assert.equal(legacy.bridge.getSnapshot().status, 'ready');
    assert.equal(legacy.bridge.getSnapshot().hostContext.theme, 'dark');
    assert.deepEqual(await legacy.bridge.callTool('read', {}), { ok: true });
    legacy.target.dispatchEvent(new window.CustomEvent('openai:set_globals', { detail: { globals: { locale: 'en', theme: 'light' } } }));
    assert.equal(legacy.bridge.getSnapshot().hostContext.locale, 'en');
    assert.equal(readWidgetData(legacy.bridge.getSnapshot().result)?.kind, 'review_card');
  } finally { legacy.bridge.dispose(); }
});

test('an unsupported initialization version cannot enable tools, and an unanswered tool call times out without resending', async () => {
  const incompatible = host(10);
  try {
    const initialize = incompatible.bridge.initialize();
    incompatible.send({ jsonrpc: '2.0', id: incompatible.messages[0].payload.id,
      result: { protocolVersion: 'unknown', hostCapabilities: { serverTools: {} } } });
    await initialize;
    assert.equal(incompatible.bridge.getSnapshot().status, 'unavailable');
    assert.equal(incompatible.bridge.getSnapshot().canCallTools, false);
    assert.equal(incompatible.messages.length, 1);
  } finally { incompatible.bridge.dispose(); }
  const unanswered = host(10);
  try {
    await unanswered.connect();
    await assert.rejects(unanswered.bridge.callTool('grade_review_card', { operationId: 'same-operation' }), /bridge_timeout/);
    assert.equal(unanswered.messages.filter(message => message.payload.method === 'tools/call').length, 1);
  } finally { unanswered.bridge.dispose(); }
});

test('widget motion is opacity/transform only with shared durations, reduced-motion and 46px targets', async () => {
  const css = await readFile(new URL('../src/mcp-widgets/widget.css', import.meta.url), 'utf8');
  assert.match(css, /min-height: var\(--tap\)/);
  assert.match(css, /outline: var\(--focus\)/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(css, /transition:\s*(?:height|width|top)|box-shadow|backdrop-filter|will-change/);
  assert.match(css, /mcp-answer-in var\(--dur\) var\(--ease-out\)/);
});
