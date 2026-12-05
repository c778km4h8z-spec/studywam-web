import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const sql = readFileSync(new URL("../supabase_annotation_learning.sql", import.meta.url), "utf8");
const source = sql.replace(/--[^\n]*/g, "").trim();
test("migration is additive and idempotent, every executable statement targets only the new table", () => {
  const blocks = source.match(/do \$\$[\s\S]*?end \$\$;/gi) || [];
  assert.equal(blocks.length, 1);
  assert.match(blocks[0], /to_regprocedure\('public.current_account_active\(\)'\)/);
  assert.match(blocks[0], /as restrictive for all to authenticated/);
  const withoutBlock = source.replace(blocks[0], "");
  for (const statement of withoutBlock.split(";").map(s => s.trim()).filter(Boolean)) {
    assert.match(statement, /^(begin|commit|create table if not exists public\.annotation_learning_marks\b|create index if not exists \w+ on public\.annotation_learning_marks\b|alter table public\.annotation_learning_marks enable row level security|revoke all on public\.annotation_learning_marks\b|grant (select|all) on public\.annotation_learning_marks\b|drop policy if exists \w+ on public\.annotation_learning_marks\b|create policy \w+ on public\.annotation_learning_marks\b)/i, statement);
  }
  assert.doesNotMatch(source, /\b(drop\s+table|delete\s+from|update\s+public\.|truncate|create\s+(?:or replace\s+)?function|create\s+trigger)\b/i);
  assert.deepEqual([...source.matchAll(/\balter table\s+([\w.]+)/gi)].map(m => m[1]), ["public.annotation_learning_marks"]);
  assert.deepEqual([...source.matchAll(/\bon public\.([a-z_]+)/gi)].map(m => m[1]).filter(name => name !== "annotation_learning_marks"), []);
});
test("migration guards identity, text, foreign key, schedule and RLS/service-only writes", () => {
  assert.match(source, /references auth.users\(id\) on delete cascade/);
  assert.match(source, /primary key \(user_id, session_id, student_message_id, student_revision, reply_message_id, mark_id\)/);
  assert.match(source, /mark_id between 1 and 4/);
  for (const column of ["session_id", "student_message_id", "student_revision", "reply_message_id", "resolution_reply_id", "quote", "note"]) assert.match(source, new RegExp(`char_length\\(${column}\\)`));
  for (const column of ["next_review_at", "review_count", "interval", "easiness", "repetition", "created_at", "updated_at"]) assert.ok(source.includes(column));
  assert.match(source, /\(user_id, next_review_at\)/);
  assert.match(source, /\(user_id, session_id\)/);
  assert.match(source, /revoke all on public.annotation_learning_marks from public, anon, authenticated/);
  assert.match(source, /grant select on public.annotation_learning_marks to authenticated/);
  assert.doesNotMatch(source, /grant (?:insert|update|delete|all).*to authenticated/);
  assert.match(source, /grant all on public.annotation_learning_marks to service_role/);
  assert.match(source, /user_id = \(select auth.uid\(\)\)/);
});
