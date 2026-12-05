import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Deliberately static: this task has no permission to execute any SQL, including local SQL.
const sql = readFileSync(new URL("../supabase_notebook_material_recognition.sql", import.meta.url), "utf8");
const executable = sql.replace(/--[^\n]*/g, "");
const definitions = [...executable.matchAll(/create or replace function public\.([a-z_]+)\(([\s\S]*?)\)\s*returns\s+([\s\S]*?)\bas\s+\$\$([\s\S]*?)\$\$;/g)];
const functions = new Map(definitions.map((definition) => [definition[1]!, { signature: definition[2]!, attributes: definition[3]!, body: definition[4]! }]));
function body(name: string): string {
  const fn = functions.get(name);
  assert.ok(fn, `Missing function ${name}`);
  return fn.body;
}
function ordered(source: string, expressions: RegExp[]): void {
  let position = 0;
  for (const expression of expressions) {
    const match = source.slice(position).match(expression);
    assert.ok(match && match.index !== undefined, `Missing ordered expression ${expression}`);
    position += match.index + match[0].length;
  }
}

const ownerFunctions = [
  "record_notebook_material_recognition_usage_if_owner",
  "settle_notebook_material_recognition_usage_if_owner",
  "release_notebook_material_recognition_usage_if_owner",
];

test("Recognition migration is one additive transaction and never redefines or writes the existing ledger", () => {
  assert.match(executable, /^\s*begin;/);
  assert.match(executable, /commit;\s*$/);
  assert.equal((executable.match(/\$\$/g) ?? []).length, definitions.length * 2);
  assert.equal(definitions.length, 19);
  assert.doesNotMatch(executable, /\b(?:drop|truncate)\b/i);
  assert.doesNotMatch(executable, /(?:insert\s+into|update|delete\s+from|alter\s+table)\s+public\.(?:token_usage_ledger|usage_entitlements|study_records)\b/i);
  assert.ok([...functions.keys()].every((name) => name.includes("notebook_material_recognition")));
});

test("All recognition functions use invoker, empty search path, and exact browser revoke and service grants", () => {
  const revoked = executable.match(/revoke all on function([\s\S]+?)from public,anon,authenticated;/)?.[1];
  const granted = executable.match(/grant execute on function([\s\S]+?)to service_role;/)?.[1];
  assert.ok(revoked && granted);
  assert.equal(revoked.replace(/\s+/g, ""), granted.replace(/\s+/g, ""));
  for (const [name, fn] of functions) {
    assert.match(fn.attributes, /security invoker set search_path=''/, name);
    assert.doesNotMatch(fn.attributes, /security definer/, name);
    const argumentTypes = fn.signature.split(",").map((argument) => argument.trim().split(/\s+/)[1]!).join(",");
    assert.ok(revoked.replace(/\s+/g, "").includes(`public.${name}(${argumentTypes})`), name);
  }
});

for (const table of ["notebook_material_recognition_jobs", "notebook_material_recognition_pages"]) {
  test(`${table} is service-only with RLS and account/material cascade cleanup`, () => {
    const schema = executable.match(new RegExp(`create table if not exists public\\.${table} \\(([\\s\\S]+?)\\n\\);`))?.[1];
    assert.ok(schema);
    assert.match(schema, /references auth\.users\(id\) on delete cascade/);
    assert.match(schema, /references public\.notebook_materials\(id\) on delete cascade/);
    assert.match(executable, new RegExp(`alter table public\\.${table} enable row level security;`));
    assert.match(executable, /revoke all on public\.notebook_material_recognition_jobs,public\.notebook_material_recognition_pages from public,anon,authenticated;/);
    assert.match(executable, /grant select,insert,update,delete on public\.notebook_material_recognition_jobs,public\.notebook_material_recognition_pages to service_role;/);
    assert.doesNotMatch(executable, /create policy/);
  });
}

test("Page shape constrains identity, image allocation, output, durable generation and reservation key", () => {
  assert.match(executable, /page_number integer not null check\(page_number between 1 and 300\)/);
  assert.match(executable, /source_byte_size bigint check\(source_byte_size between 1 and 921600\)/);
  assert.match(executable, /recognized_text text check\(length\(recognized_text\)<=30000\)/);
  assert.match(executable, /max_tokens integer not null check\(max_tokens between 1 and 16000\)/);
  assert.match(executable, /unique\(job_id,page_number\)/);
  assert.match(executable, /check\(reservation_key is null or reservation_key='scan:'\|\|id::text\|\|':'\|\|call_generation::text\)/);
  assert.match(executable, /provider_completed_at timestamptz/);
  assert.match(executable, /check\(\(source_key is null\)=\(source_sha256 is null\)\)/);
  assert.match(executable, /check\(\(source_key is null\)=\(source_byte_size is null\)\)/);
});

