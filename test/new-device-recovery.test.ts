import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateNewDeviceRecovery,
  localStudyCountTotal,
  markNewDeviceImportDismissed,
  markNewDeviceImportImported,
  markNewDeviceImportStarted,
  markNewDeviceImportSeen,
  newDeviceImportStateKey,
  newDeviceImportSeenKey,
  readNewDeviceImportState,
  readNewDeviceImportSeen,
  NEW_ACCOUNT_GRACE_MS,
} from "../src/backup/newDeviceRecovery.ts";

const NOW = Date.parse("2026-09-16T12:00:00Z");
const readyBase = {
  localReady: true,
  historyReady: true,
  accountReady: true,
  cloudSync: false,
  accountCreatedAt: "2026-08-01T00:00:00Z",
  now: NOW,
  localCounts: { entries: 0, flashcards: 0, history: 0 },
  seen: false,
};

test("免费老账号在空设备上提示一次", () => {
  const decision = evaluateNewDeviceRecovery(readyBase);
  assert.equal(decision.show, true);
  assert.equal(decision.state, "possible-new-device");
  assert.equal(decision.reason, "empty-device");
  assert.equal(decision.localTotal, 0);
});

test("有云同步的套餐（Plus / Pro / Max / 到期只读）不提示：记录会自动回来", () => {
  const decision = evaluateNewDeviceRecovery({ ...readyBase, cloudSync: true });
  assert.equal(decision.show, false);
  assert.equal(decision.reason, "cloud-sync");
});

test("本机已有记录、刚注册或注册时间不可知时不提示", () => {
  assert.equal(
    evaluateNewDeviceRecovery({ ...readyBase, localCounts: { entries: 0, flashcards: 0, history: 1 } }).reason,
    "local-has-data",
  );
  const fresh = new Date(NOW - NEW_ACCOUNT_GRACE_MS + 60_000).toISOString();
  assert.equal(evaluateNewDeviceRecovery({ ...readyBase, accountCreatedAt: fresh }).reason, "new-account");
  for (const accountCreatedAt of [undefined, null, "", "not-a-date", 42]) {
    assert.equal(evaluateNewDeviceRecovery({ ...readyBase, accountCreatedAt }).show, false);
  }
});

test("本机数据、历史或套餐尚未就绪时不判断", () => {
  for (const input of [{ localReady: false }, { historyReady: false }, { accountReady: false }]) {
    const decision = evaluateNewDeviceRecovery({ ...readyBase, ...input });
    assert.equal(decision.show, false);
    assert.equal(decision.reason, "not-ready");
  }
});

test("已提示状态按账号隔离，失败写入不阻断判断", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  };
  assert.notEqual(newDeviceImportSeenKey("user-a"), newDeviceImportSeenKey("user-b"));
  assert.equal(readNewDeviceImportSeen("user-a", storage), false);
  markNewDeviceImportSeen("user-a", storage);
  assert.equal(readNewDeviceImportSeen("user-a", storage), true);
  assert.equal(readNewDeviceImportState("user-a", storage), "dismissed");
  assert.equal(readNewDeviceImportSeen("user-b", storage), false);
  markNewDeviceImportStarted("user-b", storage);
  assert.equal(readNewDeviceImportState("user-b", storage), "started");
  assert.equal(storage.getItem(newDeviceImportStateKey("user-b")), "started");
  markNewDeviceImportImported("user-b", storage);
  assert.equal(readNewDeviceImportState("user-b", storage), "imported");
  markNewDeviceImportDismissed("user-b", storage);
  assert.equal(readNewDeviceImportState("user-b", storage), "imported");
  assert.equal(
    evaluateNewDeviceRecovery({ ...readyBase, seen: true }).reason,
    "already-seen",
  );

  const failingStorage = {
    getItem: () => { throw new Error("storage unavailable"); },
    setItem: () => { throw new Error("storage unavailable"); },
  };
  assert.equal(readNewDeviceImportSeen("user-a", failingStorage), false);
  assert.doesNotThrow(() => markNewDeviceImportSeen("user-a", failingStorage));
  assert.doesNotThrow(() => markNewDeviceImportImported("user-a", failingStorage));
});

test("数量归一化只取非负整数", () => {
  assert.equal(localStudyCountTotal({ entries: 2.9, flashcards: -1, history: "3" }), 5);
  assert.equal(localStudyCountTotal(null), 0);
});
