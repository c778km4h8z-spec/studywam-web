#!/usr/bin/env node
// One-time production inventory for legacy Storage objects. Normal requests use
// wrong_book_image_objects and never list the bucket. This script is idempotent.
import { createClient } from "@supabase/supabase-js";

const url = String(process.env.SUPABASE_URL || "").trim();
const key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");

const client = createClient(url, key, { auth: { persistSession: false } });
const bucket = client.storage.from("wrong-book-images");

async function listAll(path) {
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await bucket.list(path, { limit: 100, offset, sortBy: { column: "name", order: "asc" } });
    if (error) throw error;
    rows.push(...(data || []));
    if (!data || data.length < 100) return rows;
  }
}

const roots = await listAll("");
let objectCount = 0;
for (const root of roots) {
  const userId = String(root?.name || "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(userId)) continue;
  const files = await listAll(userId);
  for (const file of files) {
    const match = /^(.+)--(.+)\.jpg$/i.exec(String(file?.name || ""));
    if (!match) continue;
    let byteSize = Number(file?.metadata?.size || 0);
    if (!Number.isSafeInteger(byteSize) || byteSize <= 0) {
      const { data, error } = await bucket.download(`${userId}/${file.name}`);
      if (error) throw error;
      byteSize = data.size;
    }
    const { error } = await client.from("wrong_book_image_objects").upsert({
      user_id: userId,
      entry_id: match[1],
      image_id: match[2],
      object_path: `${userId}/${file.name}`,
      byte_size: byteSize,
      status: "ready",
      reservation_key: null,
      previous_byte_size: null,
    }, { onConflict: "user_id,entry_id,image_id" });
    if (error) throw error;
    objectCount += 1;
  }
  const { error } = await client.rpc("rebuild_wrong_book_image_usage", { p_user_id: userId });
  if (error) throw error;
}

process.stdout.write(`Indexed ${objectCount} legacy wrong-book image objects.\n`);