test("Only confirmed selected pages acquire the duplicate-call index; other pages remain independently available", () => {
  assert.match(executable, /on public\.notebook_material_recognition_pages\(user_id,material_id,page_number\)\s*where approved_at is not null and status not in \('failed','canceled'\)/);
  for (const name of ["create_notebook_material_recognition_estimate", "approve_notebook_material_recognition"]) {
    const source = body(name);
    assert.match(source, /n\.page_number=any\((?:selected|j\.selected_pages)\)/);
    assert.match(source, /'provider_completed','succeeded','unknown'/);
    assert.match(source, /n\.status='failed' and n\.billing_status not in \('settled','released','not_required','over_budget'\)/);
  }
  assert.match(body("notebook_material_recognition_valid_pages"), /count\(\*\)=count\(distinct n\) and count\(\*\)=count\(n\)/);
});

test("Estimate is a current-owner Max/book and CAS check with immutable idempotency, not a reservation", () => {
  const source = body("create_notebook_material_recognition_estimate");
  assert.match(source, /public\.notebook_material_can_write\(p_user_id\)/);
  assert.match(source, /n\.id=p_material_id and n\.user_id=p_user_id and n\.deleted_at is null for update/);
  assert.match(source, /public\.notebook_material_assert_book\(p_user_id,m\.notebook_id\)/);
  assert.match(source, /right\(coalesce\(m\.pages_key,''\),64\)<>p_expected_pages_sha256/);
  assert.match(source, /j\.approval_hash<>p_approval_hash/);
  assert.match(source, /j\.pricing<>p_pricing or j\.billing_policy<>policy or j\.max_tokens<>p_max_tokens/);
  assert.doesNotMatch(source, /reserve_provider_token_usage|mark_deepseek_provider_started/);
});

test("Consent requires exact true and exact approval hash; only first approval checks expiry/CAS and locks the user", () => {
  const source = body("approve_notebook_material_recognition");
  ordered(source, [
    /pg_advisory_xact_lock/,
    /n\.id=p_job_id and n\.user_id=p_user_id for update/,
    /p_consent is distinct from true or p_approval_hash is distinct from j\.approval_hash/,
    /if j\.user_approved_at is not null then/,
    /if j\.expires_at<=now\(\)/,
    /public\.notebook_material_can_write/,
    /right\(coalesce\(m\.pages_key,''\),64\)<>j\.expected_pages_sha256/,
    /user_approved_at=now\(\)/,
    /approved_at=j\.user_approved_at/,
  ]);
  assert.doesNotMatch(source, /reserve_provider_token_usage/);
});

test("Source attachment checks the original ready owner/material/hash/size scan asset and cannot reset a running page", () => {
  const source = body("attach_notebook_material_recognition_source");
  assert.match(source, /j\.user_approved_at is null/);
  assert.match(source, /public\.notebook_material_can_write\(p_user_id\)/);
  assert.match(source, /a\.user_id=p_user_id and a\.material_id=m\.id and a\.part='scan-'\|\|p_page_number::text/);
  assert.match(source, /a\.sha256=p_sha256 and a\.byte_size=p_byte_size and a\.status='ready'/);
  ordered(source, [/if page\.source_key is not null then/, /return jsonb_build_object\('ok',true,'page',to_jsonb\(page\)\)/, /if page\.status<>'pending_upload'/, /status='queued'/]);
});

test("Dispatch keeps its 30 second send lease and excludes a live fifteen minute receipt lease", () => {
  const source = body("lease_notebook_material_recognition_dispatch");
  assert.match(source, /for update/);
  assert.match(source, /page\.status not in \('queued','provider_completed'\)/);
  assert.match(source, /page\.approved_at is null/);
  assert.match(source, /now\(\)-interval '30 seconds'/);
  assert.match(source, /page\.status='provider_completed' and coalesce\(page\.last_heartbeat_at,page\.updated_at\)>least\(p_before,now\(\)-interval '15 minutes'\)/);
  assert.match(source, /last_dispatched_at=now\(\),dispatch_attempt_count=dispatch_attempt_count\+1/);
  assert.doesNotMatch(source, /reserve_provider_token_usage|provider_started_at=|attempt_count=attempt_count\+/);
});

