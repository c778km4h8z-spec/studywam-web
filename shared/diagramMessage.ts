import { extractDiagram, validateSpec, diagramJson, labelWidth, createDiagramBoundaryScanner, MAX_DIAGRAMS, MAX_DIAGRAM_JSON, type DiagramSpec, type DiagramContext, type DiagramValidation } from "./diagramSpec.ts";
import { meaningfulDiagramAlt } from "./diagramAlt.ts";
import { quotedReplyStudentText } from "./quotedReply.ts";
export type StoredDiagram = { at: number; spec?: DiagramSpec; rejected?: true; alt?: string };
export type LiveDiagram = StoredDiagram & { pending?: true; /** Legacy failed card, never durable evidence. */ displayOnly?: true; failedTitle?: string };
export type DiagramAudit = (code: string, reasons: string[]) => void;
export function studentDiagramText(messages: readonly { role?: unknown; displayText?: unknown; content?: unknown; apiContent?: unknown }[]): string {
  return messages.filter(m=>m.role==="user").map(m=>{
    const content=m.displayText??m.content??m.apiContent;
    return typeof content==="string"?quotedReplyStudentText(content):Array.isArray(content)?content.map(part=>part&&typeof part==="object"&&typeof part.text==="string"?quotedReplyStudentText(part.text):"").join("\n"):"";
  }).join("\n");
}
/** The canonical body is marker-free. at counts UTF-16 offsets into that body. */
export function projectDiagramMessage(text: string, ctx: DiagramContext = {}, streaming = false) {
  let displayText="";const diagrams:LiveDiagram[]=[];
  for(const fragment of extractDiagram(text)){
    if(fragment.kind==="text"){displayText+=fragment.text;continue;}
    if(!fragment.closed){if(streaming)diagrams.push({at:displayText.length,pending:true});continue;}
    const result=validateSpec(fragment.json,ctx);
    if(result.ok&&result.spec)diagrams.push({at:displayText.length,spec:result.spec});
    else diagrams.push({at:displayText.length,rejected:true,alt:meaningfulDiagramAlt(result.alt)});
  }
  return {apiContent:displayText,displayText,...(diagrams.length?{diagrams}:{})};
}
export function persistedDiagrams(value: unknown): StoredDiagram[] {
  if(!Array.isArray(value))return [];
  return value.slice(0,MAX_DIAGRAMS).filter(d=>d&&Number.isSafeInteger(d.at)&&d.at>=0&&!d.pending&&!d.displayOnly).map(d=>({at:d.at,...(d.spec?{spec:d.spec}:{}),...(d.rejected===true?{rejected:true as const,alt:typeof d.alt==="string"?d.alt:""}:{})}));
}
export function restoreDiagramMarkers(text: string, value: unknown): string {
  const diagrams=persistedDiagrams(value);let result="",cursor=0;
  for(const d of diagrams){if(d.at<cursor||d.at>text.length)continue;result+=text.slice(cursor,d.at);result+=`<diagram>${diagramJson(d.spec||{alt:d.alt||"",rejected:true})}</diagram>`;cursor=d.at;}
  return result+text.slice(cursor);
}
/** Render-only failed cards preserve the old raw-diagram UI, without storing a
 * malformed descriptor. Pending cards still use the payload-free body token. */
