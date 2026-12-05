import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

test("Worker transitive imports never enter the Netlify deployment or SDK", async () => {
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["cloudflare/worker.ts"],
    bundle: true, write: false, metafile: true,
    platform: "node", format: "esm", packages: "external", logLevel: "silent",
  });
  const inputs = result.metafile!.inputs;
  for (const [path, input] of Object.entries(inputs)) {
    assert.ok(!path.startsWith("netlify/"), path);
    for (const dependency of input.imports) {
      assert.ok(!dependency.path.startsWith("@netlify/"), `${path}: ${dependency.path}`);
    }
  }
  assert.ok(inputs["cloudflare/compat/_lib/study-jobs.ts"]);
  assert.ok(inputs["cloudflare/compat/account-retention-scheduled.ts"]);
  assert.ok(inputs["cloudflare/compat/payment-maintenance-scheduled.ts"]);
});
