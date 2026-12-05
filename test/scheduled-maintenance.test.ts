import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import worker from "../cloudflare/worker.ts";

/** D4 第一步：定时维护从 Netlify 搬到 Worker 的 cron（2026-09-19）。 */
test("wrangler 配置了每 10 分钟一次的定时触发，与 Netlify 原频率一致", async () => {
  const source = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const config = JSON.parse(source.replace(/^\s*\/\/.*$/gm, ""));
  assert.deepEqual(config.triggers?.crons, ["*/10 * * * *"]);
});

test("定时维护：八项任务都会运行；任何一项失败都不会让定时入口抛错，并在日志里点名", async () => {
  const errors: unknown[][] = [];
  const error = mock.method(console, "error", (...args: unknown[]) => { errors.push(args); });
  const info = mock.method(console, "info", () => {});
  const fetchMock = mock.method(globalThis, "fetch", async () => { throw new Error("offline"); });
  try {
    await worker.scheduled(null, {
      SUPABASE_URL: "https://maintenance.invalid",
      SUPABASE_SERVICE_ROLE_KEY: "service-role",
      STUDY_JOBS: { send: async () => {} },
    } as any);
    const report = errors.find((args) => args[0] === "[maintenance] failed");
    assert.ok(report, "失败时写出 [maintenance] failed");
    assert.deepEqual(new Set((report![1] as { failed: string[] }).failed), new Set([
      "accountRetention", "studyReplyCleanup", "textReceiptCleanup", "practiceCleanup", "cardCleanup", "batchReconcile", "paymentMaintenance", "multiplayerRooms",
    ]));
  } finally {
    error.mock.restore(); info.mock.restore(); fetchMock.mock.restore();
  }
});
