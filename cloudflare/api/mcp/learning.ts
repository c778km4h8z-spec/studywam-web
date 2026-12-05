import { z } from "zod";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { CloudflareEnv } from "../types.ts";
import { createConversationHandler } from "../handlers/conversations.ts";
import { reject } from "../feature-http.ts";
import { canonicalSession, contentHash, stableJson, type ConversationAsset, type ConversationDocument } from "../../../shared/conversationCloud.ts";
import { SUBMISSION_NOTICE, SUBMISSION_DETAILS, type ChatgptSubmission } from "../../../shared/chatgptSubmission.ts";

import { fileSchema, MAX_TURN_IMAGES, MAX_IMAGE_BATCH_BYTES, downloadImage, imageContent, type ImageStore, type ImageContent } from "./images.ts";

import { accountServerCopy } from "../../../shared/copy/serverAccount.ts";
import { mcpParameterCopy as params } from "../../../shared/copy/mcpTools.ts";
export const operationSchema = z.string().regex(/^[A-Za-z0-9_-]{16,80}$/).describe(params.operationId);
export const turnFields = {
  operationId: operationSchema,
  images: z.array(fileSchema).min(1).max(MAX_TURN_IMAGES).optional().describe("Current user question attachments supplied by the host. JPEG, PNG or WebP; at most 4 files and 12 MiB total. Preserve file_id and order on retries; never invent URLs."),
  userText: z.string().max(250000).describe(params.userText),
  assistantText: z.string().min(1).max(250000).describe(params.assistantText),
};
const hasQuestion = (input: {userText:string;images?:unknown[]}) => input.userText.length > 0 || Boolean(input.images?.length);
export const startSchema = z.object({ ...turnFields, title: z.string().min(1).max(160).describe(params.title), subject: z.enum(["math","physics","chemistry","biology","english","chinese"]).describe(params.subject) }).strict().refine(hasQuestion,{message:"user_text_or_images_required",path:["userText"]});
export const appendSchema = z.object({ ...turnFields, conversationId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/).describe(params.conversationId), expectedRevision: z.number().int().nonnegative().describe(params.expectedRevision) }).strict().refine(hasQuestion,{message:"user_text_or_images_required",path:["userText"]});
export type StartInput = z.infer<typeof startSchema>;
export type AppendInput = z.infer<typeof appendSchema>;
type CloudResult = { ok?: boolean; row?: { revision: number }; document?: ConversationDocument; revision?: number; reason?: string; error?: string; [key: string]: unknown };
export type ConversationCall = (body: Record<string,unknown>) => Promise<CloudResult>;
export function p4Call(client: SupabaseClient, user: User, env: CloudflareEnv): ConversationCall {
  const handler=createConversationHandler({getClient:()=>client,requireUser:async()=>user});
  return async body => {
    const result=await handler(new Request("https://internal.invalid/api/conversations",{method:"POST",body:JSON.stringify(body)}),env);
    const data=await result.json() as CloudResult;
    if (!result.ok || data.ok !== true) reject(result.status,data.reason || "save_unconfirmed",data.error || accountServerCopy.saveUnconfirmed);
    return data;
  };
}
export class LearningService {
  constructor(privateCall: ConversationCall, origin: string, images?: ImageStore) { this.call=privateCall; this.origin=origin; this.images=images; }
  private images?: ImageStore;
  private call: ConversationCall;
  private origin: string;
  async list(offset=0) { return this.call({action:"list",offset}); }
  async read(id: string, includeImages = true, imageOffset = 0) {
    const result=await this.call({action:"get",conversationId:id});
    if (!result.document) reject(404,"conversation_not_found",accountServerCopy.sessionNotFound);
    const imageContents: ImageContent[] = [], returnedAssets: ConversationAsset[] = [];
    let nextImageOffset: number | null = null, size = 0;
    if (includeImages) {
      for (let i = imageOffset; i < result.document.assets.length; i++) {
        const asset = result.document.assets[i];
        if (returnedAssets.length >= MAX_TURN_IMAGES || size + asset.size > MAX_IMAGE_BATCH_BYTES) { nextImageOffset = i; break; }
        if (!this.images) reject(503,"image_storage_unavailable","image_storage_unavailable");
        imageContents.push(imageContent(await this.images.get(asset), asset.type));
        returnedAssets.push(asset); size += asset.size;
      }
    }
    return {...result,conversationId:id,openUrl:this.openUrl(id),storageMeaning:SUBMISSION_DETAILS,imageContents,
      imagePage:{included:includeImages,offset:imageOffset,assets:returnedAssets,nextOffset:nextImageOffset}};
  }
  private openUrl(id: string) { return `${this.origin}/?studywam-record=${encodeURIComponent(id)}`; }
  async start(raw: StartInput) {
    const input=startSchema.parse(raw);
    const id=`chatgpt-${await contentHash(input.operationId)}`;
    return this.save(id,0,input);
  }
  async append(raw: AppendInput) {
    const input=appendSchema.parse(raw);
    return this.save(input.conversationId,input.expectedRevision,input);
  }
  private async save(id: string, expectedRevision: number, input: StartInput | AppendInput) {
    // Signed URLs expire; host file identity and order define the retry, not transport credentials.
    // Preserve the exact historical hash for text-only requests.
    const inputHash=await contentHash(stableJson(input.images ? {...input,images:input.images.map(file=>({file_id:file.file_id}))} : input));
    const existing=await this.call({action:"get",conversationId:id});
    const old=existing.document;
    const currentRevision=existing.row?.revision || 0;
    const messageIds=[`msg-chatgpt-${input.operationId}-user`,`msg-chatgpt-${input.operationId}-assistant`];
    const matches=old?.session.messages.filter(m=>m.submission?.operationId===input.operationId) || [];
    if (matches.length) {
      if (matches.length !== 2 || matches.some((m,i)=>m.id !== messageIds[i] || m.submission.inputHash !== inputHash || m.displayText !== (i===0?input.userText:input.assistantText))) reject(409,"operation_reused",accountServerCopy.operationIdReused);
      return this.receipt(id,input.operationId,messageIds,matches[0].submission.savedRevision,currentRevision,true,old?.assets.filter(a=>a.messageId===messageIds[0]) || []);
    }
    if (currentRevision !== expectedRevision) reject(409,"conversation_conflict",accountServerCopy.cloudConflict);
    if (!old && "conversationId" in input) reject(404,"conversation_not_found",accountServerCopy.createSessionFirst);
    const assets: ConversationAsset[] = [];
    if (input.images) {
      if (!this.images) reject(503,"image_storage_unavailable","image_storage_unavailable");
      await this.images.assertWritable();
      let remaining = MAX_IMAGE_BATCH_BYTES;
      for (const [slot,file] of input.images.entries()) {
        const image = await downloadImage(file, remaining);
        await this.images.put(image.hash,image.bytes,image.type);
        remaining -= image.bytes.length;
        assets.push({messageId:messageIds[0],slot,hash:image.hash,type:image.type,size:image.bytes.length});
      }
    }
    const submission: ChatgptSubmission={source:"chatgpt",operationId:input.operationId,inputHash,savedRevision:expectedRevision+1,provenance:"model_submitted",displayVerification:"not_verified"};
    const messages=[{id:messageIds[0],role:"user",displayText:input.userText,submission,...(assets.length ? {hadImage:true,imageCount:assets.length} : {})},{id:messageIds[1],role:"assistant",displayText:input.assistantText,submission}];
    const now=new Date().toISOString();
    const session=old ? {...old.session,messages:[...old.session.messages,...messages],updatedAt:now} : {id,historyType:"solve",subject:(input as StartInput).subject,title:(input as StartInput).title,problem:input.userText,createdAt:now,updatedAt:now,messages};
    // Keep historical references. Text-only appends retain downgrade compatibility.
    const document: ConversationDocument={schemaVersion:1,imageMode:assets.length ? "full" : "text",session:canonicalSession(session),assets:[...(old?.assets || []),...assets]};
    const hash=await contentHash(stableJson(document));
    const result=await this.call({action:"put",conversationId:id,expectedRevision,operationId:await contentHash(`${id}:${expectedRevision}:${hash}`),document});
    if (result.revision !== expectedRevision+1 || result.contentHash !== hash) reject(503,"save_unconfirmed",accountServerCopy.receiptMismatch);
    return this.receipt(id,input.operationId,messageIds,result.revision,result.revision,false,assets);
  }
  private receipt(id:string,operationId:string,messageIds:string[],revision:number,currentRevision:number,replayed:boolean,assets:ConversationAsset[]=[]) {
    return {conversationId:id,operationId,messageIds,attachmentIds:assets.map(a=>a.hash),attachments:assets,revision,currentRevision,replayed,status:"submitted_content_saved",message:SUBMISSION_NOTICE,storageMeaning:SUBMISSION_DETAILS,source:"chatgpt",userTextProvenance:"model_submitted",assistantTextProvenance:"model_submitted",displayVerification:"not_verified",openUrl:this.openUrl(id)};
  }
}
