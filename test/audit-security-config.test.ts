import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("secret scan extends defaults and limits fixture exceptions to generic-api-key", async () => {
  const config = await readFile(new URL("../.gitleaks.toml", import.meta.url), "utf8");
  assert.match(config, /\[extend\]\s*useDefault = true/);
  assert.equal((config.match(/\[\[rules\]\]/g) || []).length, 1);
  assert.match(config, /id = "generic-api-key"\s*\[\[rules.allowlists\]\]/);
  assert.match(config, /paths = \['''\^docs\/verification\/''', '''\^test\/'''\]/);
  assert.doesNotMatch(config, /^\[allowlist\]/m);
});
test("query WebSocket credentials require short-lived one-use tickets and redacted query logs", async () => {
  const source = await readFile(new URL("../cloudflare/api/multiplayer/roomClient.ts", import.meta.url), "utf8");
  assert.match(source, /short-lived and single-use/);
  assert.match(source, /redact_query_string=true/);
  const config = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  assert.match(config, /"redact_query_string"\s*:\s*true/);
});
