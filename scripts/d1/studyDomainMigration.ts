/** Frozen, keyset-paged study-domain copy. No connection is opened by this module. */
import { createHash } from "node:crypto";
import type { D1DatabaseLike } from "../../cloudflare/api/types.ts";

export const STUDY_TABLES = [
  ["study_records", ["id"]], ["study_backup_sync_state", ["user_id"]],
  ["notebook_study_settings", ["user_id", "notebook_id"]],
  ["study_conversations", ["user_id", "conversation_id"]],
  ["study_conversation_receipts", ["user_id", "conversation_id", "operation_id"]],
  ["notebook_study_conversation_placement", ["user_id", "conversation_id"]],
  ["study_conversation_search_metadata", ["user_id", "conversation_id"]],
  ["notebook_materials", ["id"]], ["notebook_material_assets", ["object_key"]],
  ["notebook_material_retention", ["user_id"]], ["notebook_material_account_sweeps", ["user_id"]],
  ["notebook_material_recognition_jobs", ["id"]], ["notebook_material_recognition_pages", ["id"]],
  ["study_mcp_learning_writes", ["user_id", "operation_id"]],
  ["study_mcp_review_grants", ["user_id", "operation_id"]],
] as const;
export type StudyTable = typeof STUDY_TABLES[number];
export interface PgQuery { query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }> }
export interface TableColumn { name: string; type: string; nullable: boolean }
export interface StudyEndpoint {
  readonly label: string;
  columns(table: StudyTable): Promise<TableColumn[]>;
  page(table: StudyTable, columns: TableColumn[], after: string[] | null, limit: number): Promise<Array<Record<string, unknown>>>;
  put(table: StudyTable, columns: TableColumn[], row: Record<string, unknown>): Promise<void>;
  /** Optional: the same upserts as put(), sent together (D1: one atomic batch). */
  putMany?(table: StudyTable, columns: TableColumn[], rows: Array<Record<string, unknown>>): Promise<void>;
  remove(table: StudyTable, key: string[]): Promise<void>;
}