export function restoreLiveDiagramMarkers(text: string, value: unknown): string {
  if (!Array.isArray(value) || !value.some(d => d?.displayOnly === true)) return restoreDiagramMarkers(text, value);
  let result = "", cursor = 0;
  for (const d of value.slice(0, MAX_DIAGRAMS)) {
    if (!d || !Number.isSafeInteger(d.at) || d.at < cursor || d.at > text.length || d.pending) continue;
    const stored = persistedDiagrams([d])[0];
    const failed = d.displayOnly === true && d.rejected === true && d.alt === "" && !d.spec;
    if (!stored && !failed) continue;
    result += text.slice(cursor, d.at) + `<diagram>${failed ? "{}" : diagramJson(stored.spec || { alt: stored.alt || "", rejected: true })}</diagram>`;
    cursor = d.at;
  }
  return result + text.slice(cursor);
}
export function validStoredDiagrams(value: unknown, text: string, ctx: DiagramContext = {}): boolean {
  if(!Array.isArray(value)||value.length>MAX_DIAGRAMS)return false;let previous=0;
  return value.every(d=>{
    if(!d||typeof d!=="object"||Array.isArray(d)||!Number.isSafeInteger(d.at)||d.at<previous||d.at>text.length||Object.keys(d).some(k=>!["at","spec","rejected","alt"].includes(k)))return false;previous=d.at;
    if(d.rejected===true)return d.spec===undefined&&typeof d.alt==="string"&&(d.alt===""||d.alt.trim().length>0)&&labelWidth(d.alt)<=80;
    if(d.rejected!==undefined||d.alt!==undefined||!d.spec)return false;
    const r=validateSpec(JSON.stringify(d.spec),ctx);return r.ok&&sameData(r.spec,d.spec);
  });
}
/** A legacy writer may omit this new field. Preserve only stable message identities. */
export function preserveDiagramFields<T extends { messages?: Record<string,any>[] }>(current:{messages?:Record<string,any>[]}|null|undefined,incoming:T):T {
  if(!Array.isArray(current?.messages)||!Array.isArray(incoming.messages))return incoming;
  return{...incoming,messages:incoming.messages.map(message=>{
    if(message.diagrams!==undefined)return message;
    const existing=current.messages!.find(m=>m.id&&m.id===message.id);
    if(!existing?.diagrams?.length)return message;
    if(existing.displayText!==message.displayText)throw new Error("diagram_context_conflict");
    return{...message,diagrams:structuredClone(existing.diagrams)};
  })};
}
/** A marker has at most ten ASCII characters, or sixty outer JSON characters. */
function matchDiagramMarker(source:string,at:number,marker:string,encoded:boolean):number {
  let cursor=at;
  for(const expected of marker){
    if(cursor===source.length)return -1;
    if(source[cursor]===expected){cursor++;continue;}
    if(!encoded||source[cursor]!=="\\")return 0;
    if(cursor+1===source.length)return -1;
    if(source[cursor+1]==="/"&&expected==="/"){cursor+=2;continue;}
    if(source[cursor+1]!=="u")return 0;
    const hex=expected.charCodeAt(0).toString(16).padStart(4,"0");
    for(let i=0;i<4;i++){
      if(cursor+2+i===source.length)return -1;
      if(source[cursor+2+i].toLowerCase()!==hex[i])return 0;
    }
    cursor+=6;
  }
  return cursor-at;
}
export type DiagramRepairRequest = { json: string; errors: string[]; before: string; after: string; signal: AbortSignal };
export type DiagramRepair = (request: DiagramRepairRequest) => Promise<string>;
export type DiagramRepairOptions = { repair?: DiagramRepair; repairTimeoutMs?: number; signal?: AbortSignal };
type DiagramEmission = { output: string; json: string; result: DiagramValidation | null; encoded: boolean; before: string; after: string };
type DiagramOutput = string | DiagramEmission;
const DIAGRAM_CONTEXT_LENGTH = 1000;

