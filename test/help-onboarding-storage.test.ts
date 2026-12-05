import test from "node:test";
import assert from "node:assert/strict";
import { accountStorageKey } from "../src/account/localAccountStorage.ts";
import {
  HELP_ONBOARDING_VERSION,
  helpOnboardingStorageKey,
  readHelpOnboardingStatus,
  rememberHelpOnboardingStatus,
  type HelpOnboardingStorage,
} from "../src/help/OnboardingStorage.ts";

function memoryStorage() {
  const values = new Map<string, string>();
  const writes: string[] = [];
  const storage: HelpOnboardingStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { writes.push(key); values.set(key, value); },
  };
  return { storage, values, writes };
}

test("guide preferences isolate completed and skipped accounts and only write their versioned key", () => {
  const { storage, values, writes } = memoryStorage();
  values.set("studywam-learning-sentinel", "untouched");
  assert.equal(rememberHelpOnboardingStatus("account-a", "completed", storage).saved, true);
  assert.equal(rememberHelpOnboardingStatus("account-b", "skipped", storage).saved, true);
  assert.deepEqual(readHelpOnboardingStatus("account-a", storage), { status: "completed", issue: null });
  assert.deepEqual(readHelpOnboardingStatus("account-b", storage), { status: "skipped", issue: null });
  assert.deepEqual(readHelpOnboardingStatus("account-c", storage), { status: null, issue: null });
  assert.deepEqual(writes, [helpOnboardingStorageKey("account-a"), helpOnboardingStorageKey("account-b")]);
  assert.equal(values.get("studywam-learning-sentinel"), "untouched");
  assert.deepEqual(JSON.parse(values.get(helpOnboardingStorageKey("account-a")!)!), {
    version: HELP_ONBOARDING_VERSION, status: "completed",
  });
});

for (const userId of [null, undefined, "", "   "]) {
  test(`empty account ${String(userId)} neither reads nor writes storage`, () => {
    let touched = false;
    const storage = { getItem() { touched = true; throw new Error("no read"); }, setItem() { touched = true; throw new Error("no write"); } };
    assert.equal(helpOnboardingStorageKey(userId), null);
    assert.deepEqual(readHelpOnboardingStatus(userId, storage), { status: null, issue: null });
    assert.deepEqual(rememberHelpOnboardingStatus(userId, "skipped", storage), { saved: false, issue: null });
    assert.equal(touched, false);
  });
}

for (const raw of ["{broken", "null", "[]", '{"version":1,"status":"started"}', '{"version":2,"status":"completed"}', '"completed"']) {
  test(`damaged or unsupported guide record is left intact: ${raw}`, () => {
    const { storage, values, writes } = memoryStorage();
    const key = helpOnboardingStorageKey("a")!;
    values.set(key, raw);
    assert.deepEqual(readHelpOnboardingStatus("a", storage), { status: null, issue: "corrupt" });
    assert.equal(values.get(key), raw);
    assert.deepEqual(writes, []);
    assert.equal(rememberHelpOnboardingStatus("a", "skipped", storage).saved, true);
    assert.equal(readHelpOnboardingStatus("a", storage).status, "skipped");
  });
}

test("unavailable or throwing storage returns a recoverable issue", () => {
  const throwing: HelpOnboardingStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  for (const storage of [null, throwing]) {
    assert.deepEqual(readHelpOnboardingStatus("a", storage), { status: null, issue: "unavailable" });
    assert.deepEqual(rememberHelpOnboardingStatus("a", "completed", storage), { saved: false, issue: "unavailable" });
  }
});

test("account key encoding is stable and cannot collide through separators", () => {
  assert.equal(helpOnboardingStorageKey(" a "), helpOnboardingStorageKey("a"));
  assert.notEqual(helpOnboardingStorageKey("a:b"), helpOnboardingStorageKey("a%3Ab"));
  assert.match(helpOnboardingStorageKey("a/b")!, /:a%2Fb:help-onboarding-v1$/);
  assert.ok(helpOnboardingStorageKey("a/b")!.startsWith(accountStorageKey("a/b", "")), "existing account deletion removes this preference with the account prefix");
});
