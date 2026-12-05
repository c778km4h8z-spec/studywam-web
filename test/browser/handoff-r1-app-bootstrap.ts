import { featuresForPlan } from "../../shared/billing.ts";
import { encodeSseEvent } from "../../shared/sse.ts";
import { createDiagramStreamFilter, projectDiagramMessage, studentDiagramText } from "../../shared/diagramMessage.ts";
import { normalizeDiagramForbidList, practiceForbidLabels } from "../../shared/practiceForbid.ts";
import { PRESETS } from "../diagram-fixtures.ts";
if(location.hostname!=="127.0.0.1"||location.port!=="5198")throw new Error("Local acceptance origin required");
const params=new URLSearchParams(location.search), en=params.get("locale")==="en";
const practiceScenario = params.get("practiceForbid") === "1";
const recoveryScenario = params.get("recovery") || "";
const recoveryPlot = recoveryScenario === "alias" || recoveryScenario === "pole" || recoveryScenario === "step";
const recoveryRaw = `${en ? "Inspect the curve." : "观察曲线。"}\n<diagram>${JSON.stringify({
  schemaVersion: 1, type: "plot", title: en ? "Sampling check" : "曲线检查",
  alt: en ? "Compare the expression and its domain before using the graph." : "使用图像前，请核对表达式与定义域。",
  x: [0, 1], ...(recoveryScenario === "pole" ? { y: [-1000, 1000] } : recoveryScenario === "step" ? { y: [-2, 2] } : {}),
  fns: [{ expr: recoveryScenario === "alias" ? "sin(400*pi*x)" : recoveryScenario === "step" ? "abs(x-0.501)/(x-0.501)" : "1/(x-0.501)", label: en ? "Given expression" : "给定式子", role: "given" }],
})}</diagram>\n${en ? "Explain what happens near the break." : "说明断点附近发生了什么。"}`;
const recoveryFeedback = JSON.stringify({
  verdict: en ? "The expression x^2-2x+3 needs a constant check." : "式子 x^2-2x+3 的常数项仍需核对。",
  correct: [en ? "You used the right identity." : "你使用了正确的恒等式。"],
  missed: [en ? "The constant term still needs checking." : "常数项仍需核对。"],
  next: en ? "Compare (x-1)^2 with x^2-2x+1." : "比较 (x-1)^2 与 x^2-2x+1。",
  score: { earned: 2, total: 4 }, annotations: [],
});
const practiceStem = en ? "Describe the graph of y = x^2 - 2x + 3 and find its vertex." : "观察函数 y = x^2 - 2x + 3 的图像，求它的顶点。";
const practiceQuestion = { generatedId: "qa-practice-question", stem: practiceStem, answer: "(1, 2)",
  explanation: en ? "Complete the square." : "先配方。", focus: en ? "Quadratic graph" : "二次函数图像", sourceId: "qa-practice-entry" };
const practiceJob = { id: "qa-practice-job", status: "succeeded", subject: "math", source_ids: ["qa-practice-entry"],
  created_at: "2026-10-09T00:00:00.000Z", questions: [practiceQuestion] };
