import test from "node:test";
import assert from "node:assert/strict";
import { runAccountRetention } from "../cloudflare/compat/account-retention-scheduled.ts";

function fixture() {
  const events: string[] = [];
  const state = { error: null as { code: string; message: string } | null, throws: false };
  const client = {
    from(table: string): any {
      if (table === "annotation_learning_marks") return { delete: () => ({ eq: async (column: string, value: string) => {
        events.push(`delete:${table}:${column}:${value}`);
        if (state.throws) throw new Error("offline");
        return { data: null, error: state.error };
      } }) };
      assert.equal(table, "account_restrictions");
      const query: any = { select: () => query, eq: () => query, lte: () => query, order: () => query,
        limit: async () => ({ data: [
          { user_id: "due", banned_at: "2026-01-01", purged_at: null },
          { user_id: "purged", banned_at: "2026-01-01", purged_at: "2026-02-01" },
        ], error: null }),
      };
      return query;
    },
    rpc: async (name: string, args?: { p_user?: string }) => {
      events.push(`rpc:${name}:${args?.p_user || ""}`);
      return { data: [], error: null };
    },
  };
  const run = () => runAccountRetention({ client, removeImages: async () => {}, now: () => new Date("2026-11-01") });
  return { events, state, run };
}

test("due banned accounts delete annotation learning rows by user before the purge RPC", async () => {
  const { events, run } = fixture();
  await run();
  assert.deepEqual(events.slice(0, 2), ["delete:annotation_learning_marks:user_id:due", "rpc:purge_banned_learning_data:due"]);
  assert.equal(events.some(event => event.endsWith(":purged")), false);
});

for (const failure of ["42501", "network"] as const) test(`annotation deletion failure (${failure}) skips purge and retries next round`, async () => {
  const { events, state, run } = fixture();
  state.error = failure === "network" ? null : { code: failure, message: "permission denied" };
  state.throws = failure === "network";
  await run();
  assert.equal(events.some(event => event.startsWith("rpc:purge_banned_learning_data:")), false);
  assert.ok(events.includes("rpc:wrong_book_image_retention_due:"), "other maintenance still runs");
  state.error = null;
  state.throws = false;
  await run();
  assert.ok(events.includes("rpc:purge_banned_learning_data:due"));
});

for (const code of ["42P01", "PGRST205"]) test(`missing annotation table (${code}) allows legacy purge`, async () => {
  const { events, state, run } = fixture();
  state.error = { code, message: "missing table" };
  await run();
  assert.ok(events.includes("rpc:purge_banned_learning_data:due"));
});
