import test from "node:test";
import assert from "node:assert/strict";
import { localUnlimitedModeEnabled } from "../shared/runtimeFlags.ts";

test("UNLIMITED_MODE 只在本地 dev 环境生效", () => {
  assert.equal(localUnlimitedModeEnabled({ UNLIMITED_MODE: "true", CONTEXT: "dev" }), true);
  assert.equal(localUnlimitedModeEnabled({ UNLIMITED_MODE: "true", CONTEXT: "deploy-preview" }), false);
  assert.equal(localUnlimitedModeEnabled({ UNLIMITED_MODE: "true", CONTEXT: "production" }), false);
  assert.equal(localUnlimitedModeEnabled({ UNLIMITED_MODE: "false", CONTEXT: "dev" }), false);
});
