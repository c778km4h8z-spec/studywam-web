import { featuresForPlan } from '../../shared/billing.ts';
import { encodeSseEvent } from '../../shared/sse.ts';
import { contentHash, conversationOperationId, stableJson, validateConversation } from '../../shared/conversationCloud.ts';
import { matchingConversationSearchMetadata } from '../../shared/conversationSearchMetadata.ts';
if (location.hostname !== '127.0.0.1' || !['5220','5221'].includes(location.port)) throw new Error('Dedicated synthetic origin required');
const params = new URLSearchParams(location.search), saved = JSON.parse(sessionStorage.getItem('combined-config') || '{}');
const config = { locale: params.get('locale') || saved.locale || 'zh', theme: params.get('theme') || saved.theme || 'day' };
sessionStorage.setItem('combined-config', JSON.stringify(config));
localStorage.setItem('studywam-locale', config.locale);
Date.prototype.getHours = () => config.theme === 'night' ? 21 : 12;
const owner = sessionStorage.getItem('combined-current-owner') || 'combined-owner-a', prefix = `studywam-account-v1:${owner}:`, en = config.locale === 'en', stamp = '2026-10-01T10:00:00.000Z';
const entries = [{ id: 'qa-entry', notebookId: 'qa-book-0', sectionId: 'qa-force', title: en ? 'Forces on a slope' : '斜面受力', problem: en ? 'A block remains at rest on a slope. Explain friction.' : '木块在斜面上静止，解释摩擦力方向。', subject: 'physics', chapter: '力学', chapterDetail:'', category: '', categoryDetail:'', source:'manual', status: 'active', nextReview: '2026-10-01', dateAdded: '2026-10-01', updatedAt: stamp, reviewCount: 0, repetition: 0, interval: 1, easiness: 2.5, imageIds: [] }];
const cards = [{ id: 'qa-card', notebookId: 'qa-book-0', sectionId: 'qa-force', front: en ? "Newton's second law" : '牛顿第二定律', back: '$F=ma$', subject: '物理', status: 'active', nextReview: '2026-10-01', dateAdded: '2026-10-01', updatedAt: stamp, interval: 1, repetition: 0, easiness: 2.5 }];
const books = [{ id: 'qa-book-0', name: en ? 'Mechanics revision' : '力学复习', cover: 'grid', sections: [{ id: 'qa-force', name: en ? 'Forces' : '受力分析', sortOrder: 0 }], sortOrder: 0, createdAt: stamp, updatedAt: stamp }];
if (params.get('auth') !== 'guest' && !localStorage.getItem(prefix + 'combined-seeded')) {
 for (const [key, value] of Object.entries({ 'error-log': entries, flashcards: cards, 'notebooks-v1': books })) localStorage.setItem(prefix + key, JSON.stringify(value));
 for (const key of ['migration-complete','notebooks-migration-v1','combined-seeded']) localStorage.setItem(prefix + key, '1');
 localStorage.setItem(prefix + 'study-subject','physics'); localStorage.setItem(prefix + 'last-notebook-v1','qa-book-0');
 localStorage.setItem(prefix + 'help-onboarding-v1', JSON.stringify({ version:1, status:'skipped' }));
}
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`, 'true');
localStorage.setItem(prefix + 'thinking-mode-v1','off');
type Scenario = { text: string; delayMs?: number; search?: { status?: 'searching' | 'unavailable' | 'limit_reached' | 'no_results'; sources: unknown[] }; observerDisconnect?: boolean };
type Job = { jobId: string; ownerId: string; body: Record<string, any>; scenario: Scenario; readyAt: number; cancelled?: boolean; settled?: boolean };
const fixture = { config, owner, scenarios: [] as Scenario[], requests: JSON.parse(sessionStorage.getItem('combined-requests') || '[]') as Record<string, any>[], jobs: JSON.parse(sessionStorage.getItem('combined-jobs') || '{}') as Record<string, Job>, cloud: JSON.parse(sessionStorage.getItem('combined-cloud') || '[]') as Record<string, any>[], conversations: JSON.parse(sessionStorage.getItem('combined-conversations') || '{}') as Record<string, any>, external: [] as string[], unmocked: [] as string[], offline: false, cloudFail: false, searchMetadataSupported: true, submitCount: Number(sessionStorage.getItem('combined-submit-count') || 0), settlements: Number(sessionStorage.getItem('combined-settlements') || 0), cancels: Number(sessionStorage.getItem('combined-cancel-count') || 0), observerAborts: 0, cloudController: null as any, conversationRunner: null as null | (() => Promise<void>) };
Object.assign(window, { combinedFixture: fixture });
function persist() { sessionStorage.setItem('combined-requests',JSON.stringify(fixture.requests)); sessionStorage.setItem('combined-jobs',JSON.stringify(fixture.jobs)); sessionStorage.setItem('combined-cloud',JSON.stringify(fixture.cloud));sessionStorage.setItem('combined-conversations',JSON.stringify(fixture.conversations)); sessionStorage.setItem('combined-submit-count',String(fixture.submitCount)); sessionStorage.setItem('combined-settlements',String(fixture.settlements));sessionStorage.setItem('combined-cancel-count',String(fixture.cancels)); }
const result = (job: Job) => ({ content: [{ type:'text',text:job.scenario.text }], ...(job.scenario.search ? { searchSources: job.scenario.search.sources, searchStatus: job.scenario.search.status } : {}) });
function status(job: Job) { if (!job.cancelled && Date.now() >= job.readyAt && !job.settled) { job.settled=true; fixture.settlements++; persist(); } return { jobId:job.jobId, transport:'queue', status:job.cancelled ? 'failed' : job.settled ? 'succeeded' : 'running', ...(job.cancelled ? { cancelled:true } : {}), ...(job.settled ? { response:{ statusCode:200,body:JSON.stringify(result(job)) } } : {}) }; }
const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
 const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, location.origin);
 if (url.origin !== location.origin) { fixture.external.push(url.href); throw new Error('External requests blocked'); }
 if (!/^\/(api\/|\.netlify\/)/.test(url.pathname)) return nativeFetch(input,init);
 const path=url.pathname.replace('/.netlify/functions/','/api/'), body= typeof init?.body === 'string' ? JSON.parse(init.body) : {};
 const actor = sessionStorage.getItem('combined-current-owner') || 'combined-owner-a';
 fixture.requests.push({ path, method:init?.method || 'GET', body, actor, query:Object.fromEntries(url.searchParams) }); persist();
 if (fixture.offline) throw new TypeError('Synthetic browser offline');
 if (path === '/api/study-reply-status') { const job=fixture.jobs[url.searchParams.get('jobId') || '']; return job && job.ownerId === actor ? Response.json(status(job)) : Response.json({reason:'study_job_not_found'}, {status:404}); }
 if (path === '/api/study-reply-submit') {
  if (!fixture.jobs[body.jobId]) { const scenario=fixture.scenarios.shift(); if (!scenario) throw new Error('No queued synthetic response'); fixture.jobs[body.jobId] = { jobId:body.jobId,ownerId:actor,body,scenario,readyAt:Date.now()+(scenario.delayMs || 120) }; fixture.submitCount++; persist(); }
  return Response.json({ jobId:body.jobId,status:'queued',transport:'queue' });
 }
 if (path === '/api/study-reply-cancel') { const job=fixture.jobs[body.jobId]; if (job) job.cancelled=true; fixture.cancels++; persist(); return Response.json({jobId:body.jobId,cancelled:true}); }
 if (path === '/api/study-reply-stream') {
  const job=fixture.jobs[url.searchParams.get('jobId') || '']; if (!job) return Response.json({reason:'study_job_not_found'},{status:404});
  let closed=false; let timer: ReturnType<typeof setTimeout>; const encoder=new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({ start(channel) {
   const send=(event:string,data:unknown)=>channel.enqueue(encoder.encode(encodeSseEvent(event,data)));
   send('start',{requestId:job.jobId});
   timer=setTimeout(() => { if(closed)return; if (fixture.offline || job.scenario.observerDisconnect) { closed=true; channel.error(new TypeError('Synthetic observer connection lost')); return; }
    if(job.cancelled){closed=true;channel.error(new DOMException('Stopped','AbortError'));return;}
    status(job); if(job.scenario.search) send('search',job.scenario.search); send('delta',{text:job.scenario.text}); send('done',{finishReason:'stop',result:result(job)}); closed=true; channel.close();
   }, Math.max(5,job.readyAt-Date.now()));
   init?.signal?.addEventListener('abort',()=>{if(closed)return;closed=true;fixture.observerAborts++;clearTimeout(timer);channel.error(new DOMException('Observer stopped','AbortError'));},{once:true});
  },cancel(){closed=true;clearTimeout(timer);fixture.observerAborts++;} }),{headers:{'Content-Type':'text/event-stream'}});
 }
 if(path === '/api/ask-claude') { const scenario=fixture.scenarios.shift(); if(!scenario)throw new Error('No synthetic direct response'); return new Response([encodeSseEvent('start',{requestId:'combined-direct'}),encodeSseEvent('delta',{text:scenario.text}),encodeSseEvent('done',{finishReason:'stop'})].join(''),{headers:{'Content-Type':'text/event-stream'}}); }
 if(path === '/api/cloud-backup') {
  if(body.action === 'pull') return Response.json({ok:true,records:fixture.cloud.filter(r=>r.actor===actor),hasMore:false,pullMode:'full',syncedAt:new Date().toISOString()});
  if(body.action === 'push') { if(fixture.cloudFail)return Response.json({reason:'internal_error'},{status:503}); for(const record of body.records){const index=fixture.cloud.findIndex(r=>r.actor===actor&&r.recordType===record.recordType&&r.localId===record.localId);const value={...record,actor};if(index<0)fixture.cloud.push(value);else fixture.cloud[index]=value;}persist();return Response.json({ok:true,action:'push',received:body.records.length,pushed:body.records.length,skipped:0,failed:[],syncedAt:new Date().toISOString()}); }
  if(body.action === 'status')return Response.json({ok:true,enabled:true,readOnly:false,counts:{mistake:0,flashcard:0,history:0,notebook:0},lastSyncAt:null});
 }
 if(path === '/api/conversations') {
  const scopedKey=JSON.stringify([actor,body.conversationId]),existing=fixture.conversations[scopedKey];
  if(body.action==='list')return Response.json({ok:true,rows:Object.entries(fixture.conversations).filter(([key])=>JSON.parse(key)[0]===actor).map(([,value])=>value.row),nextOffset:null});
  if(body.action==='get') {
   const capability=fixture.searchMetadataSupported?{searchMetadataSupported:true}:{};
   if(!existing)return Response.json({ok:true,row:null,...capability});
   const searchMetadata=fixture.searchMetadataSupported?await matchingConversationSearchMetadata(existing.searchMetadata||{schemaVersion:1,entries:[]},existing.document.session):undefined;
   return Response.json({ok:true,row:existing.row,document:existing.document,...(existing.placement?{placement:existing.placement}:{}),...capability,...(searchMetadata?{searchMetadata}:{})});
  }
  if(body.action==='put') {
   validateConversation(body.document);const hash=await contentHash(stableJson(body.document));
   if(body.searchMetadata!==undefined&&!fixture.searchMetadataSupported)return Response.json({reason:'conversation_search_metadata_unavailable'},{status:503});
   const incoming=body.searchMetadata!==undefined?await matchingConversationSearchMetadata(body.searchMetadata,body.document.session,true):undefined;
   if(body.operationId!==await conversationOperationId(body.conversationId,body.expectedRevision,hash,body.placement,body.searchMetadata))return Response.json({reason:'invalid_operation'},{status:400});
   const prior=existing?.operations?.[body.operationId];if(prior)return Response.json({ok:true,revision:prior.revision,contentHash:prior.hash});
   if(body.expectedRevision!==(existing?.row.revision||0))return Response.json({reason:'conversation_conflict'},{status:409});
   const metadataEntries=new Map((await matchingConversationSearchMetadata(existing?.searchMetadata||{schemaVersion:1,entries:[]},body.document.session)).entries.map(entry=>[entry.messageId,entry]));
   for(const entry of incoming?.entries||[])metadataEntries.set(entry.messageId,entry);
   const searchMetadata=fixture.searchMetadataSupported?{schemaVersion:1,entries:[...metadataEntries.values()]}:existing?.searchMetadata;
   const revision=(existing?.row.revision||0)+1;fixture.conversations[scopedKey]={row:{conversation_id:body.conversationId,revision,content_hash:hash},document:structuredClone(body.document),...(body.placement||existing?.placement?{placement:{...existing?.placement,...body.placement}}:{}),...(searchMetadata?{searchMetadata:structuredClone(searchMetadata)}:{}),operations:{...existing?.operations,[body.operationId]:{revision,hash}}};persist();return Response.json({ok:true,revision,contentHash:hash});
  }
  fixture.unmocked.push(path+':'+body.action);return Response.json({reason:'not_mocked'},{status:404});
 }
 if(path === '/api/notebook-study')return Response.json({ok:true,settings:{notebookId:body.notebookId,brief:en?'Explain forces before calculating.':'先解释受力再计算。',updatedAt:stamp},writable:true});
 if(path === '/api/notebook-materials')return Response.json({ok:true,materials:[],writable:true,quota:{usedBytes:0,limitBytes:2147483648,materialCount:0,materialLimit:20}});
 switch(path) {
  case '/api/check-usage':return Response.json({ok:true,allowed:true,planKey:'max',productMode:'subscriptions',notebookStudyAccess:{enabled:true,writable:true},webSearchEnabled:true,features:{...featuresForPlan('max'),notebookStudy:true,wrongBookImagesCloud:false},remaining:1000,quotaLimit:1000,quotaUsed:0,canUploadImages:true,maxImagesPerTurn:4});
  case '/api/account-status':return Response.json({banned:false});
  case '/api/wrong-book-images':return Response.json({ok:true,images:[]});
  case '/api/feedback':case '/api/community':return Response.json({ok:true,items:[],feedback:[],unreadCount:0});
  case '/api/manual-payment':return Response.json({ok:true,isAdmin:false,orders:[],order:null});
  case '/api/app-settings':return Response.json({ok:true,mode:'subscriptions'});
  case '/api/max-gift':return Response.json({status:'ineligible'});
  case '/api/practice-generation':case '/api/card-generation':return Response.json({jobs:[]});
  default:fixture.unmocked.push(path);return Response.json({reason:'not_mocked'},{status:404});
 }
};
await import('../../src/main.tsx');
