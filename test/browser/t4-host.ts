import { widgetDigest, widgetHtml } from '../../cloudflare/api/mcp/widgets.generated.ts';
import type { NodeWidgetData, ReviewGrant, ReviewSavedData, ReviewWidgetData, WidgetToolResult } from '../../shared/mcpWidgets.ts';
import { selectReviewCardReason } from '../../shared/reviewCard.ts';

type Rpc = { jsonrpc?: string; id?: string | number; method?: string; params?: Record<string, unknown> };
type Call = { name: string; arguments: Record<string, unknown> };
type Attempt = { cardId: string; operationId: string; choice: 'know' | 'again'; expectedUpdatedAt: string; timeZone: string; source: string };
export type T4Fixture = {
  calls: Call[]; effects: number; initializations: number; notifications: string[];
  resourceDigest: string;
  failures: string[]; gateOpen: boolean; failFirst: boolean;
  sendData(data: ReviewWidgetData | NodeWidgetData): void;
  setHostContext(update: { theme?: 'light' | 'dark'; locale?: string }): void;
};
declare global { interface Window { t4Fixture: T4Fixture } }

/** This fixture has no production credentials, API client, database, or model calls. */
export function mountT4Host(container: HTMLElement): T4Fixture {
  if (location.hostname !== '127.0.0.1' || location.port !== '5197') throw new Error('Dedicated local acceptance origin required');
  if (!widgetHtml) throw new Error('Build the real widget resource with npm run mcp:widgets first');
  const query = new URLSearchParams(location.search);
  const locale = query.get('locale') === 'en' ? 'en' : 'zh';
  const theme = query.get('theme') === 'night' ? 'dark' : 'light';
  const gateOpen = query.get('gate') !== 'closed';
  const supported = query.get('host') !== 'readonly';
  const token = 'a'.repeat(64);
  const cards: ReviewWidgetData = {
    kind: 'review_card', locale, timeZone: 'UTC', gradingEnabled: gateOpen, notice: '',
    card: {
      id: 't4-local-card', front: locale === 'zh' ? '怎样从 $x + 2 = 5$ 隔离未知数？为什么等式仍成立？' : 'How would you isolate the unknown in $x + 2 = 5$ while keeping both sides equal?',
      back: locale === 'zh' ? '等式两边同时减去 2，所得的量仍相等。\n$$x = \\frac{5-2}{1} = 3$$' : 'Subtract 2 from both sides. Equal quantities stay equal.\n$$x = \\frac{5-2}{1} = 3$$',
      subject: locale === 'zh' ? '数学' : 'Mathematics', chapter: locale === 'zh' ? '一元一次方程' : 'Linear equations',
      updatedAt: '2026-10-13T08:00:00.000Z', nextReview: '2026-10-12', reviewCount: 1,
      reason: selectReviewCardReason({ dueAt: '2026-10-12', today: '2026-10-13', reviewCount: 1, interval: 1 }),
    },
  };
  const nodes: NodeWidgetData = {
    kind: 'solution_nodes', locale, conversationId: 't4-local-conversation', notice: '', nextOffset: null,
    nodes: [
      { id: 'local-open', state: 'open', label: locale === 'zh' ? '从 $x + 2 = 5$ 出发，下一步怎样隔离未知数？' : 'Starting from $x + 2 = 5$, which operation would isolate the unknown next?' },
      { id: 'local-got-it', state: 'got_it', label: locale === 'zh' ? '两边同时减去 2，得到 $x = 3$。' : 'Subtract 2 from both sides to get $x = 3$.' },
      { id: 'local-stuck', state: 'stuck', label: locale === 'zh' ? '曾忘记在等式两边做相同运算。' : 'Earlier, the same operation was not applied to both sides.' },
      { id: 'local-break', state: 'break', label: locale === 'zh' ? '这轮回答曾中断；这里只展示已有记录。' : 'This turn was interrupted; only the saved record is shown here.' },
    ],
  };
  let current: ReviewWidgetData | NodeWidgetData = query.get('view') === 'nodes' ? nodes : cards;
  const grants = new Map<string, { attempt: Attempt; grant: ReviewGrant }>();
  const receipts = new Map<string, ReviewSavedData>();
  const style = document.createElement('style');
  style.textContent = `.t4-local-main > :not(.t4-host) { display:none !important; }
    .t4-host { box-sizing:border-box; width:100%; max-width:760px; margin:0 auto; padding:20px 0 40px; color:var(--ink,#272521); }
    .t4-host-label { margin:0 0 8px; font:600 13px/1.5 system-ui; color:var(--ink-faint,#68625b); }
    .t4-host iframe { box-sizing:border-box; width:100%; display:block; border:1px solid var(--rule,#ded8cd); border-radius:3px; background:transparent; }
    .t4-standalone { margin:0; padding:24px; background:${theme === 'dark' ? '#171613' : '#f3efe7'}; }
    .t4-standalone .t4-host-label { color:${theme === 'dark' ? '#cec6b6' : '#68625b'}; }
    @media(max-width:480px) {.t4-host {padding-top:12px;} .t4-standalone {padding:16px;} }
  `;
  document.head.append(style);
  const section = document.createElement('section'); section.className = 't4-host';
  const label = document.createElement('p'); label.className = 't4-host-label';
  label.textContent = 'Local MCP Apps acceptance · synthetic data · no live writes';
  const frame = document.createElement('iframe'); frame.id = 't4-widget-frame'; frame.title = 'Local StudyWAM MCP Apps resource';
  // Opaque origin, matching a real sandbox. CDP alone inspects the child for acceptance.
  frame.setAttribute('sandbox', 'allow-scripts'); frame.style.height = '600px';
  section.append(label, frame); container.append(section);
  const post = (message: Rpc & { result?: unknown; error?: unknown }) => frame.contentWindow?.postMessage(message, '*');
  const result = (id: string | number, value: unknown) => post({ jsonrpc: '2.0', id, result: value });
  const failure = (id: string | number, reason: string) => post({ jsonrpc: '2.0', id, error: { code: -32000, message: reason } });
  const fixture: T4Fixture = {
    calls: [], effects: 0, initializations: 0, notifications: [], failures: [], gateOpen, resourceDigest: widgetDigest,
    failFirst: query.get('fail') === 'once',
    sendData(data) { current = data; post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { structuredContent: current } }); },
    setHostContext(update) { post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: update }); },
  };
  window.t4Fixture = fixture;
  const envelope = (data: WidgetToolResult['structuredContent']): WidgetToolResult => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] });
  window.addEventListener('message', (event: MessageEvent<Rpc>) => {
    if (event.source !== frame.contentWindow || !event.data || event.data.jsonrpc !== '2.0') return;
    const message = event.data;
    if (message.method === 'ui/initialize' && message.id !== undefined) {
      fixture.initializations++;
      result(message.id, {
        protocolVersion: '2026-01-26', hostInfo: { name: 'StudyWAM local acceptance', version: '1.0.0' },
        hostCapabilities: supported ? { serverTools: {} } : {}, hostContext: { theme, locale: locale === 'zh' ? 'zh-CN' : 'en-US', timeZone: 'UTC' },
      });
    } else if (message.method === 'ui/notifications/initialized') {
      fixture.notifications.push(message.method);
      post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: current.kind === 'review_card' ? { cardId: cards.card.id } : { conversationId: nodes.conversationId } } });
      fixture.sendData(current);
    } else if (message.method === 'ui/notifications/size-changed') {
      const height = message.params?.height;
      // Main app applies border-box globally; the two frame border pixels are not viewport space.
      if (typeof height === 'number' && Number.isFinite(height)) frame.style.height = `${Math.max(160, Math.ceil(height)) + 2}px`;
    } else if (message.method === 'tools/call' && message.id !== undefined) {
      const id = message.id;
      const name = String(message.params?.name || ''), args = message.params?.arguments as Record<string, unknown>;
      fixture.calls.push({ name, arguments: structuredClone(args) });
      if (!fixture.gateOpen || !supported) { failure(id, 'local_gate_closed'); return; }
      const attempt = args as unknown as Attempt;
      const binding = { cardId: attempt.cardId, expectedUpdatedAt: attempt.expectedUpdatedAt, operationId: attempt.operationId, choice: attempt.choice, timeZone: attempt.timeZone, source: attempt.source };
      if (binding.cardId !== cards.card.id || binding.expectedUpdatedAt !== cards.card.updatedAt || !['know', 'again'].includes(binding.choice) || binding.source !== 'widget_click') {
        fixture.failures.push('unexpected_local_tuple'); failure(id, 'unexpected_local_tuple'); return;
      }
      if (name === 'prepare_review_grade') {
        const previous = grants.get(attempt.operationId);
        if (previous && JSON.stringify(previous.attempt) !== JSON.stringify(binding)) { fixture.failures.push('local_tuple_changed'); failure(id, 'local_tuple_changed'); return; }
        const saved = receipts.get(attempt.operationId);
        if (saved) { result(id, envelope({ ...saved, replayed: true })); return; }
        const grant: ReviewGrant = { token, cardId: attempt.cardId, operationId: attempt.operationId, expectedUpdatedAt: attempt.expectedUpdatedAt, timeZone: attempt.timeZone };
        grants.set(attempt.operationId, { attempt: binding, grant });
        result(id, { ...envelope({ status: 'review_ready', expiresAt: '2026-10-13T08:05:00.000Z', ...binding }), _meta: { reviewGrant: grant } });
      } else if (name === 'grade_review_card') {
        const prepared = grants.get(attempt.operationId);
        if (!prepared || JSON.stringify(prepared.attempt) !== JSON.stringify(binding) || args.token !== prepared.grant.token) {
          fixture.failures.push('local_capability_mismatch'); failure(id, 'local_capability_mismatch'); return;
        }
        const previous = receipts.get(attempt.operationId);
        const saved: ReviewSavedData = previous ? { ...previous, replayed: true } : {
          status: 'review_saved', cardId: attempt.cardId, operationId: attempt.operationId, choice: attempt.choice,
          updatedAt: '2026-10-13T08:00:01.000Z', nextReview: attempt.choice === 'know' ? '2026-10-19' : '2026-10-14',
          interval: attempt.choice === 'know' ? 6 : 1, repetition: attempt.choice === 'know' ? 2 : 0,
          easiness: attempt.choice === 'know' ? 2.36 : 1.7, reviewCount: 2, replayed: false, notice: 'Local synthetic receipt',
        };
        if (!previous) { receipts.set(attempt.operationId, saved); fixture.effects++; }
        if (fixture.failFirst && !previous) {
          // Commit in the synthetic ledger, then lose its acknowledgement. Retry must replay.
          fixture.failFirst = false; failure(id, 'local_lost_acknowledgement'); return;
        }
        result(id, envelope(saved));
      } else { fixture.failures.push('unexpected_tool'); failure(id, 'unexpected_tool'); }
    }
  });
  frame.srcdoc = widgetHtml;
  return fixture;
}

if (location.pathname === '/__t4-host') {
  document.body.className = 't4-standalone';
  mountT4Host(document.body);
}