test("Expired started claims become unknown without changing their execution epoch or invoking the provider", () => {
  const source = body("claim_notebook_material_recognition_page");
  ordered(source, [/for update/, /now\(\)-interval '15 minutes'/, /if page\.provider_started_at is not null then/, /then 'unknown' else 'provider_completed'/, /return null;/, /attempt_count=attempt_count\+1/]);
  assert.match(source, /elsif page\.status<>'queued' then return null/);
  assert.doesNotMatch(source, /reserve_provider_token_usage|mark_deepseek_provider_started|release_deepseek_token_usage/);
});

test("Saved receipt processing lasts longer than a bounded R2 write and changes only the processing epoch", () => {
  const source = body("claim_notebook_material_recognition_page");
  const receipt = source.slice(source.indexOf("elsif page.status='provider_completed'"));
  ordered(receipt, [/coalesce\(page\.last_heartbeat_at,page\.updated_at\)>now\(\)-interval '15 minutes'/, /return null/, /attempt_count=attempt_count\+1,last_heartbeat_at=now\(\)/]);
  assert.doesNotMatch(receipt, /interval '30 seconds'|provider_started_at=null|call_generation=|reservation_key=null/);
});

test("Reservation atomically caches the native ledger row and exact approved pricing/cost under the page lease", () => {
  const source = body("reserve_notebook_material_recognition_usage");
  ordered(source, [/pg_advisory_xact_lock/, /n\.attempt_count=p_execution_attempt and n\.status='running' for update/, /public\.notebook_material_can_write/, /p_pricing is distinct from j\.pricing/, /credits<>j\.per_page_credits/, /if page\.token_reservation is not null then/, /public\.reserve_provider_token_usage/, /token_reservation=cache/]);
  assert.match(source, /'scan:'\|\|page\.id::text\|\|':'\|\|page\.call_generation::text/);
  for (const key of ["reservationKey", "reservedCredits", "usedTopup", "pricing", "estimate", "maxTokens", "usageRow", "status"]) assert.ok(source.includes(`'${key}'`), key);
});

test("One-time authorization holds the page lock across native mark and persists start before returning true", () => {
  const source = body("authorize_notebook_material_recognition_provider");
  ordered(source, [/pg_advisory_xact_lock/, /n\.attempt_count=p_execution_attempt and n\.status='running' for update/, /page\.provider_started_at is not null/, /public\.notebook_material_can_write/, /public\.mark_deepseek_provider_started/, /marked\.status in \('released','settled','over_budget'\)/, /provider_started_at=now\(\)/, /return true;/]);
  assert.equal((source.match(/return true;/g) ?? []).length, 1);
  assert.match(source, /page\.reservation_key is distinct from 'scan:'\|\|page\.id::text\|\|':'\|\|page\.call_generation::text/);
});

test("Late receipts from the same execution epoch recover unknown and preserve the first nullable usage receipt", () => {
  const source = body("persist_notebook_material_recognition_result");
  ordered(source, [/n\.attempt_count=p_execution_attempt/, /n\.status in \('running','unknown','provider_completed'\) for update/, /page\.provider_started_at is null/, /if page\.provider_completed_at is not null then return to_jsonb\(page\)/, /status='provider_completed'/, /provider_completed_at=now\(\)/]);
  assert.match(source, /p_text is null and coalesce\(length\(p_failure_kind\),0\)=0/);
  assert.match(source, /provider_usage=p_provider_usage/);
  assert.match(source, /recognized_text=case when p_failure_kind is not null then null else p_text end/);
  assert.doesNotMatch(source, /notebook_material_can_write|release_deepseek_token_usage|reserve_provider_token_usage/);
});

for (const name of ownerFunctions) {
  test(`${name} fences native billing by user, attempt, reservation key, and generation`, () => {
    const source = body(name);
    assert.match(source, /n\.id=p_job_id and n\.user_id=p_target_user_id and n\.attempt_count=p_execution_attempt/);
    assert.match(source, /n\.reservation_key=p_reservation_key and n\.reservation_key='scan:'\|\|n\.id::text\|\|':'\|\|n\.call_generation::text/);
    assert.match(source, /for update/);
    assert.match(source, /if not found[\s\S]*?then return null/);
    assert.match(source, /return to_jsonb\(billed\)/);
    assert.doesNotMatch(source, /notebook_material_can_write|notebook_material_assert_book/);
    const prefix = name.split("_")[0]!;
    const native = prefix === "record" ? "record_deepseek_provider_usage" : `${prefix}_deepseek_token_usage`;
    ordered(source, [/for update/, /then return null/, new RegExp(`public\\.${native}\\(`)]);
  });
}