const ident = (name: string) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error("unsafe_column_name");
  return `"${name}"`;
};
const tableName = (table: StudyTable) => ident(table[0]);
const keyOrder = (table: StudyTable) => table[1].map(ident).join(",");
function cursorWhere(table: StudyTable, after: string[] | null, pg: boolean): { sql: string; values: string[] } {
  if (!after) return { sql: "", values: [] };
  if (after.length !== table[1].length) throw new Error("invalid_cursor");
  const parts = table[1].map((key, i) => {
    const equals = table[1].slice(0, i).map((prior, j) => `${ident(prior)}${pg ? '::text COLLATE "C"' : ""}=${pg ? `$${j + 1}` : `?${j + 1}`}`).join(" AND ");
    return `(${equals ? `${equals} AND ` : ""}${ident(key)}${pg ? '::text COLLATE "C"' : ""}>${pg ? `$${i + 1}` : `?${i + 1}`})`;
  });
  return { sql: ` WHERE ${parts.join(" OR ")}`, values: after };
}
export function rowKey(table: StudyTable, row: Record<string, unknown>): string[] {
  return table[1].map(key => {
    const value = row[key];
    if (typeof value !== "string" || !value) throw new Error(`invalid_primary_key:${table[0]}`);
    return value;
  });
}
export const canonicalTime = (value: string): string => {
  const matched = value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)\.(\d{1,6})Z$/);
  if (!matched) throw new Error("timestamp_precision_or_format_invalid");
  return `${matched[1]}.${matched[2]!.padEnd(6,"0")}Z`;
};
function pgSelect(column: TableColumn): string {
  const col = ident(column.name);
  if (column.type.includes("timestamp")) return `CASE WHEN ${col} IS NULL THEN NULL ELSE to_char(${col} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS ${col}`;
  if (column.type === "ARRAY") return `array_to_json(${col})::text AS ${col}`;
  return `${col}::text AS ${col}`;
}
export function fromPg(value: unknown, column: TableColumn): unknown {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error(`pg_text_encoding_required:${column.name}`);
  if (column.type.includes("timestamp")) return canonicalTime(value);
  if (column.type === "boolean") return value === "true" ? 1 : value === "false" ? 0 : (() => { throw new Error("invalid_boolean"); })();
  if (["integer", "bigint", "smallint", "numeric"].includes(column.type)) {
    const number = Number(value);
    if (!Number.isSafeInteger(number) || String(number) !== value) throw new Error(`unsafe_integer:${column.name}`);
    return number;
  }
  return value;
}
function toPg(value: unknown, column: TableColumn): unknown {
  if (value === null) return null;
  if (column.type === "boolean") {
    if (value !== 0 && value !== 1) throw new Error(`invalid_boolean:${column.name}`);
    return value === 1;
  }
  if (["jsonb", "json", "ARRAY"].includes(column.type)) {
    if (typeof value !== "string") throw new Error(`invalid_json:${column.name}`);
    const parsed=JSON.parse(value);
    if (column.type==='ARRAY') {
      if (!Array.isArray(parsed)||!parsed.every(n=>Number.isSafeInteger(n))) throw new Error(`invalid_array:${column.name}`);
      return parsed;
    }
    return value;
  }
  if (column.type.includes("timestamp")) return canonicalTime(String(value));
  return value;
}
export function pgStudyEndpoint(db: PgQuery): StudyEndpoint {
  return { label: "supabase",
    async columns(table) {
      const { rows } = await db.query(`SELECT column_name AS name,data_type AS type,is_nullable='YES' AS nullable
        FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,[table[0]]);
      if (!rows.length) throw new Error(`missing_pg_table:${table[0]}`);
      return rows as unknown as TableColumn[];
    },
    async page(table, columns, after, limit) {
      const cursor = cursorWhere(table,after,true);
      const { rows } = await db.query(`SELECT ${columns.map(pgSelect).join(",")} FROM public.${tableName(table)}${cursor.sql}
        ORDER BY ${table[1].map(key=>`${ident(key)}::text COLLATE "C"`).join(",")} LIMIT $${cursor.values.length+1}`,[...cursor.values,limit]);
      return rows.map(row => Object.fromEntries(columns.map(column => [column.name,fromPg(row[column.name],column)])));
    },
    async put(table, columns, row) {
      const names = columns.filter(column => column.name in row);
      const values = names.map(column => toPg(row[column.name],column));
      const insert = names.map((column,i)=>`$${i+1}${column.type==='jsonb'?'::jsonb':column.type==='ARRAY'?'::integer[]':''}`).join(",");
      const updates = names.filter(column=>!table[1].includes(column.name as never)).map(column=>`${ident(column.name)}=excluded.${ident(column.name)}`);
      await db.query(`INSERT INTO public.${tableName(table)}(${names.map(c=>ident(c.name)).join(",")}) VALUES(${insert})
        ON CONFLICT(${keyOrder(table)}) DO ${updates.length?`UPDATE SET ${updates.join(",")}`:"NOTHING"}`,values);
    },
    async remove(table,key) {
      await db.query(`DELETE FROM public.${tableName(table)} WHERE ${table[1].map((column,i)=>`${ident(column)}::text=$${i+1}`).join(" AND ")}`,key);
    },
  };
}
export function d1StudyEndpoint(db: D1DatabaseLike): StudyEndpoint {
  const upsert=(table:StudyTable,columns:TableColumn[],row:Record<string,unknown>)=>{
    const derived=table[0]==='study_records'
      ? [{name:'payload_bytes',type:'INTEGER',nullable:false} as TableColumn] : [];
    if(derived.length) row={...row,payload_bytes:new TextEncoder().encode(String(row.payload)).length};
    const names = [...columns,...derived].filter(column=>column.name in row);
    const updates=names.filter(column=>!table[1].includes(column.name as never)).map(column=>`${ident(column.name)}=excluded.${ident(column.name)}`);
    return db.prepare(`INSERT INTO ${tableName(table)}(${names.map(c=>ident(c.name)).join(",")})
      VALUES(${names.map((_,i)=>`?${i+1}`).join(",")}) ON CONFLICT(${keyOrder(table)}) DO ${updates.length?`UPDATE SET ${updates.join(",")}`:"NOTHING"}`)
      .bind(...names.map(c=>row[c.name]));
    };
  return { label: "d1",
    async columns(table) {
      const { results } = await db.prepare(`PRAGMA table_info(${tableName(table)})`).all<{name:string;type:string;notnull:number}>();
      if (!results.length) throw new Error(`missing_d1_table:${table[0]}`);
      return results.map(row=>({name:row.name,type:row.type,nullable:!row.notnull}));
    },
    async page(table, columns, after, limit) {
      const cursor = cursorWhere(table,after,false);
      const { results } = await db.prepare(`SELECT ${columns.map(c=>ident(c.name)).join(",")} FROM ${tableName(table)}${cursor.sql}
        ORDER BY ${keyOrder(table)} LIMIT ?${cursor.values.length+1}`).bind(...cursor.values,limit).all<Record<string,unknown>>();
      return results;
    },
    async put(table, columns, row) { await upsert(table,columns,row).run(); },
    async putMany(table, columns, rows) { if(rows.length) await db.batch(rows.map(row=>upsert(table,columns,row))); },
    async remove(table,key) {
      await db.prepare(`DELETE FROM ${tableName(table)} WHERE ${table[1].map((column,i)=>`${ident(column)}=?${i+1}`).join(" AND ")}`).bind(...key).run();
    },
  };
}

function normalizeRow(row: Record<string,unknown>, columns: TableColumn[]): string {
  const jsonLexemes=(value:string)=>{
    let quoted=false,escaped=false,out="";
    for(const char of value){
      if(quoted){out+=char;if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')quoted=false;}
      else if(char==='"'){quoted=true;out+=char;}
      else if(!/\s/.test(char))out+=char;
    }
    if(quoted)throw new Error("invalid_json_string");
    return out;
  };
  return JSON.stringify(columns.map(column=>{
    const value=row[column.name];
    if (value===undefined) throw new Error(`missing_column:${column.name}`);
    if (value===null) return [column.name,null];
    if (column.type==='jsonb' || column.type==='json' || column.type==='ARRAY') {
      if (typeof value!=='string') throw new Error(`json_text_required:${column.name}`);
      JSON.parse(value);
      // Keep numeric lexemes intact: JSON.parse would round large JSONB numbers.
      return [column.name,jsonLexemes(value)];
    }
    return [column.name,value];
  }));
}
export async function* studyRows(endpoint:StudyEndpoint,table:StudyTable,columns:TableColumn[],limit=100):AsyncGenerator<Record<string,unknown>> {
  let after:string[]|null=null;
  while(true) {
    const rows=await endpoint.page(table,columns,after,limit);
    if(rows.length>limit) throw new Error("page_limit_violated");
    for(const row of rows) yield row;
    if(rows.length<limit) return;
    const next=rowKey(table,rows.at(-1)!);
    if(after && compareKey(next,after)<=0) throw new Error("cursor_not_advancing");
    after=next;
  }
}
export function compareKey(a:string[],b:string[]):number { for(let i=0;i<a.length;i++){const n=Buffer.compare(Buffer.from(a[i]!),Buffer.from(b[i]!));if(n)return n;}return 0; }
export function compatibleColumns(table:StudyTable,source:TableColumn[],target:TableColumn[],direction:"forward"|"reverse"):TableColumn[] {
  const targetSet=new Set(target.map(c=>c.name));
  const extra=source.filter(c=>!targetSet.has(c.name));
  const targetExtra=target.filter(c=>!source.some(s=>s.name===c.name));
  const d1Extras=table[0]==='study_records' ? ['payload_bytes','revision']
    : table[0]==='notebook_materials' ? ['revision'] : [];
  if(direction==='forward' && extra.length) throw new Error(`unmapped_source_columns:${extra.map(c=>c.name)}`);
  if(direction==='reverse' && extra.some(c=>!d1Extras.includes(c.name)))
    throw new Error(`unmapped_source_columns:${extra.map(c=>c.name)}`);
  if(targetExtra.some(c=>!d1Extras.includes(c.name)))
    throw new Error(`unmapped_target_columns:${targetExtra.map(c=>c.name)}`);
  const actualExtras=(direction==='forward'?targetExtra:extra).map(c=>c.name).sort();
  if(JSON.stringify(actualExtras)!==JSON.stringify([...d1Extras].sort()))
    throw new Error(`d1_projection_mismatch:${table[0]}`);
  return direction==='forward' ? source.filter(c=>targetSet.has(c.name))
    : target.filter(c=>source.some(s=>s.name===c.name));
}
export const STUDY_PUT_BATCH=50,STUDY_PUT_BATCH_BYTES=1_000_000;
export async function copyStudyDomain(source:StudyEndpoint,target:StudyEndpoint,direction:"forward"|"reverse",
  report:(table:string,count:number)=>void=()=>{},tables:readonly StudyTable[]=STUDY_TABLES):Promise<void> {
  for(const table of tables) {
    const sourceColumns=await source.columns(table),targetColumns=await target.columns(table);
    const columns=compatibleColumns(table,sourceColumns,targetColumns,direction);
    let count=0;
    if(target.putMany) {
      // One page per batch: same rows, same order, same upsert SQL as put(); just fewer round trips.
      let pending:Array<Record<string,unknown>>=[],bytes=0;
      for await(const row of studyRows(source,table,columns)) {
        pending.push(row);bytes+=JSON.stringify(row).length;
        if(pending.length>=STUDY_PUT_BATCH||bytes>=STUDY_PUT_BATCH_BYTES){
          await target.putMany(table,columns,pending);count+=pending.length;pending=[];bytes=0;
        }
      }
      if(pending.length){await target.putMany(table,columns,pending);count+=pending.length;}
    } else for await(const row of studyRows(source,table,columns)) { await target.put(table,columns,row); count++; }
    report(table[0],count);
  }
}
export async function verifyStudyDomain(source:StudyEndpoint,target:StudyEndpoint,
  tables:readonly StudyTable[]=STUDY_TABLES):Promise<Array<{table:string;source:number;target:number;different:number}>> {
  const output=[];
  for(const table of tables) {
    const left=await source.columns(table),right=await target.columns(table);
    const columns=compatibleColumns(table,left,right,"forward");
    const a=studyRows(source,table,columns)[Symbol.asyncIterator](),b=studyRows(target,table,columns)[Symbol.asyncIterator]();
    let x=await a.next(),y=await b.next(),sourceCount=0,targetCount=0,different=0;
    while(!x.done||!y.done) {
      if(x.done){targetCount++;different++;y=await b.next();continue;}
      if(y.done){sourceCount++;different++;x=await a.next();continue;}
      const cmp=compareKey(rowKey(table,x.value),rowKey(table,y.value));
      if(cmp<0){sourceCount++;different++;x=await a.next();}
      else if(cmp>0){targetCount++;different++;y=await b.next();}
      else {
        sourceCount++;targetCount++;
        const hash=(row:Record<string,unknown>)=>createHash("sha256").update(normalizeRow(row,columns)).digest("hex");
        if(hash(x.value)!==hash(y.value))different++;
        x=await a.next();y=await b.next();
      }
    }
    output.push({table:table[0],source:sourceCount,target:targetCount,different});
  }
  return output;
}

/** Reverse only: remove S rows absent from authoritative D1, child first. */
export async function pruneStudyDomain(source:StudyEndpoint,target:StudyEndpoint):Promise<void> {
  for(const table of [...STUDY_TABLES].reverse()) {
    const sourceColumns=await source.columns(table),targetColumns=await target.columns(table);
    const columns=compatibleColumns(table,sourceColumns,targetColumns,"reverse");
    const a=studyRows(source,table,columns)[Symbol.asyncIterator](),b=studyRows(target,table,columns)[Symbol.asyncIterator]();
    let x=await a.next(),y=await b.next();
    while(!y.done) {
      const cmp=x.done?1:compareKey(rowKey(table,x.value),rowKey(table,y.value));
      if(cmp<0)x=await a.next();
      else if(cmp>0){await target.remove(table,rowKey(table,y.value));y=await b.next();}
      else{x=await a.next();y=await b.next();}
    }
  }
}
