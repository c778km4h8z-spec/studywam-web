import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accountRestriction } from "../cloudflare/api/account-lifecycle.ts";

const dueBan = {
  banned: true,
  reason: "retention",
  banned_at: "2026-01-01T00:00:00Z",
  delete_after: "2026-02-01T00:00:00Z",
  purged_at: null,
  deleting: false,
  updated_at: "2026-01-01T00:00:00Z",
};

function fixture(annotationError: { code: string; message: string } | null = null, annotationThrows = false) {
  const events: string[] = [];
  let currentAnnotationError = annotationError;
  let currentAnnotationThrows = annotationThrows;
  let marks = [
    { user_id: "owner", mark_id: 1 },
    { user_id: "owner", mark_id: 2 },
    { user_id: "other", mark_id: 3 },
  ];
  const client = {
    from(table: string) {
      events.push(`from:${table}`);
      if (table === "annotation_learning_marks") {
        return {
          delete: () => ({
            eq: async (column: string, value: string) => {
              events.push(`delete:${table}:${column}:${value}`);
              if (currentAnnotationThrows) throw new Error("network failure");
              if (currentAnnotationError) return { data: null, error: currentAnnotationError };
              marks = marks.filter(mark => !(column === "user_id" && mark.user_id === value));
              return { data: null, error: null };
            },
          }),
        };
      }
      if (table === "account_restrictions") {
        const query: any = {
          select: () => query,
          eq: () => query,
          maybeSingle: async () => ({ data: dueBan, error: null }),
        };
        return query;
      }
      assert.equal(table, "wrong_book_image_objects");
      const query: any = {
        select: () => query,
        eq: () => query,
        range: async () => ({ data: [], error: null }),
      };
      return query;
    },
    rpc: async (name: string) => {
      events.push(`rpc:${name}`);
      return { data: null, error: null };
    },
    storage: {
      from: () => ({
        list: async () => ({ data: [], error: null }),
        remove: async () => ({ data: [], error: null }),
      }),
    },
  } as unknown as SupabaseClient;
  return {
    client,
    events,
    getMarks: () => marks,
    setAnnotationFailure(error: { code: string; message: string } | null, throws = false) {
      currentAnnotationError = error;
      currentAnnotationThrows = throws;
    },
  };
}

test("到期账号的登录路径先删该用户全部批改记录，再调用封禁清理 RPC", async () => {
  const { client, events, getMarks } = fixture();
  await accountRestriction(client, "owner");

  assert.deepEqual(getMarks(), [{ user_id: "other", mark_id: 3 }]);
  const annotationDelete = events.indexOf("delete:annotation_learning_marks:user_id:owner");
  const purgeRpc = events.indexOf("rpc:purge_banned_learning_data");
  assert.ok(annotationDelete >= 0, events.join(","));
  assert.ok(purgeRpc > annotationDelete, events.join(","));
});

for (const [label, error, throws] of [
  ["permission failure", { code: "42501", message: "permission denied" }, false],
  ["network failure", null, true],
] as const) {
  test(`账号路径的批改删除${label}时不调用 purge RPC，修复后可重试`, async () => {
    const fixtureState = fixture(error, throws);
    await assert.rejects(
      () => accountRestriction(fixtureState.client, "owner"),
      (cause: any) => cause?.statusCode === 503 || cause?.message === "network failure",
    );
    assert.equal(fixtureState.events.includes("rpc:purge_banned_learning_data"), false);

    fixtureState.setAnnotationFailure(null);
    await accountRestriction(fixtureState.client, "owner");
    assert.equal(fixtureState.events.filter(event => event === "rpc:purge_banned_learning_data").length, 1);
  });
}

for (const code of ["42P01", "PGRST205"] as const) {
  test(`账号路径忽略批改表缺失错误 ${code} 并继续调用 purge RPC`, async () => {
    const { client, events } = fixture({ code, message: "annotation table is missing" });
    await accountRestriction(client, "owner");
    assert.ok(events.includes("rpc:purge_banned_learning_data"), events.join(","));
  });
}
