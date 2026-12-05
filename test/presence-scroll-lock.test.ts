import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/ui/Presence.tsx", import.meta.url), "utf8");

test("MotionLayer 对 layer/overlay 弹层进出时锁定页面滚动", () => {
  assert.match(source, /shouldLockOverlayScroll/);
  assert.match(source, /lockPageScroll/);
  assert.match(source, /useOverlayScrollLock\(lockScroll\)/);
});
