import assert from "node:assert/strict";
import test from "node:test";
import { assertFrontendAuthEnvironment, frontendAuthBuildGuard } from "../scripts/frontendAuthBuildGuard.ts";

const valid = {
  VITE_SUPABASE_URL: "https://example.supabase.co",
  VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test_fixture",
};

test("frontend auth build accepts configured public credentials", () => {
  assert.doesNotThrow(() => assertFrontendAuthEnvironment(valid));
});

test("frontend auth build rejects either missing or blank browser variable", () => {
  for (const name of Object.keys(valid)) {
    for (const value of [undefined, "", "   "]) {
      assert.throws(() => assertFrontendAuthEnvironment({ ...valid, [name]: value }), new RegExp(name));
    }
  }
});

test("Worker runtime configuration alone cannot produce a login-capable frontend", () => {
  assert.throws(() => assertFrontendAuthEnvironment({ SUPABASE_URL: valid.VITE_SUPABASE_URL }), /VITE_SUPABASE_URL/);
});

test("frontend auth build rejects example placeholders and malformed URLs", () => {
  for (const value of ["https://YOUR_PROJECT.supabase.co", "not-a-url", "file:///tmp/test"]) {
    assert.throws(() => assertFrontendAuthEnvironment({ ...valid, VITE_SUPABASE_URL: value }));
  }
  assert.throws(() => assertFrontendAuthEnvironment({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_REPLACE_ME" }));
});

test("frontend auth build rejects server secrets without leaking their value", () => {
  const secret = "sb_secret_test_fixture";
  assert.throws(() => assertFrontendAuthEnvironment({ ...valid, VITE_SUPABASE_PUBLISHABLE_KEY: secret }), (error: Error) => {
    assert.ok(!error.message.includes(secret));
    return /Server-only/.test(error.message);
  });
});

test("frontend auth guard applies to production builds without blocking local development", () => {
  assert.equal(frontendAuthBuildGuard().apply, "build");
});
