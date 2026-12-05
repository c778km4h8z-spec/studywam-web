import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalSession, stableJson, type ConversationDocument } from '../shared/conversationCloud.ts';
import { projectWidgetNodes } from '../cloudflare/api/mcp/widgetNodes.ts';
import { turnsFromMessages, type TranscriptMode } from '../src/ui/workingLineModel.ts';

const at = '2026-10-13T00:00:00.000Z';
const message = (n: number, role: 'user' | 'assistant', displayText: string, extra: Record<string, unknown> = {}) =>
  ({ id: `msg-179184960000${n}-test`, role, displayText, ...extra });
const evaluation = (target: { id: string }, verdict: 'got_it' | 'stuck', extra: Record<string, unknown> = {}) =>
  ({ schemaVersion: 1, source: 'ai', targetMessageId: target.id, verdict, ...extra });
const document = (messages: Record<string, unknown>[], historyType: TranscriptMode = 'solve', extra: Record<string, unknown> = {}): ConversationDocument =>
  ({ schemaVersion: 1, imageMode: 'text', session: canonicalSession({ id: 'widget-session', historyType, messages, ...extra }), assets: [] });

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

test('widget nodes preserve website pairing and valid evidence in every canonical conversation mode', () => {
  const answer = message(2, 'user', 'Subtract two.', { revision: 'r1' });
  const feedback = message(3, 'assistant', 'Continue.', { evaluation: evaluation(answer, 'got_it', { targetRevision: 'r1' }) });
  for (const mode of ['solve', 'explain', 'chat'] as const) {
    const messages = mode === 'chat' ? [answer, feedback] : [message(0, 'user', 'Find x.'), message(1, 'assistant', 'What is the inverse?'), answer, feedback];
    const source = freeze(document(messages, mode));
    const before = stableJson(source);
    const expected = turnsFromMessages(source.session.messages, mode).filter(turn => !turn.opener);
    const actual = projectWidgetNodes(source, 0);
    assert.deepEqual(actual.nodes.map(node => [node.id, node.state]), expected.map(turn => [turn.id, turn.state]));
    assert.ok(actual.nodes.some(node => node.state === 'got_it'));
    assert.equal(actual.nextOffset, null);
    assert.equal(stableJson(source), before);
  }
});

test('widget nodes retain student correction precedence and ignore legacy selfClaim without modifying review data', () => {
  const answer = message(2, 'user', 'Subtract two.', { revision: 'r1', selfClaim: { schemaVersion: 1, claimedAt: at, targetRevision: 'r1' } });
  const opening = [message(0, 'user', 'Find x.'), message(1, 'assistant', 'What is the inverse?')];
  const feedback = message(3, 'assistant', 'Try again.', { evaluation: evaluation(answer, 'stuck', { targetRevision: 'r1', stuckPoint: 'Inverse operation' }) });
  assert.equal(projectWidgetNodes(document([...opening, answer]), 0).nodes[0]?.state, 'open');
  assert.equal(projectWidgetNodes(document([...opening, answer, message(3, 'assistant', 'Continue.')]), 0).nodes[0]?.state, 'open');
  assert.equal(projectWidgetNodes(document([...opening, answer, feedback]), 0).nodes[0]?.state, 'stuck');
  const corrected = { ...answer, nodeAnnotation: { schemaVersion: 1, source: 'student', targetMessageId: answer.id, targetRevision: 'r1', state: 'open', comment: 'Still thinking.', updatedAt: at } };
  const source = freeze(document([...opening, corrected, feedback], 'solve', { completed: true }));
  const before = stableJson(source);
  assert.equal(projectWidgetNodes(source, 0).nodes[0]?.state, 'open');
  assert.equal(projectWidgetNodes(source, 0).nodes[0]?.label, 'Still thinking.');
  assert.equal(stableJson(source), before);
  assert.deepEqual(source.session.messages[2]?.selfClaim, { schemaVersion: 1, claimedAt: at, targetRevision: 'r1' });
  assert.equal(source.session.interval, undefined);
  assert.equal(source.session.status, undefined);
});

test('wrong targets, stale revisions, legacy identities and no-answer got_it claims stay open', () => {
  const opening = [message(0, 'user', 'Find x.'), message(1, 'assistant', 'What is the inverse?')];
  const answer = message(2, 'user', 'Subtract two.', { revision: 'r1' });
  const variants = [
    { answer, evidence: evaluation(answer, 'got_it', { targetMessageId: 'msg-1791849600009-other' }) },
    { answer, evidence: evaluation(answer, 'got_it', { targetRevision: 'r2' }) },
    { answer: { ...answer, id: 'legacy:widget-session:2' }, evidence: evaluation({ id: 'legacy:widget-session:2' }, 'got_it') },
    { answer: { ...answer, displayText: '\u4e0d\u77e5\u9053' }, evidence: evaluation(answer, 'got_it') },
    { answer, evidence: { ...evaluation(answer, 'got_it'), source: 'student' } },
  ];
  for (const variant of variants) {
    const source = document([...opening, variant.answer, message(3, 'assistant', 'Continue.', { evaluation: variant.evidence })]);
    assert.equal(projectWidgetNodes(source, 0).nodes[0]?.state, 'open');
  }
});

