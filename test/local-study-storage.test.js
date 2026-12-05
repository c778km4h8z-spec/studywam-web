import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  formatStorageBytes,
  isBatchCheckSourceExpired,
  LOCAL_HISTORY_LIMIT,
  trimHistorySessions,
} from "../src/localStudyStorage.ts";

test("历史列表不受正文缓存数量限制", () => {
  const sessions = Array.from({ length: LOCAL_HISTORY_LIMIT + 5 }, (_, index) => ({
    id: `history-${index}`,
    updatedAt: new Date(Date.UTC(2026, 8, index + 1)).toISOString(),
  }));

  const retained = trimHistorySessions(sessions);

  assert.equal(LOCAL_HISTORY_LIMIT, 50);
  assert.equal(retained.length, 55);
  assert.equal(retained[0].id, "history-54");
  assert.equal(retained.at(-1).id, "history-0");
});

test("本地历史完整保留并按更新时间排序", () => {
  const sessions = [
    { id: "old", updatedAt: "2026-08-01T00:00:00.000Z" },
    { id: "new", updatedAt: "2026-08-03T00:00:00.000Z" },
    { id: "middle", updatedAt: "2026-08-02T00:00:00.000Z" },
  ];

  assert.deepEqual(trimHistorySessions(sessions, 2).map((session) => session.id), ["new", "middle", "old"]);
  assert.deepEqual(sessions.map((session) => session.id), ["old", "new", "middle"]);
});

test("本地占用大小使用易读单位", () => {
  assert.equal(formatStorageBytes(0), "0 MB");
  assert.equal(formatStorageBytes(512), "1 KB");
  assert.equal(formatStorageBytes(1024 * 1024 * 1.25), "1.3 MB");
});

test("批量检查临时题图只在恢复窗口内保留", () => {
  const now = Date.parse("2026-09-06T12:00:00.000Z");
  assert.equal(isBatchCheckSourceExpired({ createdAt: now - 23 * 60 * 60 * 1000 }, now), false);
  assert.equal(isBatchCheckSourceExpired({ createdAt: now - 25 * 60 * 60 * 1000 }, now), true);
  assert.equal(isBatchCheckSourceExpired({ createdAt: "invalid" }, now), true);
});

test("History 的删除和 30 条裁剪不再触碰独立的错题图片仓库", async () => {
  const source = await readFile(new URL("../src/localStudyStorage.ts", import.meta.url), "utf8");

  assert.doesNotMatch(source, /deleteUnreferencedHistoryImages/);
  assert.match(source, /export async function saveWrongBookImages/);
  assert.match(source, /database\.transaction\(IMAGE_STORE, "readwrite"\)/);
});