const practiceReply = `${en ? "Read the curve before finding the vertex." : "先观察曲线，再找顶点。"}\n<diagram>${JSON.stringify({
  schemaVersion: 1, type: "plot", title: en ? "Given parabola" : "给定函数", alt: en ? "A quadratic curve opens upward." : "一条开口向上的二次函数曲线。",
  x: [-1, 3], fns: [{ expr: "x^2-2x+3", label: en ? "Given expression" : "给定式子", role: "given" }],
  points: [{ x: 1, y: 2, label: en ? "Vertex (1, 2)" : "顶点 (1, 2)", role: "given" }],
})}</diagram>\n${en ? "What is the vertex?" : "顶点在哪？"}`;
localStorage.setItem("studywam-locale",en?"en":"zh");
Date.prototype.getHours=()=>params.get("theme")==="night"?21:12;
const owner="notebooks-local-acceptance", prefix=`studywam-account-v1:${owner}:`;
localStorage.setItem(`msc-cloud-backup-preference-v1:${owner}`,"false");
localStorage.setItem(prefix+"thinking-mode-v1","on");
if (practiceScenario && (params.get("capture") === "1" || !localStorage.getItem(prefix + `qa-practice-forbid-${en}`))) {
  const stamp = "2026-10-09T00:00:00.000Z";
  localStorage.setItem(prefix + "error-log", JSON.stringify([{ id: "qa-practice-entry", problem: practiceStem,
    source: "generated_practice", diagramForbid: practiceForbidLabels(practiceQuestion.answer), subject: "math",
    chapter: "", category: "", imageIds: [], notebookId: "qa-practice-book", sectionId: null,
    dateAdded: stamp.slice(0, 10), nextReview: stamp.slice(0, 10), updatedAt: stamp, status: "active", repetition: 0, interval: 0, easiness: 2.5,
  }]));
  localStorage.setItem(prefix + "notebooks-v1", JSON.stringify([{ id: "qa-practice-book", name: en ? "Practice" : "练习",
    cover: "grid", sections: [], sortOrder: 0, createdAt: stamp, updatedAt: stamp }]));
  localStorage.setItem(prefix + "study-subject", "math");
  localStorage.setItem(prefix + "notebooks-migration-v1", "1");
  localStorage.setItem(prefix + `qa-practice-forbid-${en}`, "1");
}
if(params.get("capture")==="1")localStorage.setItem(prefix+"msc-draft-problem-text","(x-1)^2+3");
const preset=PRESETS.find(p=>p.key===(params.get("diagram")==="bad"?"plot":params.get("diagram")||"plot"))||PRESETS[0];
const raw=recoveryPlot ? recoveryRaw : en?`Compare the shapes.\n<diagram>${JSON.stringify({schemaVersion:1,type:"plot",title:"Compare two lines",alt:"Your expression is one unit higher than the given expression.",x:[-0.5,3],fns:[{expr:"x^2-2x+3",label:"Given expression",role:"given"},{expr:"(x-1)^2+3",label:"Your expression",role:"student"}],gap:{x:1,from:2,to:3,text:"Gap of 1"}})}</diagram>\nWhere did the extra unit come from?`:preset.reply;
const history=Array.from({length:13},(_,i)=>({id:`qa-r1-${i}`,historyType:i%3===0?"chat":i%3===1?"solve":"explain",subject:"math",title:en?`Study record ${i+1}`:`学习记录 ${i+1}`,problem:preset.student||"(x-1)^2+3",createdAt:new Date(Date.UTC(2026,9,7,12-i)).toISOString(),updatedAt:new Date(Date.UTC(2026,9,7,12-i)).toISOString(),messages:[{id:`qa-u-${i}`,role:"user",displayText:preset.student||"(x-1)^2+3"},{id:`qa-a-${i}`,role:"assistant",...projectDiagramMessage(raw,{student:preset.student||"(x-1)^2+3"})}]}));
if(recoveryScenario === "feedback-legacy") {
  const legacyRaw=recoveryFeedback.slice(0,-18);
  const legacy={...history[0],id:"qa-legacy-malformed",historyType:"explain",title:en?"Earlier feedback":"旧反馈",
    explanation:en?"I expanded the brackets.":"我展开了括号。",feedbackRaw:legacyRaw,
    createdAt:"2026-10-09T00:00:00.000Z",updatedAt:"2026-10-09T00:00:00.000Z",
    messages:[{id:"qa-legacy-user",role:"user",displayText:en?"I expanded the brackets.":"我展开了括号。"},
      {id:"qa-legacy-assistant",role:"assistant",displayText:legacyRaw}],
  };
  history.unshift(legacy);
}
// Seed once per locale/case so reload tests exercise persistence without replacing it.
if(params.get("capture")==="1" || !localStorage.getItem(prefix+`qa-handoff-${en}-${preset.key}`)) {
  const { saveHistorySession }=await import("../../src/localStudyStorage.ts");
  for(const session of history) await saveHistorySession({...session,ownerId:owner});
  localStorage.setItem(prefix+`qa-handoff-${en}-${preset.key}`,"1");
}
let requests=0;
const nativeFetch=window.fetch.bind(window);
window.fetch=async(input,init)=>{
 const url=new URL(typeof input==="string"?input:input instanceof URL?input.href:input.url,location.origin);
 if(url.origin!==location.origin)throw new Error("External requests disabled in acceptance fixture");
 if(!/^\/(api\/|\.netlify\/)/.test(url.pathname))return nativeFetch(input,init);
 const path=url.pathname.replace("/.netlify/functions/","/api/");
 if(path==="/api/ask-claude"){
  requests++;document.body.dataset.qaRequests=String(requests);
  const submitted = JSON.parse(String(init?.body || "{}"));
  const forbid = normalizeDiagramForbidList(submitted.diagramForbid);
  document.body.dataset.qaForbid = JSON.stringify(forbid);
  const encoder=new TextEncoder();let timer:ReturnType<typeof setTimeout>|undefined;let canceled=false;
  return new Response(new ReadableStream<Uint8Array>({start(channel){
   const send=(event:string,data:unknown)=>channel.enqueue(encoder.encode(encodeSseEvent(event,data)));
   send("start",{requestId:`qa-${requests}`});send("thinking",{});
   const fail=params.get("diagram")==="bad"&&requests===1;
   let reply=fail?'Before<diagram>{"alt":"Text alternative","schemaVersion":9}</diagram>After':practiceScenario ? practiceReply : raw;
   if(recoveryScenario === "feedback-prefix") reply=`${en ? 'Intro [0,1 "unpaired quote. ' : '说明 [0,1 "未配对引号。 '}${recoveryFeedback}`;
   if(recoveryScenario === "feedback-invalid") reply=requests===1 ? recoveryFeedback.slice(0, -18) : recoveryFeedback;
   if(recoveryScenario === "feedback-legacy") reply=recoveryFeedback;
   if(params.get("explainInitial")==="1"&&requests===1)reply=JSON.stringify({verdict:reply,correct:[en?"You rewrote the expression.":"你改写了原式。"],missed:[en?"Check the constant term.":"再核对常数项。"],next:en?"Expand your expression and compare each term.":"展开你写的式子，逐项比较。"});
   const marker=reply.indexOf("<diagram>"),split=marker < 0 ? Math.floor(reply.length * .7) : marker+9,filter=createDiagramStreamFilter(practiceScenario ? {
    forbid: forbid || undefined, student: studentDiagramText(Array.isArray(submitted.messages) ? submitted.messages : []),
   } : {});
   timer=setTimeout(()=>{if(canceled)return;send("delta",{text:filter.push(reply.slice(0,split))});timer=setTimeout(()=>{if(canceled)return;send("delta",{text:filter.push(reply.slice(split))+filter.finish()});send("usage",{usage:{allowed:true,planKey:"max",features:{...featuresForPlan("max"),cloudBackup:false},remaining:999,quotaLimit:1000,quotaUsed:1,input_tokens:5,output_tokens:10}});send("done",{finishReason:"stop"});channel.close();},params.get("slow")==="1"||(params.get("slowFirst")==="1"&&requests===1)?90000:1200);},Math.min(4000,Math.max(400,Number(params.get("thinkMs")||400)||400)));
  },cancel(){canceled=true;clearTimeout(timer);document.body.dataset.qaCancels=String(Number(document.body.dataset.qaCancels||0)+1);}}),{headers:{"Content-Type":"text/event-stream"}});
 }
 switch(path){
  case "/api/check-usage":return Response.json({ok:true,allowed:true,planKey:"max",productMode:"subscriptions",features:{...featuresForPlan("max"),cloudBackup:false},remaining:1000,quotaLimit:1000,quotaUsed:0});
  case "/api/account-status":return Response.json({banned:false});
  case "/api/feedback":return Response.json({ok:true,items:[],feedback:[],unreadCount:0});
  case "/api/manual-payment":return String(init?.body||"").includes("getAdminStatus")?Response.json({error:"Synthetic non-admin",reason:"forbidden"},{status:403}):Response.json({ok:true,isAdmin:false,orders:[],order:null});
  case "/api/app-settings":return Response.json({ok:false,error:"Synthetic non-admin",reason:"forbidden"},{status:403});
  case "/api/max-gift":return Response.json({status:"ineligible"});
  case "/api/practice-generation": {
   if (JSON.parse(String(init?.body || "{}")).action !== "list") throw new Error("Generation is disabled in acceptance fixture");
   return Response.json({ jobs: practiceScenario ? [practiceJob] : [] });
  }
  case "/api/card-generation":return Response.json({jobs:[]});
  default:return Response.json({error:"Unmocked local API",reason:"not_mocked"},{status:404});
 }
};
await import("../../src/main.tsx");
// Optional visible, read-only DOM diagnostics for local screenshot acceptance.
if(params.get("diagnostics")==="1") {
  const output=document.createElement("output");output.id="qa-dom-observation";
  output.style.cssText="position:fixed;right:0;bottom:0;z-index:9999;display:block;width:min(390px,100vw);box-sizing:border-box;overflow-wrap:anywhere;padding:6px;background:white;color:black;font:11px/1.4 monospace;pointer-events:none";
  document.body.append(output);
  const timer=setInterval(()=>{
    const focused=document.activeElement as HTMLElement|null;
    const recent=document.querySelector('.msc-nav-layer:not([aria-hidden]) .msc-recent')||document.querySelector('.msc-desktop-sidebar .msc-recent');
    const visibleText=document.body.innerText.replace(output.textContent||"","");
    output.dataset.feedbackBlocks=String(document.querySelectorAll('.msc-feedback-block').length);
    output.dataset.feedbackScore=document.querySelector('.msc-feedback-score-badge')?.textContent?.trim()||"";
    output.dataset.feedbackError=document.querySelector('.msc-error-msg')?.textContent?.trim()||"";
    output.dataset.rawFeedback=String(/"(?:verdict|correct|missed|next|annotations|score)"\s*:/.test(visibleText));
    output.textContent=JSON.stringify({route:location.pathname,focus:focused?.id||focused?.getAttribute("aria-label")||focused?.textContent?.trim().slice(0,24),recent:recent?.querySelectorAll(".msc-recent-item").length,overflow:document.documentElement.scrollWidth>innerWidth,dialog:document.querySelectorAll('[role="dialog"],[role="alertdialog"]').length,pending:document.querySelectorAll('.msc-diagram-pending').length,rawJSON:document.body.innerText.replace(output.textContent||"","").includes('schemaVersion'),requests:document.body.dataset.qaRequests||"0",cancels:document.body.dataset.qaCancels||"0",forbid:document.body.dataset.qaForbid,diagrams:document.querySelectorAll('.msc-diagram').length,answerLabel:Array.from(document.querySelectorAll('.msc-diagram')).some(card=>card.textContent?.includes('(1, 2)')),motion:document.querySelector('.msc-bounce')?.getAttribute('data-motion')});
    output.textContent+=` feedback=${output.dataset.feedbackBlocks} score=${output.dataset.feedbackScore} rawFeedback=${output.dataset.rawFeedback} error=${output.dataset.feedbackError} powers=${document.querySelectorAll('msup,msubsup').length}`;
  },120);
  import.meta.hot?.dispose(()=>{clearInterval(timer);output.remove();});
}
