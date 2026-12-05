import test from 'node:test';
import assert from 'node:assert/strict';
import { learningWritesAllowed } from '../cloudflare/api/mcp/learningWriteGate.ts';
import { alice, bob } from './helpers/mcpHarness.ts';

test('new learning writes require an explicit mode and an intact nonempty account allowlist',()=>{
  const list=JSON.stringify([alice]);
  for (const mode of [undefined,'','off','on','1','ALLOWLIST','allowlist ','unknown']) {
    assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:mode,STUDY_MCP_LEARNING_WRITES_USER_IDS:list},alice),false);
  }
  for (const raw of [undefined,'','[]','null','{}','true',list.slice(0,-1),JSON.stringify(['*']),JSON.stringify(['alice@example.test']),JSON.stringify([alice,1]),JSON.stringify([alice,alice]),JSON.stringify([` ${alice}`]),' '.repeat(5001)]) {
    assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'allowlist',STUDY_MCP_LEARNING_WRITES_USER_IDS:raw},alice),false,String(raw));
  }
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'allowlist',STUDY_MCP_LEARNING_WRITES_USER_IDS:list},alice),true);
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'allowlist',STUDY_MCP_LEARNING_WRITES_USER_IDS:list},bob),false);
});

test('full opening is explicit and never inferred from an empty, invalid or leftover pilot list',()=>{
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'all'},bob),true);
  for (const raw of ['', '[]','null',JSON.stringify([alice])]) {
    assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'all',STUDY_MCP_LEARNING_WRITES_USER_IDS:raw},bob),false);
  }
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'all'},'alice'),false);
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'all'},null as never),false);
});

test('pilot UUID matching is canonical, bounded and rejects the entire list on a bad member',()=>{
  const ids=Array.from({length:100},(_,i)=>`00000000-0000-4000-8000-${(i+1).toString(16).padStart(12,'0')}`);
  const allowed=(values:string[])=>learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'allowlist',STUDY_MCP_LEARNING_WRITES_USER_IDS:JSON.stringify(values)},alice);
  assert.equal(allowed(ids),true);
  assert.equal(allowed([...ids,'00000000-0000-4000-8000-000000001001']),false);
  assert.equal(allowed([alice,'not-a-uuid']),false);
  const upper='AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
  assert.equal(learningWritesAllowed({STUDY_MCP_LEARNING_WRITES_MODE:'allowlist',STUDY_MCP_LEARNING_WRITES_USER_IDS:JSON.stringify([upper])},upper.toLowerCase()),true);
  assert.equal(allowed([upper,upper.toLowerCase(),alice]),false);
});
