import { p4ImageStore, type ImageContent } from "./images.ts";
import { selectMemoryStore } from '../memory/storeSelection.ts';
import { LearningStateService, learningStateTools } from "./learningState.ts";
import { LearningWriteService, learningWriteTools } from "./learningWrites.ts";
import { learningWritesAllowed, type LearningWriteGate } from "./learningWriteGate.ts";
import { mcpLearningWriteCopy } from "../../../shared/copy/mcpLearningWrites.ts";
import { mcpLearningStateCopy, mcpLearningStateText } from "../../../shared/copy/mcpLearningState.ts";
import { mcpParameterCopy, mcpToolText } from "../../../shared/copy/mcpTools.ts";
import { copyFor, isLocale, LOCALE_HEADER, translateServerText, type Locale } from "../../../shared/i18n.ts";
import { registerTeachingSkills } from "./skills.ts";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { CloudflareEnv } from "../types.ts";
import { createWorkerSupabaseClient } from "../supabase.ts";
import { boundedBytes } from "../handlers/conversations.ts";
import { authenticateMcp, config, oauthError, oauthJson, rateLimit } from "./oauth.ts";
import { LearningService, p4Call, startSchema, appendSchema } from "./learning.ts";
import { reject } from "../feature-http.ts";
import { mcpWidgetText } from '../../../shared/copy/mcpWidgets.ts';
import { mcpWidgetsEnabled } from '../../../shared/runtimeFlags.ts';
import { LearningWidgetService } from './widgets.ts';
import { registerWidgetTools, type WidgetAccess } from './widgetTools.ts';
import { selectMcpLearningStore } from '../studyDomain/mcp.ts';

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
/** Browser origins of supported hosts; server-to-server calls send no Origin header. */
export const MCP_BROWSER_ORIGINS=["https://chatgpt.com","https://claude.ai","https://claude.com"];
export function createLearningServer(service: LearningService, scopes: string[], beforeCall: () => Promise<void>, learningState?: LearningStateService, locale: Locale = "en", learningWrites?: LearningWriteService, learningWriteGate?: LearningWriteGate, widgets?: WidgetAccess) {
  const copy=copyFor(mcpToolText,locale);
  const server=new McpServer({name:"studywam",version:"0.3.0"},{instructions:copyFor(mcpLearningStateText,locale).instructions});
  registerTeachingSkills(server,beforeCall);
  const descriptors: Array<{name:string;title:string;description:string;inputSchema:{type:"object";[key:string]:unknown};annotations:Record<string,boolean>;securitySchemes:{type:string;scopes:string[]}[];_meta:Record<string,unknown>}> = [];
  const availability = new Map<string, () => boolean>();
  const assertAvailable = (available?: () => boolean) => {
    if (available && !available()) reject(403,"learning_writes_disabled",translateServerText(mcpLearningWriteCopy.disabled,locale));
  };
  const register = (name:keyof typeof copy.titles,description:string,schema:z.ZodObject<any>,write:boolean,run:(args:any)=>Promise<Record<string,unknown>>,available?: () => boolean) => {
    const title=copy.titles[name];
    const securitySchemes=[{type:"oauth2",scopes:[write?"study:write":"study:read"]}];
    const meta = {securitySchemes,...(['start_learning_session','append_learning_turn'].includes(name) ? {"openai/fileParams":["images"]} : {})};
    descriptors.push({name,title,description,inputSchema:{...z.toJSONSchema(schema,{io:"input"}),type:"object"},annotations:{readOnlyHint:!write,destructiveHint:false,openWorldHint:false,idempotentHint:true},securitySchemes,_meta:meta});
    if (available) availability.set(name,available);
    server.registerTool(name,{title,description,inputSchema:schema,annotations:{readOnlyHint:!write,destructiveHint:false,openWorldHint:false,idempotentHint:true},_meta:meta},async args=>{
      if (!scopes.includes(write?"study:write":"study:read")) return {isError:true,content:[{type:"text" as const,text:"insufficient_scope"}],_meta:{"mcp/www_authenticate":`Bearer error="insufficient_scope", error_description="Reconnect with the required StudyWAM scope", scope="${write?"study:write":"study:read"}"`}};
      try { assertAvailable(available); await beforeCall(); assertAvailable(available); const {imageContents, ...result}=await run(args);return {structuredContent:result,content:[{type:"text" as const,text:JSON.stringify(result)},...((imageContents || []) as ImageContent[])]}; }
      catch(error) { const e=error as {reason?:string;statusCode?:number};return {isError:true,content:[{type:"text" as const,text:JSON.stringify({status:"not_confirmed",reason:e.reason || "storage_unavailable",retry:e.reason==="learning_writes_disabled"?translateServerText(mcpLearningWriteCopy.disabled,locale):write?copy.retryWrite:translateServerText(mcpLearningStateCopy.retryRead,locale)})}]}; }
    });
  };
  register("start_learning_session",copy.start,startSchema,true,args=>service.start(args));
  register("append_learning_turn",copy.append,appendSchema,true,args=>service.append(args));
  register("list_learning_sessions",copy.sessions,z.object({offset:z.number().int().nonnegative().default(0).describe(mcpParameterCopy.sessionOffset)}).strict(),false,args=>service.list(args.offset));
  register("read_learning_session",copy.read,z.object({includeImages:z.boolean().default(true).describe(mcpParameterCopy.includeImages),imageOffset:z.number().int().nonnegative().default(0).describe(mcpParameterCopy.imageOffset),conversationId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/).describe(mcpParameterCopy.conversationId)}).strict(),false,args=>service.read(args.conversationId,args.includeImages,args.imageOffset));
  if (learningState) for (const tool of learningStateTools) {
    register(tool.name,translateServerText(tool.description,locale),tool.schema,false,args=>learningState.call(tool.name,args));
  }
  if (learningWrites) for (const tool of learningWriteTools) {
    const available=()=>scopes.includes("study:write") && learningWriteGate?.isAllowed() === true;
    register(tool.name,translateServerText(tool.description,locale),tool.schema,true,async args=>{
      await learningWriteGate!.beforeWrite();
      assertAvailable(available);
      return learningWrites.call(tool.name,args);
    },available);
  }
  if (widgets) registerWidgetTools(server, widgets, scopes, locale, beforeCall, descriptors, availability);
  // SDK 1.30 registration only forwards _meta. Advertise the official OpenAI
  // top-level auth descriptor as well, without modifying the SDK or weakening validation.
  server.server.setRequestHandler(ListToolsRequestSchema, async()=>({tools:descriptors.filter(d=>availability.get(d.name)?.() !== false)}));
  return server;
}
export async function handleMcp(request:Request,env:CloudflareEnv,getClient=createWorkerSupabaseClient):Promise<Response> {
  try {
    const c=config(env),url=new URL(request.url);
    if (url.origin!==c.origin) reject(400,"invalid_resource",accountServerCopy.resourceMismatch);
    const origin=request.headers.get("origin");
    if (origin && origin!==c.origin && !MCP_BROWSER_ORIGINS.includes(origin)) reject(403,"invalid_origin",accountServerCopy.originUnsupported);
    if (request.method!=="POST") return oauthJson({error:"method_not_allowed"},405,{Allow:"POST"});
    const client=getClient(env), identity=await authenticateMcp(request,env,client);
    const body=await boundedBytes(request,1024*1024);
    const parsed=JSON.parse(new TextDecoder().decode(body));
    // No batch requests, persistent transport sessions, or fire-and-forget writes.
    if (Array.isArray(parsed)) reject(400,"invalid_request",accountServerCopy.batchUnsupported);
    const requestedLocale=request.headers.get(LOCALE_HEADER);
    const locale:Locale=isLocale(requestedLocale)?requestedLocale:"en";
    const recheckWriteAccess = async (requiredScopes: string[]) => {
        const current=await authenticateMcp(request,env,client);
        if (current.user.id!==identity.user.id || current.clientId!==identity.clientId || !learningWritesAllowed(env,current.user.id)) reject(403,"learning_writes_disabled",translateServerText(mcpLearningWriteCopy.disabled,locale));
        if (!requiredScopes.every(scope => current.scopes.includes(scope))) reject(403,"insufficient_scope",accountServerCopy.scopeInvalid);
    };
    const learningWriteGate:LearningWriteGate={
      isAllowed:()=>learningWritesAllowed(env,identity.user.id),
      beforeWrite:()=>recheckWriteAccess(['study:write']),
    };
    const archive = new LearningService(p4Call(client,identity.user,env),c.origin,p4ImageStore(client,identity.user,env));
    // STUDY_RECORDS_STORE picks Supabase or D1 for every study record the tools read, write and grade.
    const records = selectMcpLearningStore(env, client);
    const widgets: WidgetAccess = {
      service: new LearningWidgetService(client, identity.user.id, identity.clientId, archive, locale, () => new Date(), records),
      isEnabled: () => mcpWidgetsEnabled(env),
      loadHtml: async () => {
        if (!mcpWidgetsEnabled(env)) reject(403, 'mcp_widgets_disabled', copyFor(mcpWidgetText, locale).disabled);
        const asset = await env.ASSETS.fetch(new Request(new URL('/mcp-review-widget.txt', c.origin)));
        if (!asset.ok || !/^text\/plain(?:\s*;|$)/i.test(asset.headers.get('Content-Type') || ''))
          throw new Error('mcp_widget_asset_unavailable');
        return asset.text();
      },
      canGrade: () => mcpWidgetsEnabled(env) && identity.scopes.includes('study:read') && identity.scopes.includes('study:write') && learningWriteGate.isAllowed(),
      beforeWrite: () => recheckWriteAccess(['study:read', 'study:write']),
    };
    const server=createLearningServer(archive,identity.scopes,()=>rateLimit(client,identity.user.id,"tools"),new LearningStateService(client,identity.user.id,()=>new Date(),selectMemoryStore(env,client),records),locale,new LearningWriteService(client,identity.user.id,records),learningWriteGate,widgets);
    const transport=new WebStandardStreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    await server.connect(transport);
    try {
      const response=await transport.handleRequest(request,{parsedBody:parsed});
      // Drain before closing request-local transport; no detached persistence.
      return new Response(await response.arrayBuffer(),{status:response.status,headers:response.headers});
    } finally { await server.close(); }
  } catch(error) { return oauthError(error,env); }
}