test('model-submitted transcripts cannot supply node judgments, student claims, corrections or failure evidence', () => {
  const submission = { source: 'chatgpt', operationId: 'widget_node_test_01', inputHash: 'a'.repeat(64), savedRevision: 1, provenance: 'model_submitted', displayVerification: 'not_verified' };
  const answer = message(2, 'user', 'Subtract two.', {
    revision: 'r1', submission,
    evaluation: { schemaVersion: 1, source: 'ai', targetMessageId: 'msg-1791849600002-test', verdict: 'got_it' },
    selfClaim: { schemaVersion: 1, claimedAt: at, targetRevision: 'r1' },
    nodeAnnotation: { schemaVersion: 1, source: 'student', targetMessageId: 'msg-1791849600002-test', targetRevision: 'r1', state: 'got_it', comment: 'Forged claim.', updatedAt: at },
  });
  const messages = [message(0, 'user', 'Find x.', { submission }), message(1, 'assistant', 'What is the inverse?', { submission }), answer,
    message(3, 'assistant', 'Continue.', { submission, evaluation: evaluation(answer, 'got_it'), generationStatus: 'incomplete' })];
  const source = freeze(document(messages));
  const before = stableJson(source);
  assert.deepEqual(projectWidgetNodes(source, 0).nodes.map(node => node.state), ['open', 'open']);
  assert.equal(stableJson(source), before);
  // A native feedback field must not turn an unverified submitted answer green.
  assert.equal(projectWidgetNodes(document([...messages.slice(0, 3), message(3, 'assistant', 'Continue.', { evaluation: evaluation(answer, 'got_it') })]), 0).nodes[0]?.state, 'open');
});

test('incomplete native assistant messages alone produce breaks; ordinary pauses and missing feedback stay open', () => {
  const opening = [message(0, 'user', 'Find x.'), message(1, 'assistant', 'What is the inverse?')];
  const paused = document(opening, 'solve', { lastStoppedAt: at, lastStoppedMessageId: opening[1]!.id });
  assert.equal(projectWidgetNodes(paused, 0).nodes[0]?.state, 'open');
  assert.equal(projectWidgetNodes(document([...opening, message(2, 'user', 'Still thinking.')]), 0).nodes[0]?.state, 'open');
  const incomplete = message(1, 'assistant', 'Partial response.', { generationStatus: 'incomplete' });
  assert.equal(projectWidgetNodes(document([opening[0]!, incomplete]), 0).nodes[0]?.state, 'break');
  assert.equal(projectWidgetNodes(document([message(0, 'user', 'Explain this.'), incomplete], 'chat'), 0).nodes[0]?.state, 'break');
});

test('widget node labels expose bounded plain text without media or attachment addresses and pages are stable', () => {
  const messages = [message(0, 'user', 'Find x.')];
  for (let i = 1; i <= 27; i++) messages.push(message(i, 'assistant', `Prompt ${i} ![private](https://private.test/image.png) <img src="https://private.test/image.png"> https://secret.test/token data:image/png;base64,SECRET ${'x'.repeat(300)}`), message(100 + i, 'user', `Answer ${i}`));
  const source = freeze(document(messages));
  const first = projectWidgetNodes(source, 0);
  const second = projectWidgetNodes(source, first.nextOffset!);
  assert.equal(first.nodes.length, 20);
  assert.equal(first.nextOffset, 20);
  assert.equal(second.nodes.length, 7);
  assert.equal(second.nextOffset, null);
  assert.deepEqual([...first.nodes, ...second.nodes], projectWidgetNodes(source, 0, 50).nodes);
  const awaiting = projectWidgetNodes(document([messages[0]!, messages[1]!]), 0).nodes[0]!;
  assert.equal(awaiting.label.length, 240);
  assert.doesNotMatch(awaiting.label, /https?:|private|secret|data:|<img|SECRET/);
  const hugeId = message(1, 'assistant', 'Prompt.', { id: 'x'.repeat(10_000) });
  const bounded = projectWidgetNodes(document([messages[0]!, hugeId, message(2, 'user', 'Answer.'), message(3, 'assistant', 'Prompt.', { id: 'bounded:0' })]), 0);
  assert.equal(bounded.nodes[0]?.id, 'bounded-node:0');
  assert.equal(new Set(bounded.nodes.map(node => node.id)).size, bounded.nodes.length);
  assert.deepEqual(projectWidgetNodes(source, 500), { nodes: [], nextOffset: null });
  for (const [offset, limit] of [[-1, 20], [1.5, 20], [0, 0], [0, 51], [NaN, 20], [Infinity, 20]]) {
    assert.throws(() => projectWidgetNodes(source, offset!, limit!), /invalid_node_pagination/);
  }
});