/** Shared scanner for synchronous projection and asynchronous provider repair. */
function createDiagramStreamScanner(ctx:DiagramContext={},audit?:DiagramAudit){
  const open="<diagram>",close="</diagram>";let buffer="",drawing=false,keep=false,count=0,json="",overflow=false,encodedDiagram=false;
  let boundary=createDiagramBoundaryScanner();
  let preceding="",before="";
  // The feedback parser accepts leading prose or fences around a JSON object.
  // Track envelope strings outside descriptors, rather than guessing from quotes.
  let inJSON=false,inString=false,escape=false,depth=0;
  const jsonCharacter=(character:string)=>{
    if(inString){
      // Raw controls are forbidden in JSON strings; escaped controls stay encoded.
      if(character.charCodeAt(0)<0x20){inJSON=false;inString=false;escape=false;depth=0;return;}
      if(escape)escape=false;else if(character==="\\")escape=true;else if(character==='"')inString=false;return;
    }
    // A prose interval such as [0,1) is not a JSON envelope.
    if(!/[\s\d.eE+\-,:{}\[\]"truefalsn]/.test(character)){inJSON=false;depth=0;return;}
    if(character==='"')inString=true;
    else if(character==="{"||character==="[")depth++;
    else if(character==="}"||character==="]"){depth--;if(depth===0)inJSON=false;}
  };
  const track=(text:string)=>{
    preceding=(preceding+text).slice(-DIAGRAM_CONTEXT_LENGTH);
    for(const character of text){
      if(inJSON){jsonCharacter(character);continue;}
      if(character==="{"||character==="["){inJSON=true;jsonCharacter(character);}
    }
  };
  const append=(text:string)=>{if(overflow)return;json+=text;if(json.length>MAX_DIAGRAM_JSON){overflow=true;json="";}};
  const emitSpec=(after:string):DiagramEmission=>{
    let decoded=json;
    if(encodedDiagram&&!overflow){try{decoded=JSON.parse(`"${json}"`);}catch{decoded="";}}
    const r=overflow?null:validateSpec(decoded,ctx);
    if(!r?.ok)audit?.("diagram_rejected",r?.errors||["invalid_json_length"]);else { audit?.("diagram_drawn",[r.spec!.type]); if(r.fixes.length)audit?.("diagram_corrected",r.fixes); }
    const encoded=diagramJson(r?.ok?r.spec:{alt:meaningfulDiagramAlt(r?.alt),rejected:true});
    return { output:encodedDiagram?JSON.stringify(encoded).slice(1,-1):encoded, json:decoded, result:r, encoded:encodedDiagram, before, after:after.slice(0,DIAGRAM_CONTEXT_LENGTH) };
  };
  const consume=(final:boolean)=>{const output:DiagramOutput[]=[];
    const emit=(text:string)=>{if(typeof output.at(-1)==="string")output[output.length-1]+=text;else output.push(text);track(text);};
    const emitDiagram=(after:string)=>{const value=emitSpec(after);output.push(value);track(value.output);emit(close);};
    let cursor=0;
    while(cursor<buffer.length){
      if(drawing){
        let length=0;
        const outerEnded=encodedDiagram&&buffer[cursor]==='"'&&boundary.canEndOuterString();
        if(boundary.canClose())length=matchDiagramMarker(buffer,cursor,close,encodedDiagram);
        if(length===-1&&!final)break;
        // An unfinished inner descriptor must not swallow the outer field's end.
        if(outerEnded||length>0){if(keep)emitDiagram(buffer.slice(cursor+(outerEnded?0:length)));cursor+=outerEnded?0:length;drawing=false;json="";overflow=false;encodedDiagram=false;continue;}
        append(buffer[cursor]);boundary.push(buffer[cursor]);cursor++;continue;
      }
      const encoded=inJSON&&inString&&!escape;
      const length=matchDiagramMarker(buffer,cursor,open,encoded);
      if(length===-1){if(final)cursor=buffer.length;break;}
      if(length>0){before=preceding;encodedDiagram=inJSON&&inString;boundary=createDiagramBoundaryScanner(encodedDiagram);cursor+=length;drawing=true;keep=count++<MAX_DIAGRAMS;if(keep)emit(open);else audit?.("diagram_dropped",["count"]);continue;}
      emit(buffer[cursor]);cursor++;
    }
    buffer=buffer.slice(cursor);
    if(final&&drawing){if(keep)emitDiagram("");drawing=false;}
    return output;
  };
  return{push(text:string){buffer+=text;return consume(false);},finish(){return consume(true);}};
}
/** Stream an opening marker immediately; release bounded, validated JSON at close. */
export function createDiagramStreamFilter(ctx:DiagramContext={},audit?:DiagramAudit){
  const scanner=createDiagramStreamScanner(ctx,audit);
  const render=(parts:DiagramOutput[])=>parts.map(part=>typeof part==="string"?part:part.output).join("");
  return {push(text:string){return render(scanner.push(text));},finish(){return render(scanner.finish());}};
}
export function sanitizeDiagramReply(text:string,ctx:DiagramContext={},audit?:DiagramAudit):string{const filter=createDiagramStreamFilter(ctx,audit);return filter.push(text)+filter.finish();}

function sameData(a:unknown,b:unknown):boolean {
  if(a===b)return true;
  if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>sameData(v,b[i]));
  if(!a||!b||typeof a!=="object"||typeof b!=="object")return false;
  const left=a as Record<string,unknown>,right=b as Record<string,unknown>;const keys=Object.keys(left).sort(),other=Object.keys(right).sort();
  return keys.length===other.length&&keys.every((k,i)=>k===other[i]&&sameData(left[k],right[k]));
}
export function diagramAudit(code:string,reasons:string[]):void { console.info("[study-diagram]",{code,reasons}); }
/** Only our exact payload-free rejected shape is a durable failure sentinel. */
function rejectedSentinel(json:string):boolean {
  try {const value=JSON.parse(json);return value?.rejected===true&&typeof value.alt==="string"&&Object.keys(value).every(key=>key==="alt"||key==="rejected");} catch {return false;}
}
function repairedDiagramJson(text:string):string {
  const body=text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  if(body.startsWith("<diagram>")){
    const fragments=extractDiagram(body);
    if(fragments.length===1&&fragments[0].kind==="diagram"&&fragments[0].closed)return fragments[0].json;
    return "";
  }
  return body;
}
async function repairDiagram(part:DiagramEmission,ctx:DiagramContext,audit:DiagramAudit|undefined,options:DiagramRepairOptions):Promise<string> {
  if(part.result?.ok||!options.repair||rejectedSentinel(part.json)||options.signal?.aborted)return part.output;
  const controller=new AbortController();
  const timeout=Number.isFinite(options.repairTimeoutMs)&&options.repairTimeoutMs!>=0?options.repairTimeoutMs!:8000;
  let timer:ReturnType<typeof setTimeout>|undefined;
  let abort:()=>void=()=>{};
  try {
    const cancelled=new Promise<never>((_,reject)=>{
      abort=()=>{controller.abort();reject(new Error("diagram_repair_aborted"));};
      timer=setTimeout(abort,timeout);
      options.signal?.addEventListener("abort",abort,{once:true});
    });
    const response=await Promise.race([cancelled,Promise.resolve().then(()=>options.repair!({json:part.json,errors:part.result?.errors||["invalid_json_length"],before:part.before,after:part.after,signal:controller.signal}))]);
    const result=validateSpec(repairedDiagramJson(response),ctx);
    if(!result.ok||!result.spec){audit?.("diagram_repair_rejected",result.errors);return part.output;}
    audit?.("diagram_repaired",[result.spec.type]);
    if(result.fixes.length)audit?.("diagram_corrected",result.fixes);
    const output=diagramJson(result.spec);
    return part.encoded?JSON.stringify(output).slice(1,-1):output;
  } catch {audit?.("diagram_repair_failed",[controller.signal.aborted?"aborted":"failed"]);return part.output;}
  finally {if(timer!==undefined)clearTimeout(timer);options.signal?.removeEventListener("abort",abort);}
}
async function renderDiagramOutputs(parts:DiagramOutput[],ctx:DiagramContext,audit:DiagramAudit|undefined,options:DiagramRepairOptions):Promise<string> {
  let output="";
  for(const part of parts)output+=typeof part==="string"?part:await repairDiagram(part,ctx,audit,options);
  return output;
}
export async function sanitizeDiagramReplyAsync(text:string,ctx:DiagramContext={},audit?:DiagramAudit,options:DiagramRepairOptions={}):Promise<string> {
  if(!options.repair)return sanitizeDiagramReply(text,ctx,audit);
  const scanner=createDiagramStreamScanner(ctx,audit);
  return await renderDiagramOutputs(scanner.push(text),ctx,audit,options)+await renderDiagramOutputs(scanner.finish(),ctx,audit,options);
}
export async function* diagramProviderStream<T extends { text?: string }>(source:AsyncIterable<T>,ctx:DiagramContext={},audit:DiagramAudit=diagramAudit,options:DiagramRepairOptions={}) {
  const scanner=createDiagramStreamScanner(ctx,audit);
  for await(const delta of source)yield delta.text?{...delta,text:await renderDiagramOutputs(scanner.push(delta.text),ctx,audit,options)}:delta;
  const tail=await renderDiagramOutputs(scanner.finish(),ctx,audit,options);if(tail)yield{text:tail};
}
