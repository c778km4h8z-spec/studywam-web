import { createTemporaryPostgres } from "./temporaryPostgres.ts";
import { readFile } from "node:fs/promises";
import type { CloudflareEnv } from "../../cloudflare/api/types.ts";
export const alice="00000000-0000-4000-8000-000000000001", bob="00000000-0000-4000-8000-000000000002";
export async function mcpHarness() {
  const db=await createTemporaryPostgres();
  try {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); insert into auth.users values('${alice}'),('${bob}'); create table account_restrictions(user_id uuid primary key,banned boolean,reason text); create table admin_users(user_id uuid primary key); insert into admin_users values('${alice}'),('${bob}'); create table app_settings(setting_key text primary key, setting_value jsonb); insert into app_settings values('product_mode', '{"mode":"subscriptions"}');`);
  // Existing entitlement resolver is exercised separately by P4 tests; this harness overrides access.
  for (const file of ["supabase_conversations.sql","supabase_mcp.sql","supabase_mcp.sql"]) await db.exec(await readFile(new URL(`../../${file}`,import.meta.url),"utf8"));
  const fault={put:false,head:false,commit:false};
  const objects=new Map<string,any>();
  const r2:any={
    put:async(key:string,bytes:Uint8Array,meta:any)=>{if(fault.put)throw new Error("R2 unavailable");objects.set(key,{bytes:new Uint8Array(bytes),...meta});return {key};},
    get:async(key:string)=>{const o=objects.get(key);return o?{...o,size:o.bytes.length,body:new Blob([o.bytes]).stream()}:null;},
    head:async(key:string)=>{const o=objects.get(key);return o&&!fault.head?{...o,size:o.bytes.length}:null;},
  };
  const client:any={
    auth:{getUser:async(token:string)=>token===`session-${alice}`?{data:{user:{id:alice,email:"alice@example.test"}},error:null}:{data:{user:null},error:{code:"token_expired"}}},
    from:(table:string)=>{
      if(!/^[a-z_]+$/.test(table))throw new Error("bad table");
      let mode="select", inserted:any, filters:[string,unknown][]=[];
      let range:[number,number]|undefined;
      const execute=async(single=false)=>{
        try {
          const vals=filters.map(x=>x[1]);
          const where=filters.length?` where ${filters.map(([k],i)=>`${k}=$${i+1}`).join(" and ")}`:"";
          let result;
          if(mode==="insert"){
            const keys=Object.keys(inserted);result=await db.query(`insert into ${table}(${keys.join(",")}) values(${keys.map((_,i)=>`$${i+1}`).join(",")}) returning *`,Object.values(inserted));
          } else if(mode==="delete")result=await db.query(`delete from ${table}${where} returning *`,vals);
          else result=await db.query(`select * from ${table}${where}${range?` order by updated_at desc,conversation_id limit ${range[1]-range[0]+1} offset ${range[0]}`:""}`,vals);
          return {data:single?result.rows[0]||null:result.rows,error:null};
        }catch(error){return {data:null,error};}
      };
      const b:any={select:()=>b,eq:(k:string,v:unknown)=>{if(!/^[a-z_]+$/.test(k))throw Error();filters.push([k,v]);return b;},insert:(v:any)=>{mode="insert";inserted=v;return b;},delete:()=>{mode="delete";return b;},order:()=>b,range:(a:number,z:number)=>{range=[a,z];return b;},maybeSingle:()=>execute(true),then:(a:any,z:any)=>execute().then(a,z)};
      return b;
    },
    rpc:async(name:string,p:any)=>{
      const params:Record<string,string[]>={revoke_study_mcp:["user_id"],commit_study_conversation:["user_id","conversation_id","expected_revision","operation_id","content_hash","object_key","image_mode"],exchange_study_mcp_code:["code_hash","client_id","redirect_uri","issuer","audience","challenge","token_hash"],exchange_study_mcp_code_v2:["code_hash","client_id","redirect_uri","issuer","audience","challenge","token_hash","refresh_token_hash"],refresh_study_mcp_token:["refresh_token_hash","client_id","issuer","audience","scope","token_hash"],limit_study_mcp:["user_id","bucket","limit"]};
      if(!params[name])throw new Error(`Unexpected RPC: ${name}`);
      if(name==="commit_study_conversation"&&fault.commit)return {data:null,error:new Error("DB down")};
      const values=params[name].map(k=>p[`p_${k}`]);
      try {const result=await db.query<any>(`select ${name}(${values.map((_,i)=>`$${i+1}`).join(",")}) as value`,values);return {data:result.rows[0].value,error:null};}catch(error){return {data:null,error};}
    },
  };
  const env={ASSETS:{fetch:async()=>new Response("<html>app</html>",{headers:{"Content-Type":"text/html"}})},STUDY_MCP_ENABLED:"1",STUDY_MCP_ORIGIN:"https://study.test",STUDY_MCP_CLIENT_ID:"https://chatgpt.com/oauth/client.json",STUDY_MCP_REDIRECT_URIS:'["https://chatgpt.com/connector_platform_oauth_redirect"]',R2_CONVERSATIONS:r2} as CloudflareEnv;
  return {db,client,env,objects,fault};
  } catch (cause) {
    try { await db.close(); } catch (cleanup) { throw new AggregateError([cause, cleanup], "MCP fixture setup and cleanup failed"); }
    throw cause;
  }
}
