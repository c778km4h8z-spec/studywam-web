import test from 'node:test';
import assert from 'node:assert/strict';
import { redoImageIds } from '../src/solve/redoImageIds.ts';

const history = [
  { id: 'linked', ownerId: 'alice', wrongBookEntryId: 'wrong', completed: true,
    messages: [{ imageIds: ['original'] }, { imageIds: ['answer'] }] },
];

test('redo recovers original history images for an image-only entry with no image references', () => {
  assert.deepEqual(redoImageIds({ id: 'wrong', historySessionId: 'linked' }, history, 'alice'), ['original']);
  assert.deepEqual(redoImageIds({ id: 'wrong' }, history, 'alice'), ['original']);
  assert.deepEqual(redoImageIds({ explainHistorySessionId: 'linked' }, history, 'alice'), ['original']);
});

test('redo keeps entry images and prioritizes the explicitly linked original session', () => {
  const sessions = [{ id: 'other', wrongBookEntryId: 'wrong', messages: [{ imageIds: ['other'] }] }, ...history];
  assert.deepEqual(redoImageIds({ id: 'wrong', imageIds: ['entry'] }, sessions, 'alice'), ['entry']);
  assert.deepEqual(redoImageIds({ id: 'wrong', imageId: 'legacy' }, sessions, 'alice'), ['legacy']);
  assert.deepEqual(redoImageIds({ id: 'wrong', historySessionId: 'linked' }, sessions, 'alice'), ['original']);
});

test('redo never borrows another account, unrelated question, or a later answer image', () => {
  assert.deepEqual(redoImageIds({ id: 'wrong', historySessionId: 'linked' }, history, 'bob'), []);
  assert.deepEqual(redoImageIds({ id: 'unrelated' }, history, 'alice'), []);
  assert.deepEqual(redoImageIds({}, [{ messages: [{ imageIds: ['unrelated'] }] }], 'alice'), []);
  assert.deepEqual(redoImageIds({ id: 'wrong' }, [
    { wrongBookEntryId: 'wrong', messages: [{}, { imageIds: ['answer'] }] },
  ], 'alice'), []);
});

test('redo can recover a legacy first-message image past a newer image-less redo session', () => {
  assert.deepEqual(redoImageIds({ id: 'wrong', historySessionId: 'empty' }, [
    { id: 'empty', wrongBookEntryId: 'wrong', messages: [{}] },
    { wrongBookEntryId: 'wrong', messages: [{ imageId: 'original' }] },
  ], 'alice'), ['original']);
});
