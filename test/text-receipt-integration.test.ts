import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { admissionDatabase, admissionUser } from './study-admission-support.ts';
import { createAskClaudeHandler } from '../cloudflare/api/ai/study-answer.js';
import { resolveProviderTokenPricing } from '../shared/providerTokenBilling.ts';
import { DEEPSEEK_V41_FLASH_MODEL } from '../shared/deepseekModels.ts';
import { isRetryableAiError } from '../src/ai/studyApi.ts';
import { textReceiptRequest } from '../src/ai/textReceiptRequest.ts';
import { expireTextReceipts } from '../cloudflare/api/ai/textReceipt.ts';
import type { SupabaseClient } from '@supabase/supabase-js';

const body = { subject: 'math', mode: 'solve', requestKey: 'session:message', messages: [{ role: 'user', content: 'Explain x + 2 = 5' }] };
async function fixture(failRpc?: string, loseBegin = false) {
  const db = await admissionDatabase();
  await db.exec(await readFile(new URL('../supabase_study_text_receipts.sql', import.meta.url), 'utf8'));
  const user = await admissionUser(db, 'pro');
  const calls: string[] = [];
  const client = { rpc(name: string, args: Record<string, unknown> = {}) {
    calls.push(name);
    const promise = (async () => {
      if (name === failRpc && !loseBegin) return { data: null, error: { message: 'offline' } };
      const values = Object.values(args);
      const result = await db.query(`select * from public.${name}(${values.map((_,i) => `$${i+1}`).join(',')})`,values);
      if (name === failRpc) return { data: null, error: { message: 'response lost' } };
      const scalar = ['study_text_receipt_begin','study_text_receipt_finish','study_text_receipt_heartbeat'].includes(name);
      return { data: scalar ? Object.values(result.rows[0]!)[0] : result.rows, error: null };
    })();
    return Object.assign(promise, { abortSignal: () => promise });
  }};
  const handler = createAskClaudeHandler({
    env: { STUDY_ADMISSION_RPC: '1', DEEPSEEK_API_KEY: 'local-test' }, getClient: () => client,
    requireUser: async () => ({ id: user, user_metadata: {} }),
    tokenPricingForModel: () => resolveProviderTokenPricing('deepseek',DEEPSEEK_V41_FLASH_MODEL),
    loadPromptMemories: async () => ({ ids: {}, used: [], text: '', contextText: '', tools: null, markUsed: () => calls.push('memory:used') }),
    fetchImpl: async (_url: unknown, init?: RequestInit) => {
      calls.push('provider');
      if (JSON.parse(String(init?.body)).stream) return new Response('data: '+JSON.stringify({ id: 'provider-local',choices:[{delta:{content:'Subtract two.'},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:2}})+'\n\ndata: [DONE]\n\n', {headers:{'Content-Type':'text/event-stream'}});
      return Response.json({ id:'provider-local',choices:[{message:{content:'Subtract two.'},finish_reason:'stop'}],usage:{prompt_tokens:3,completion_tokens:2} });
    },
  });
  const run = async (extra: Record<string, unknown> = {}) => {
    const result = await handler({httpMethod:'POST',headers:{},body:JSON.stringify({...body,...extra})});
    return { status: result.statusCode, text: await new Response(result.body).text() };
  };
  return { db, calls, run, client };
}
for (const stream of [false,true]) test(`receipt ${stream ? 'SSE' : 'JSON'} completion replay never reserves, dispatches, or repeats memory writes`, async () => {
  const f = await fixture();
  try {
    const first = await f.run({stream}); assert.equal(first.status,200,first.text);
    assert.ok(f.calls.indexOf('study_text_receipt_begin') < f.calls.indexOf('admit_study_answer'));
    const second = await f.run({stream}); assert.equal(second.status,409);
    assert.equal(JSON.parse(second.text).reason,'study_text_completed');
    assert.equal(f.calls.filter(x => x === 'provider').length,1);
    assert.equal(f.calls.filter(x => x === 'admit_study_answer').length,1);
    assert.equal(f.calls.filter(x => x === 'memory:used').length,1);
    assert.equal(f.calls.filter(x => x === 'settle_deepseek_token_usage').length,1);
  } finally { await f.db.close(); }
});
for (const rpc of ['study_text_receipt_claim','study_text_receipt_begin']) test(`${rpc} failure blocks billing and provider`, async () => {
  const f = await fixture(rpc);
  try {
    const result = await f.run(); assert.equal(result.status,503,result.text);
    assert.equal(f.calls.includes('admit_study_answer'),false);
    assert.equal(f.calls.includes('provider'),false);
    assert.equal(f.calls.includes('memory:used'),false);
  } finally { await f.db.close(); }
});
test('lost begin response and failed completion persistence both preserve duplicate protection', async () => {
  for (const [rpc, lostResponse] of [['study_text_receipt_begin',true],['study_text_receipt_finish',true],['study_text_receipt_finish',false]] as const) {
    const f = await fixture(rpc,lostResponse);
    try {
      const first = await f.run(); assert.equal(first.status,rpc.endsWith('begin')?503:200,first.text);
      const second = await f.run(); assert.equal(second.status,409,second.text);
      assert.equal(f.calls.filter(x => x === 'provider').length,rpc.endsWith('begin')?0:1);
    } finally { await f.db.close(); }
  }
});
test('simultaneous requests dispatch once; legacy and extraction requests do not claim receipts', async () => {
  const f = await fixture();
  try {
    const pair = await Promise.all([f.run(), f.run()]);
    assert.deepEqual(pair.map(r=>r.status).sort(),[200,409]);
    assert.equal(f.calls.filter(x=>x==='provider').length,1);
    f.calls.length=0;
    const legacy = await f.run({requestKey:undefined}); assert.equal(legacy.status,200,legacy.text);
    await f.run({phase:'question_extraction'});
    const image = await f.run({messages:[{role:'user',content:[{type:'image',source:{type:'base64',media_type:'image/png',data:'aGVsbG8='}},{type:'text',text:'Read this'}]}]});
    assert.equal(image.status,200,image.text);
    assert.equal(f.calls.some(x=>x.startsWith('study_text_receipt_')),false);
  } finally { await f.db.close(); }
});
test('all-free calls still claim receipts, and a stale dispatched attempt requires confirmation', async () => {
  const f = await fixture();
  try {
    await f.db.exec(`update public.app_settings set setting_value='{"mode":"all_free"}'::jsonb where setting_key='product_mode'`);
    const first = await f.run(); assert.equal(first.status,200,first.text);
    assert.equal(f.calls.includes('settle_deepseek_token_usage'),false);
    await f.db.exec("update public.study_text_receipts set status='running',heartbeat_at=now()-interval '2 minutes'");
    const retry = await f.run(); assert.equal(retry.status,409,retry.text);
    assert.equal(JSON.parse(retry.text).reason,'study_text_uncertain');
    assert.equal(f.calls.filter(x=>x==='provider').length,1);
  } finally { await f.db.close(); }
});
test('maintenance removes expired receipts through the service RPC', async () => {
  const f = await fixture();
  try {
    await f.run(); await f.db.exec("update public.study_text_receipts set expires_at=now()-interval '1 second'");
    await expireTextReceipts(f.client as unknown as SupabaseClient);
    assert.equal((await f.db.query('select * from public.study_text_receipts')).rows.length,0);
  } finally { await f.db.close(); }
});

function storage() {
  const data = new Map<string,string>();
  return { getItem:(key:string)=>data.get(key) || null, setItem:(key:string,value:string)=>{data.set(key,value);} };
}
for(const reason of ['study_text_completed','study_text_uncertain']) test(`confirmation for ${reason}: cancel sends no new request, approval persists a new account-scoped key`,async()=>{
  const store = storage(), keys: (string|undefined)[] = [];
  const send = async(key?:string)=>{keys.push(key);if(key==='original') throw Object.assign(new Error('blocked'),{reason});return 'answer';};
  const options = {owner:'account-a',generationKey:'original',storage:store};
  await assert.rejects(textReceiptRequest(send,{...options,confirm:()=>false}));
  assert.deepEqual(keys,['original']); keys.length=0;
  assert.equal(await textReceiptRequest(send,{...options,confirm:()=>true}),'answer');
  assert.equal(keys.length,2); const approved=keys[1];assert.notEqual(approved,'original'); keys.length=0;
  await textReceiptRequest(send,{...options,confirm:()=>{throw new Error('unexpected dialog');}});
  assert.deepEqual(keys,[approved]); keys.length=0;
  await assert.rejects(textReceiptRequest(send,{...options,owner:'account-b',confirm:()=>false}));
  assert.deepEqual(keys,['original']);
});
test('receipt transport never automatically regenerates running/unavailable requests or bypasses failed local persistence',async()=>{
  for(const reason of ['study_generation_in_progress','study_text_receipt_unavailable']) {
    let calls=0;
    await assert.rejects(textReceiptRequest(async()=>{calls++;throw Object.assign(new Error('blocked'),{reason});},
      {owner:'a',generationKey:'key',storage:storage(),confirm:()=>{throw new Error('must not confirm');}}));
    assert.equal(calls,1);
  }
  let calls=0;
  await assert.rejects(textReceiptRequest(async()=>{calls++;throw Object.assign(new Error('blocked'),{reason:'study_text_completed'});},
    {owner:'a',generationKey:'key',storage:{getItem:()=>null,setItem:()=>{throw new Error('full');}},confirm:()=>true}),
    (error: {reason?:string})=>error.reason==='study_text_storage_failed');
  assert.equal(calls,1);
});

test('all receipt recovery states keep the existing manual retry control available', () => {
  for(const reason of ['study_text_completed','study_text_uncertain','study_text_receipt_unavailable','study_generation_in_progress','study_text_storage_failed']) {
    assert.equal(isRetryableAiError({reason}),true,reason);
  }
});
