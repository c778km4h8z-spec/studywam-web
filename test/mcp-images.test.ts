import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createLearningServer } from "../cloudflare/api/mcp/server.ts";
import { LearningService, startSchema } from "../cloudflare/api/mcp/learning.ts";
import { attachmentUrl, downloadImage, validateImage, MAX_IMAGE_BATCH_BYTES, type ImageStore } from "../cloudflare/api/mcp/images.ts";
import { contentHash, stableJson, validateConversation, type ConversationDocument } from "../shared/conversationCloud.ts";
const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=", "base64"));
const file = { file_id:"file-question",download_url:"https://files.oaiusercontent.com/question?signature=secret" };
const turn = { operationId:"image_operation_001",title:"Question",subject:"math" as const,userText:"See attachment",assistantText:"First identify the axes",images:[file] };

test("MCP image download: host-only HTTPS, no redirects, MIME signature and streamed size limits",async()=>{
 for(const url of ["http://files.oaiusercontent.com/a","https://127.0.0.1/a","https://files.oaiusercontent.com.evil.test/a","https://user:pass@files.oaiusercontent.com/a","https://files.oaiusercontent.com:444/a","https://example.com/a"]) assert.throws(()=>attachmentUrl(url));
 assert.equal(validateImage(png,"image/png"),"image/png");
 assert.throws(()=>validateImage(png,"image/jpeg"));assert.throws(()=>validateImage(new TextEncoder().encode("<svg></svg>"),"image/png"));
 const fetcher=(response:()=>Response):typeof fetch=>async(_url,options)=>{assert.equal(options?.redirect,"manual");assert.ok(options?.signal);return response();};
 await assert.rejects(()=>downloadImage(file,100,fetcher(()=>new Response(null,{status:302,headers:{Location:"https://127.0.0.1"}}))));
 await assert.rejects(()=>downloadImage(file,10,fetcher(()=>new Response(png,{headers:{"Content-Type":"image/png"}}))), (e:any)=>e.statusCode===413);
 await assert.rejects(()=>downloadImage(file,100,fetcher(()=>new Response(png,{headers:{"Content-Type":"image/png","Content-Length":"9999"}}))));
 await assert.rejects(()=>downloadImage({...file,mime_type:"image/webp"},100,fetcher(()=>new Response(png,{headers:{"Content-Type":"image/png"}}))));
 assert.equal((await downloadImage(file,100,fetcher(()=>new Response(png,{headers:{"Content-Type":"image/png"}})))).hash,await contentHash(png));
 assert.equal(startSchema.safeParse({...turn,images:Array(5).fill(file)}).success,false);
 assert.equal(startSchema.safeParse({...turn,userText:""}).success,true);
 assert.equal(startSchema.safeParse({...turn,userText:"",images:undefined}).success,false);
});

test("MCP images: receipts, URL-refresh replay, append, SDK image blocks, pagination, failures and scopes",async()=>{
 let document:ConversationDocument|undefined, revision=0, downloads=0, allowed=true, loseAck=false, failPut=false;
 const objects=new Map<string,Uint8Array>();
 const store:ImageStore={assertWritable:async()=>{if(!allowed)throw Error("denied");},put:async(hash,bytes)=>{if(failPut)throw Error("unavailable");objects.set(hash,bytes);},get:async(asset)=>{const bytes=objects.get(asset.hash);if(!bytes)throw Error("missing");return bytes;}};
 const service=new LearningService(async body=>{
  if(body.action==="get")return {ok:true,document,row:document?{revision}:undefined};
  assert.equal(body.expectedRevision,revision);validateConversation(body.document);
  document=body.document as ConversationDocument;revision++;
  if(loseAck){loseAck=false;throw Error("lost ACK");}
  return {ok:true,revision,contentHash:await contentHash(stableJson(document))};
 },"https://study.test",store);
 const originalFetch=globalThis.fetch;
 globalThis.fetch=async()=>{downloads++;return new Response(png,{headers:{"Content-Type":"image/png"}});};
 const server=createLearningServer(service,["study:read","study:write"],async()=>{});
 const client=new Client({name:"image-test",version:"1"});const [a,b]=InMemoryTransport.createLinkedPair();
 try {
  allowed=false;await assert.rejects(()=>service.start(turn));assert.equal(downloads,0);allowed=true;
  failPut=true;await assert.rejects(()=>service.start(turn));assert.equal(revision,0);failPut=false;
  loseAck=true;await assert.rejects(()=>service.start(turn));assert.equal(revision,1);
  const before=downloads;
  const receipt=await service.start({...turn,images:[{...file,download_url:"https://files.oaiusercontent.com/new-url"}]});
  assert.equal(receipt.replayed,true);assert.equal(downloads,before);assert.equal(receipt.attachmentIds[0],await contentHash(png));
  assert.equal(document?.imageMode,"full");assert.doesNotMatch(stableJson(document),/signature|download_url|file-question/);
  await assert.rejects(()=>service.start({...turn,images:[{...file,file_id:"different"}]}),(e:any)=>e.reason==="operation_reused");
  await service.append({operationId:"image_operation_002",conversationId:receipt.conversationId,expectedRevision:1,userText:"More images",assistantText:"Compare them",images:Array(4).fill(file)});
  assert.equal(objects.size,1);assert.equal(document?.assets.length,5);
  await server.connect(a);await client.connect(b);
  const tools=await client.listTools();const descriptor=tools.tools.find(t=>t.name==="start_learning_session")!;
  assert.deepEqual(descriptor._meta?.["openai/fileParams"],["images"]);
  const schema=descriptor.inputSchema.properties?.images as any;
  assert.deepEqual(schema.items.required,["download_url","file_id"]);
  assert.ok(schema.items.properties.mime_type);assert.ok(schema.items.properties.file_name);
  const result:any=await client.callTool({name:"read_learning_session",arguments:{conversationId:receipt.conversationId}});
  assert.equal(result.content.length,5);assert.equal(result.content[1].data,Buffer.from(png).toString("base64"));
  assert.equal(result.structuredContent.imagePage.nextOffset,4);assert.equal(result.structuredContent.imageContents,undefined);
  assert.equal((await service.read(receipt.conversationId,true,4)).imageContents.length,1);
  assert.equal((await service.read(receipt.conversationId,false)).imageContents.length,0);
  // Byte budget also paginates, independently of the count limit.
  document!.assets[0].size=MAX_IMAGE_BATCH_BYTES;
  assert.equal((await service.read(receipt.conversationId)).imagePage.nextOffset,1);
  document!.assets[0].size=png.length;
  objects.clear();await assert.rejects(()=>service.read(receipt.conversationId));
  assert.ok((await service.read(receipt.conversationId,false)).document);
  const readOnly=createLearningServer(service,["study:read"],async()=>{}), reader=new Client({name:"scope",version:"1"});const [c,d]=InMemoryTransport.createLinkedPair();
  await readOnly.connect(c);await reader.connect(d);
  try {const denied=await reader.callTool({name:"start_learning_session",arguments:turn});assert.equal(denied.isError,true);assert.equal(downloads,before+4);}
  finally{await reader.close();await readOnly.close();}
 } finally {globalThis.fetch=originalFetch;await client.close();await server.close();}
});