test("Settled and over-budget receipts retain actual billing state; no ok-only success inference", () => {
  const source = body("settle_notebook_material_recognition_usage_if_owner");
  assert.match(source, /if billed\.status in \('settled','over_budget'\) then/);
  assert.match(source, /billing_status=billed\.status,charged_credits=coalesce\(billed\.charged_credits,0\)/);
  assert.match(source, /actual_charge_exceeds_reservation/);
  assert.match(source, /page\.provider_completed_at is null/);
  assert.doesNotMatch(source, /if billed\.ok/);
});

test("Release is allowed only before provider start; unknown and receipt cases never refund", () => {
  const source = body("release_notebook_material_recognition_usage_if_owner");
  assert.match(source, /n\.status in \('pending_upload','queued','running','failed'\)/);
  ordered(source, [/page\.provider_started_at is not null or page\.provider_completed_at is not null or page\.billing_skipped then return null/, /public\.release_deepseek_token_usage/, /if billed\.ok and billed\.status='released'/, /billing_status='released'/]);
});

test("Successful completion requires settled usage, saved text and published pages CAS, never unknown", () => {
  const source = body("finalize_notebook_material_recognition_page");
  assert.match(source, /page\.billing_status not in \('settled','not_required'\)/);
  ordered(source, [/p_published_pages_sha256 !~ '\^\[a-f0-9\]\{64\}\$'/, /right\(coalesce\(m\.pages_key,''\),64\)<>p_published_pages_sha256/, /status='succeeded'/]);
  assert.match(source, /page\.recognized_text is null and page\.failure_kind is not null and page\.billing_status in \('settled','released','not_required'\)/);
  assert.doesNotMatch(source, /'unknown'/);
});

test("Recoverable defer retains its receipt and never refunds an ambiguous provider request", () => {
  const source = body("defer_notebook_material_recognition_page");
  assert.match(source, /when provider_completed_at is not null then 'provider_completed' when provider_started_at is not null then 'unknown'/);
  assert.match(source, /when billing_status in \('settled','released','over_budget','not_required'\) then 'failed'/);
  assert.match(source, /when token_reservation is null and p_failure_kind in/);
  assert.doesNotMatch(source, /release_deepseek_token_usage|token_reservation=null|provider_started_at=null/);
  const recoverable = source.slice(source.indexOf("status=case when provider_completed_at"));
  assert.doesNotMatch(recoverable, /provider_usage=null|recognized_text=null/);
  assert.match(recoverable, /last_heartbeat_at=case when provider_completed_at is not null then now\(\)-interval '15 minutes 1 second' else now\(\) end/);
});

test("Recovery uses bounded skip-locked batches and only dispatches queued work or receipts, never unknown", () => {
  const source = body("notebook_material_recognition_recovery_due");
  assert.match(source, /least\(p_before,now\(\)-interval '15 minutes'\)/);
  assert.match(source, /for update skip locked loop/);
  assert.match(source, /when provider_started_at is not null then 'unknown' else 'queued'/);
  assert.match(source, /return query select n\.\* from public\.notebook_material_recognition_pages n where n\.status in \('queued','provider_completed'\)/);
  assert.match(source, /n\.status='queued' or coalesce\(n\.last_heartbeat_at,n\.updated_at\)<=least\(p_before,now\(\)-interval '15 minutes'\)/);
  assert.match(source, /greatest\(1,least\(100,coalesce\(p_limit,30\)\)\)/);
  assert.doesNotMatch(source, /reserve_provider_token_usage|release_deepseek_token_usage|attempt_count=attempt_count\+/);
});


