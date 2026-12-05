import test from "node:test";
import assert from "node:assert/strict";
import worker from "../cloudflare/worker.ts";
import { API_ROUTES } from "../cloudflare/api/routes.ts";

function createAssetBinding() {
  const calls = [];
  return {
    calls,
    binding: {
      fetch(request) {
        calls.push(request);
        return Promise.resolve(new Response("static asset", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=UTF-8" },
        }));
      },
    },
  };
}

function assertJsonResponse(response, status, body) {
  assert.equal(response.status, status);
  assert.match(response.headers.get("content-type") || "", /^application\/json/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response.json().then((actual) => assert.deepEqual(actual, body));
}

test("API registry contains explicitly migrated routes and the remaining inventory", () => {
  assert.equal(API_ROUTES.length, 35);
  assert.equal(API_ROUTES.filter((route) => route.migration === "migrated").length, 35);
  assert.deepEqual(API_ROUTES.find(route => route.name === "notebook-study")?.methods, ["POST"]);
  assert.deepEqual(API_ROUTES.find(route => route.name === "context-summary")?.methods, ["POST"]);
  assert.deepEqual(API_ROUTES.find(route => route.name === "side-chat")?.methods, ["POST"]);
  assert.deepEqual(API_ROUTES.find(route => route.name === "memory-review")?.migratedActions, ["list", "answer", "usage"]);
  assert.deepEqual(API_ROUTES.find(route => route.name === "teammate-rounds")?.methods, ["GET", "POST", "DELETE"]);
  const memory = API_ROUTES.find((route) => route.name === "memory");
  assert.deepEqual(memory?.methods, ["POST"]);
  assert.deepEqual(memory?.migratedActions, ["list", "add", "update", "delete", "undo", "clearAll", "import"]);
  const studentPlan = API_ROUTES.find((route) => route.name === "student-plan");
  assert.deepEqual(studentPlan?.methods, ["POST"]);
  assert.equal(studentPlan?.migration, "migrated");
  assert.deepEqual(studentPlan?.migratedActions, ["get", "saveProfile", "addExam", "updateExam", "deleteExam", "addTasks", "updateTask", "deleteTask"]);
  assert.deepEqual(API_ROUTES.find(route => route.name === "study-reply-stream")?.methods, ["GET"]);
  const cancellation = API_ROUTES.find(route => route.name === "study-reply-cancel");
  assert.deepEqual(cancellation?.methods, ["POST"]);
  assert.equal(cancellation?.migration, "migrated");
  assert.equal(typeof cancellation?.handler, "function");
  assert.deepEqual(API_ROUTES.find(route => route.name === "conversations")?.methods, ["GET", "POST", "PUT"]);
  const community = API_ROUTES.find((route) => route.name === "community");
  assert.equal(community?.migration, "migrated");
  assert.deepEqual(community?.migratedActions, ["mine", "submit", "inbox", "resolve", "lookup", "grantCredits", "grantPlan", "restrict"]);
  assert.equal(typeof community?.handler, "function");
  const checkUsage = API_ROUTES.find((route) => route.name === "check-usage");
  assert.equal(checkUsage?.migration, "migrated");
  assert.deepEqual(checkUsage?.migratedActions, ["peek", "consume"]);
  assert.equal(typeof checkUsage?.handler, "function");
});

test("Stage 8 routes reach native handlers and bypass SPA fallback", async () => {
  for (const path of [
    "/api/app-settings",
    "/.netlify/functions/manual-payment",
  ]) {
    const assets = createAssetBinding();
    const response = await worker.fetch(
      new Request(`https://studywam-candidate.example${path}`, {
        method: "POST",
        body: JSON.stringify({ action: "getAdminState" }),
      }),
      { ASSETS: assets.binding },
    );

    await assertJsonResponse(response, 503, {
      error: "账号服务尚未完成服务器配置",
      reason: "supabase_unconfigured",
    });
    assert.equal(assets.calls.length, 0, `${path} 不应进入 Static Assets fallback`);
  }
});

test("migrated check-usage peek action reaches its native handler", async () => {
  const assets = createAssetBinding();
  const response = await worker.fetch(
    new Request("https://studywam-candidate.example/api/check-usage", {
      method: "POST",
      body: JSON.stringify({ peek: true }),
    }),
    { ASSETS: assets.binding },
  );

  await assertJsonResponse(response, 503, {
    error: "账号服务尚未完成服务器配置",
    reason: "supabase_unconfigured",
  });
  assert.equal(assets.calls.length, 0);
});

test("migrated community route reaches its native handler", async () => {
  const assets = createAssetBinding();
  const response = await worker.fetch(
    new Request("https://studywam-candidate.example/api/community", {
      method: "POST",
      body: JSON.stringify({ action: "mine" }),
    }),
    { ASSETS: assets.binding },
  );

  await assertJsonResponse(response, 503, {
    error: "账号服务尚未完成服务器配置",
    reason: "supabase_unconfigured",
  });
  assert.equal(assets.calls.length, 0);
});

test("migrated community route sends admin actions through server authorization", async () => {
  const assets = createAssetBinding();
  const response = await worker.fetch(
    new Request("https://studywam-candidate.example/api/community", {
      method: "POST",
      body: JSON.stringify({ action: "inbox" }),
    }),
    { ASSETS: assets.binding },
  );

  await assertJsonResponse(response, 503, {
    error: "账号服务尚未完成服务器配置",
    reason: "supabase_unconfigured",
  });
  assert.equal(assets.calls.length, 0);
});

test("unknown API routes return 404 JSON instead of 503 or SPA HTML", async () => {
  for (const path of [
    "/api/__does_not_exist__",
    "/.netlify/functions/__does_not_exist__",
  ]) {
    const assets = createAssetBinding();
    const response = await worker.fetch(
      new Request(`https://studywam-candidate.example${path}`),
      { ASSETS: assets.binding },
    );

    await assertJsonResponse(response, 404, {
      ok: false,
      error: "api_not_found",
    });
    assert.equal(assets.calls.length, 0, `${path} 不应进入 Static Assets fallback`);
  }
});

test("known routes preserve method awareness and expose Allow", async () => {
  const assets = createAssetBinding();
  const response = await worker.fetch(
    new Request("https://studywam-candidate.example/api/check-usage", {
      method: "GET",
    }),
    { ASSETS: assets.binding },
  );

  await assertJsonResponse(response, 405, {
    ok: false,
    error: "method_not_allowed",
    reason: "method_not_allowed",
  });
  assert.equal(response.headers.get("allow"), "POST");
  assert.equal(assets.calls.length, 0);
});

test("router does not consume a business request body", async () => {
  const assets = createAssetBinding();
  const body = JSON.stringify({ keep: "raw request body" });
  const request = new Request("https://studywam-candidate.example/api/__does_not_exist__", {
    method: "POST",
    body,
  });
  const response = await worker.fetch(request, { ASSETS: assets.binding });

  await assertJsonResponse(response, 404, {
    ok: false,
    error: "api_not_found",
  });
  assert.equal(await request.text(), body);
});

test("non-API requests are delegated to Static Assets, including deep links", async () => {
  const assets = createAssetBinding();
  const request = new Request("https://studywam-candidate.example/reports");
  const response = await worker.fetch(request, { ASSETS: assets.binding });

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "static asset");
  assert.equal(assets.calls.length, 1);
  assert.equal(assets.calls[0].url, request.url);
});
