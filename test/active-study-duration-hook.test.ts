import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { mount } from "./support-dom.ts";

const { default: useActiveStudyDuration } = await import(
  "../src/solve/useActiveStudyDuration.ts"
);

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

test("hook 在离开做题页或完成会话时暂停并提交活动时长，离开期间不计时", async () => {
  const storage = new MemoryStorage();
  let monotonic = 0;
  let props = {
    ownerId: "user-a",
    sessionId: "session-a",
    initialDurationMs: undefined as number | undefined,
    enabled: true,
    completed: false,
    storage,
    now: () => monotonic,
    leaseNow: () => 10_000,
    onCommit: (payload: any) => commits.push(payload),
  };
  const commits: any[] = [];
  let api: any = null;
  const Probe = () => {
    api = useActiveStudyDuration(props);
    return null;
  };
  const view = await mount(() => React.createElement(Probe));
  try {
    monotonic += 2_000;
    props = { ...props, enabled: false };
    await view.rerender();
    assert.equal(api.activeDurationMs, 2_000);
    assert.equal(commits.at(-1).activeDurationMs, 2_000);

    monotonic += 5_000;
    props = { ...props, enabled: true };
    await view.rerender();
    monotonic += 1_000;
    props = { ...props, completed: true };
    await view.rerender();
    assert.equal(api.activeDurationMs, 3_000);
    assert.equal(commits.at(-1).activeDurationMs, 3_000);
  } finally {
    await act(async () => view.unmount());
  }
});