test("Known native reserve refusal completes without charge and requires a new confirmed estimate", () => {
  const source = body("reserve_notebook_material_recognition_usage");
  ordered(source, [/if reserved\.ok is distinct from true then/, /status='failed',billing_status='not_required'/, /failure_kind=left\(coalesce\(reserved\.reason/, /return jsonb_build_object\('ok',false/]);
  assert.doesNotMatch(source, /update public\.token_usage_ledger/);
});

for (const name of ["reserve_notebook_material_recognition_pages_asset", "finalize_notebook_material_recognition_pages_asset"]) {
  test(`${name} only publishes an approved saved paid receipt after checking account, live material/book and CAS`, () => {
    const source = body(name);
    ordered(source, [/pg_advisory_xact_lock/, /n\.attempt_count=p_execution_attempt and n\.status='provider_completed' for update/, /page\.approved_at is null/, /page\.provider_completed_at is null/, /page\.recognized_text is null/, /page\.billing_status not in \('settled','not_required'\)/, /r\.banned or r\.deleting/, /n\.user_id=target and n\.deleted_at is null for update/, /m\.status='deleting'/, /public\.notebook_material_assert_book/]);
    assert.match(source, /right\(coalesce\(m\.pages_key,''\),64\)<>coalesce\(p_expected_pages_sha256,''\)/);
    assert.match(source, /asset\.status='deleting'/);
    assert.match(source, /'\/materials\/'\|\|m\.id::text\|\|'\/pages\/'/);
    assert.doesNotMatch(source, /notebook_material_can_write|reserve_provider_token_usage|mark_deepseek_provider_started/);
  });
}

test("Receipt publication reserves at most nine MiB under the same two GiB allocation ledger", () => {
  const source = body("reserve_notebook_material_recognition_pages_asset");
  assert.match(source, /p_byte_size not between 1 and 9437184/);
  assert.match(source, /sum\(a\.byte_size\),0\).*?from public\.notebook_material_assets a where a\.user_id=target/);
  assert.match(source, /used_bytes\+p_byte_size>2147483648/);
  assert.match(source, /a\.part='pages' and a\.status='pending'/);
  assert.match(source, /'status','pending'/);
});

test("Receipt publication finalizes only its ready-size pages asset and returns F5-compatible material and obsolete key", () => {
  const source = body("finalize_notebook_material_recognition_pages_asset");
  assert.match(source, /a\.object_key=p_object_key and a\.user_id=target and a\.material_id=m\.id and a\.part='pages' for update/);
  assert.match(source, /asset\.byte_size not between 1 and 9437184/);
  ordered(source, [/old_key:=m\.pages_key/, /pages_key=p_object_key/, /status='ready'/, /'material',to_jsonb\(m\),'obsoleteKey'/]);
});

test("Both successful reserve paths and finalization keep the paid publisher lease alive", () => {
  const reserve = body("reserve_notebook_material_recognition_pages_asset");
  const refresh = /update public\.notebook_material_recognition_pages set last_heartbeat_at=now\(\),updated_at=now\(\) where id=page\.id;/g;
  assert.equal([...reserve.matchAll(refresh)].length, 2, "Existing and newly reserved assets both renew the current receipt lease");
  ordered(reserve, [/if found then/, /last_heartbeat_at=now\(\)/, /return jsonb_build_object\('ok',true,'status',asset\.status\)/, /insert into public\.notebook_material_assets/, /last_heartbeat_at=now\(\)/, /return jsonb_build_object\('ok',true,'status','pending'\)/]);
  ordered(body("finalize_notebook_material_recognition_pages_asset"), [/pages_key=p_object_key/, /status='ready'/, /last_heartbeat_at=now\(\)/, /return jsonb_build_object\('ok',true,'material'/]);
});

test("Orphan pages cleanup is tied to a current paid receipt, live account and owned material/book", () => {
  const source = body("claim_notebook_material_recognition_orphan_pages_asset");
  ordered(source, [/pg_advisory_xact_lock/, /n\.id=p_page_id and n\.user_id=target and n\.attempt_count=p_execution_attempt and n\.status='provider_completed' for update/, /page\.approved_at is null/, /page\.provider_completed_at is null/, /page\.recognized_text is null/, /page\.failure_kind is not null/, /page\.billing_status not in \('settled','not_required'\)/, /r\.banned or r\.deleting/, /n\.id=page\.material_id and n\.user_id=target and n\.deleted_at is null for update/, /m\.status='deleting' or m\.original_key is null/, /public\.notebook_material_assert_book/]);
  assert.doesNotMatch(source, /notebook_material_can_write|reserve_provider_token_usage|mark_deepseek_provider_started|release_deepseek_token_usage/);
});

test("Orphan cleanup claims only one stale pending pages asset and preserves counted bytes and the first deletion timestamp", () => {
  const source = body("claim_notebook_material_recognition_orphan_pages_asset");
  ordered(source, [/a\.user_id=target and a\.material_id=m\.id and a\.part='pages' and a\.status='pending'/, /a\.updated_at<=now\(\)-interval '15 minutes'/, /a\.object_key is distinct from m\.pages_key/, /a\.object_key is distinct from m\.original_key/, /a\.object_key=target::text\|\|'\/materials\/'\|\|m\.id::text\|\|'\/pages\/'\|\|a\.sha256/, /order by a\.updated_at,a\.object_key limit 1 for update/, /if not found then return jsonb_build_object\('ok',true,'objectKey',null\)/, /set status='deleting',updated_at=now\(\) where object_key=asset\.object_key/, /last_heartbeat_at=now\(\)/, /return jsonb_build_object\('ok',true,'objectKey',asset\.object_key\)/]);
  assert.doesNotMatch(source, /\bdelete\b|\btruncate\b|byte_size=|created_at=|sha256=|pages_key=|status in \('pending','deleting'\)/i);
});

test("Only a completed settled terminal result drops its temporary receipt; unknown and unpaid recovery retain it", () => {
  const complete = body("finalize_notebook_material_recognition_page");
  assert.match(complete, /status='succeeded',recognized_text=null,provider_usage=null/);
  assert.match(complete, /status='failed',recognized_text=null,provider_usage=null/);
  const deferred = body("defer_notebook_material_recognition_page");
  assert.match(deferred, /page\.provider_completed_at is not null and \(page\.billing_status='settled' or page\.billing_status='not_required' and page\.billing_skipped\) and p_failure_kind='recognition_page_changed'/);
  assert.match(deferred, /when provider_started_at is not null then 'unknown'/);
});


test("Server policy calls the unmodified admission RPC but independently enforces F11 before admin/all-free billing exceptions", () => {
  const policy = body("notebook_material_recognition_billing_policy");
  ordered(policy, [/public\.study_access_decision\(p_user_id,array\['max','lifetime'\]::text\[\]\)/, /decision\.admission='account_missing'/,
    /decision\.admission='account_banned' or not public\.notebook_material_can_write\(p_user_id\)/,
    /public\.admin_users a where a\.user_id=p_user_id/, /administrator or \(decision\.admission='billing_skipped' and decision\.product_mode='all_free'\)/]);
  assert.doesNotMatch(policy, /p_product_mode|p_billing_skipped|p_admin|current_setting|request\.jwt/);
});

test("Quote schema accepts zero, stores a DB-computed policy snapshot and never accepts a zero ceiling for current paid execution", () => {
  assert.match(executable, /estimated_credits between 0 and 2147483647/);
  assert.match(executable, /per_page_credits between 0 and 7158278/);
  assert.match(executable, /billing_policy jsonb not null check\(jsonb_typeof\(billing_policy\)='object'\)/);
  const quote = body("create_notebook_material_recognition_estimate");
  ordered(quote, [/policy:=public\.notebook_material_recognition_billing_policy\(p_user_id\)/,
    /if \(policy->>'billingSkipped'\)::boolean then quoted_per_page:=0; quoted_credits:=0/,
    /if p_per_page_credits=0 then return jsonb_build_object\('ok',false,'reason','billing_policy_changed'\)/,
    /insert into public\.notebook_material_recognition_jobs/, /p_pricing,policy,p_max_tokens/]);
  assert.equal(functions.get("create_notebook_material_recognition_estimate")!.signature.includes("p_billing_policy"), false);
});

test("Reservation rechecks current server policy, refunds only unstarted old reservations and creates an isolated zero synthetic cache", () => {
  const reserve = body("reserve_notebook_material_recognition_usage");
  ordered(reserve, [/page\.provider_started_at is not null/, /policy:=public\.notebook_material_recognition_billing_policy\(page\.user_id\)/,
    /j\.per_page_credits=0 or page\.billing_skipped/, /'reason','billing_policy_changed'/,
    /if \(policy->>'billingSkipped'\)::boolean then/, /public\.release_deepseek_token_usage/, /released\.status<>'released'/,
    /'reservedCredits',0,'usedTopup',false/, /'usageRow',null,'status','billing_skipped','billingSkipped',true,'billingPolicy',policy/,
    /billing_status='not_required',reserved_credits=0,charged_credits=0/, /return jsonb_build_object\('ok',true,'page'/]);
  const skipped = reserve.slice(reserve.indexOf("if (policy->>'billingSkipped')::boolean then"), reserve.indexOf("if page.token_reservation is not null then"));
  assert.doesNotMatch(skipped, /reserve_provider_token_usage|mark_deepseek_provider_started/);
});

test("Both skipped and paid authorization keep exactly one provider start marker and never debit a zero quote after a policy flip", () => {
  const authorize = body("authorize_notebook_material_recognition_provider");
  ordered(authorize, [/for update/, /page\.provider_started_at is not null/, /public\.notebook_material_recognition_billing_policy/,
    /j\.per_page_credits=0 or page\.billing_skipped/, /failure_kind='billing_policy_changed'/,
    /if \(policy->>'billingSkipped'\)::boolean then/, /public\.release_deepseek_token_usage/, /'status','billing_skipped','billingSkipped',true/,
    /public\.mark_deepseek_provider_started/, /provider_started_at=now\(\),billing_skipped=\(policy->>'billingSkipped'\)::boolean/, /return true;/]);
  assert.equal((authorize.match(/return true;/g) || []).length, 1);
  assert.match(authorize, /billing_status=case when \(policy->>'billingSkipped'\)::boolean then 'not_required' else 'provider_started' end/);
});

test("Original ledger wrappers cannot record, settle or release skipped pages, even with a real deterministic reservation key", () => {
  for (const name of ownerFunctions) {
    const source = body(name);
    ordered(source, [/for update/, /page\.billing_skipped[\s\S]*?then return null/, /from public\.(?:record_deepseek_provider_usage|settle_deepseek_token_usage|release_deepseek_token_usage)/]);
  }
  assert.match(executable, /check\(not billing_skipped or \(reserved_credits=0 and charged_credits=0 and billing_status='not_required'\)\)/);
});

test("Free saved receipts publish only when server-marked skipped, retaining the same owner/CAS/quota/lease boundaries", () => {
  for (const name of ["reserve_notebook_material_recognition_pages_asset", "finalize_notebook_material_recognition_pages_asset", "claim_notebook_material_recognition_orphan_pages_asset", "finalize_notebook_material_recognition_page"]) {
    const source = body(name);
    assert.match(source, /page\.billing_status not in \('settled','not_required'\)/);
    assert.match(source, /page\.billing_status='not_required' and not page\.billing_skipped/);
    assert.match(source, /page\.provider_completed_at is null/);
    assert.doesNotMatch(source, /notebook_material_recognition_billing_policy/);
  }
});

test("Skipped cost is not a retry permit: unknown provider outcomes take priority over not_required in defer", () => {
  const source = body("defer_notebook_material_recognition_page");
  ordered(source.slice(source.indexOf("status=case when provider_completed_at")), [/when provider_started_at is not null then 'unknown'/,
    /when billing_status in \('settled','released','over_budget','not_required'\) then 'failed'/]);
  assert.doesNotMatch(body("persist_notebook_material_recognition_result"), /notebook_material_recognition_billing_policy|release_deepseek_token_usage/);
});

type FakePlan = "free" | "plus" | "pro" | "max" | "lifetime";
type FakePolicyState = { plan: FakePlan; productMode: "subscriptions" | "all_free"; administrator?: boolean; active?: boolean };
function fakeServerPolicy(state: FakePolicyState): "paid" | "skipped" | "locked" {
  if (state.active === false || !state.administrator && !["max", "lifetime"].includes(state.plan)) return "locked";
  return state.administrator || state.productMode === "all_free" ? "skipped" : "paid";
}

/** Abstract contract fixture, not PostgreSQL execution. Tracks irreversible provider permission separately from billing. */
class FakeBillingExecution {
  started = false;
  unknown = false;
  receipt = false;
  cache: "paid" | "skipped" | null = null;
  reserveCount = 0;
  releaseCount = 0;
  nativeMarkCount = 0;
  providerCallCount = 0;
  approvalCount = 0;
  chargedCredits = 0;
  constructor(ceiling: number) { this.ceiling = ceiling; }
  readonly ceiling: number;
  approve(state: FakePolicyState): boolean {
    const policy = fakeServerPolicy(state);
    if (policy === "locked" || policy === "paid" && this.ceiling === 0) return false;
    this.approvalCount++; return true;
  }
  reserve(state: FakePolicyState): "ok" | "requote" | "locked" {
    const policy = fakeServerPolicy(state);
    if (policy === "locked") return "locked";
    if (policy === "paid" && (this.ceiling === 0 || this.cache === "skipped")) return "requote";
    if (policy === "skipped") {
      if (this.cache === "paid") this.releaseCount++;
      this.cache = "skipped"; return "ok";
    }
    if (!this.cache) this.reserveCount++;
    this.cache = "paid"; return "ok";
  }
  authorize(state: FakePolicyState): boolean {
    if (this.started || this.unknown || !this.cache || this.reserve(state) !== "ok") return false;
    this.started = true;
    if (this.cache === "paid") this.nativeMarkCount++;
    this.providerCallCount++;
    return true;
  }
  timeout(): void { if (this.started && !this.receipt) this.unknown = true; }
  saveReceipt(): void { assert.ok(this.started); this.receipt = true; this.unknown = false; }
  settle(): void { assert.ok(this.receipt); this.chargedCredits = this.cache === "skipped" ? 0 : this.ceiling; }
}

for (const productMode of ["subscriptions", "all_free"] as const) {
  for (const plan of ["free", "plus", "pro", "max", "lifetime"] as const) test(`Abstract server policy: ${plan} in ${productMode} keeps F11 rights and original cost semantics`, () => {
    const expected = ["max", "lifetime"].includes(plan) ? productMode === "all_free" ? "skipped" : "paid" : "locked";
    assert.equal(fakeServerPolicy({ plan, productMode }), expected);
  });
}

for (const productMode of ["subscriptions", "all_free"] as const) test(`Abstract admin/developer skips cost in ${productMode} but still obtains permission once`, () => {
  const execution = new FakeBillingExecution(0);
  const administrator = { plan: "free", productMode, administrator: true } as const;
  assert.equal(execution.reserve(administrator), "ok"); assert.equal(execution.authorize(administrator), true); assert.equal(execution.authorize(administrator), false);
  execution.saveReceipt(); execution.settle();
  assert.equal(execution.chargedCredits, 0); assert.equal(execution.reserveCount, 0); assert.equal(execution.nativeMarkCount, 0); assert.equal(execution.providerCallCount, 1);
});

test("Abstract zero quote followed by subscriptions always requires a new estimate before any native reservation or model permission", () => {
  const execution = new FakeBillingExecution(0);
  assert.equal(execution.reserve({ plan: "max", productMode: "all_free" }), "ok");
  assert.equal(execution.authorize({ plan: "max", productMode: "subscriptions" }), false);
  assert.equal(execution.reserveCount, 0); assert.equal(execution.providerCallCount, 0);
});

test("Abstract paid quote may fall to free after reservation without exceeding the consent ceiling", () => {
  const execution = new FakeBillingExecution(25);
  assert.equal(execution.reserve({ plan: "lifetime", productMode: "subscriptions" }), "ok");
  assert.equal(execution.authorize({ plan: "lifetime", productMode: "all_free" }), true);
  execution.saveReceipt(); execution.settle();
  assert.equal(execution.reserveCount, 1); assert.equal(execution.releaseCount, 1); assert.equal(execution.chargedCredits, 0); assert.equal(execution.providerCallCount, 1);
});

test("Abstract skipped unknown remains non-retryable across policy flips; a late receipt recovers without new provider permission", () => {
  const execution = new FakeBillingExecution(0);
  const free = { plan: "max", productMode: "all_free" } as const;
  execution.reserve(free); assert.equal(execution.authorize(free), true); execution.timeout();
  assert.equal(execution.unknown, true); assert.equal(execution.authorize(free), false);
  assert.equal(execution.authorize({ plan: "max", productMode: "subscriptions" }), false);
  assert.equal(execution.providerCallCount, 1); assert.equal(execution.releaseCount, 0);
  execution.saveReceipt(); execution.settle(); assert.equal(execution.chargedCredits, 0);
});

test("Abstract client free/admin hints cannot override paid server state or inactive account restrictions", () => {
  const state = { plan: "max", productMode: "subscriptions", clientBillingSkipped: true } as const;
  assert.equal(fakeServerPolicy(state), "paid");
  assert.equal(fakeServerPolicy({ plan: "free", productMode: "all_free", administrator: true, active: false }), "locked");
});


test("Confirmation rechecks a zero quote before first or repeated approval and before any source-upload permission", () => {
  const approve = body("approve_notebook_material_recognition");
  ordered(approve, [/p_consent is distinct from true or p_approval_hash is distinct from j\.approval_hash/,
    /policy:=public\.notebook_material_recognition_billing_policy\(p_user_id\)/,
    /if j\.per_page_credits=0 and not \(policy->>'billingSkipped'\)::boolean then/,
    /return jsonb_build_object\('ok',false,'reason','billing_policy_changed'\)/,
    /if j\.user_approved_at is not null then/, /user_approved_at=now\(\)/]);
  assert.doesNotMatch(approve, /reserve_provider_token_usage|mark_deepseek_provider_started|insert into public\.notebook_material_assets/);
});

test("Abstract zero quote with a paid policy at explicit confirmation is rejected before precharge or provider permission", () => {
  const execution = new FakeBillingExecution(0);
  assert.equal(execution.approve({ plan: "max", productMode: "subscriptions" }), false);
  assert.equal(execution.approvalCount, 0); assert.equal(execution.reserveCount, 0); assert.equal(execution.providerCallCount, 0);
});

test("Abstract positive quote confirmed after the policy becomes free preserves its original ceiling and executes at zero", () => {
  const execution = new FakeBillingExecution(25);
  const state = { plan: "lifetime", productMode: "all_free" } as const;
  assert.equal(execution.approve(state), true); assert.equal(execution.ceiling, 25);
  assert.equal(execution.reserve(state), "ok"); assert.equal(execution.authorize(state), true);
  execution.saveReceipt(); execution.settle();
  assert.equal(execution.approvalCount, 1); assert.equal(execution.reserveCount, 0); assert.equal(execution.chargedCredits, 0);
});
