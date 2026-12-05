import test from "node:test";
import assert from "node:assert/strict";
import { loadRuntimeHook } from "./helpers/loadRuntimeHook.ts";
const registries = () => Object.keys(globalThis).filter(key => key.startsWith("__runtimeHookTest_")).sort();

test("parallel runtime loaders isolate I/O replacements and close idempotently", async (t) => {
  const before = registries();
  const load = async (value: string) => {
    const result = await loadRuntimeHook<() => string>("test/fixtures/runtime-hook-target.ts", {
      "test/fixtures/runtime-hook-io.ts": { readFixture: () => value },
    });
    t.after(result.close);
    return result;
  };
  const [left, right] = await Promise.all([load("left"), load("right")]);
  assert.equal(left.hook(), "left"); assert.equal(right.hook(), "right");
  await Promise.all([left.close(), left.close()]);
  assert.equal(right.hook(), "right");
  await right.close();
  assert.deepEqual(registries(), before);
});

test("failed SSR initialization releases its mock registry and permits the next load", async () => {
  const before = registries();
  await assert.rejects(loadRuntimeHook("test/fixtures/nonexistent-hook.ts", {}));
  assert.deepEqual(registries(), before);
  const loaded = await loadRuntimeHook<() => string>("test/fixtures/runtime-hook-target.ts", {});
  try { assert.equal(loaded.hook(), "real I/O"); } finally { await loaded.close(); }
  assert.deepEqual(registries(), before);
});
