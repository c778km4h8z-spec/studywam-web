import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

test("Native local R2 accepts FixedLengthStream and rejects size/checksum mismatches without a published object", { timeout: 30_000 }, async () => {
  const path = fileURLToPath(new URL("../cloudflare/api/notebookStudy/storage.ts", import.meta.url));
  const bundle = await build({ stdin: { contents: `
    import { confirmedMaterialPut } from ${JSON.stringify(path)};
    export default { async fetch(request, env) {
      const kind = new URL(request.url).searchParams.get('case') || 'exact';
      const expected = new TextEncoder().encode('sample');
      const digest = await crypto.subtle.digest('SHA-256', expected);
      const hash = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
      const source = kind === 'long' ? 'sample-extra' : kind === 'short' ? 'sampl' : 'sample';
      let canceled = false;
      const body = kind === 'stalled' ? new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('sam')); }, cancel() { canceled = true; } }) : new Blob([source]).stream();
      try {
        await confirmedMaterialPut(env.MATERIALS, kind, body, { byteSize: 6, sha256: kind === 'checksum' ? '0'.repeat(64) : hash, userId: 'local-owner', contentType: 'text/plain', deadlineMs: kind === 'stalled' ? 20 : undefined });
        const object = await env.MATERIALS.head(kind);
        return Response.json({ size: object.size, owner: object.customMetadata.account_id, checksum: Boolean(object.checksums.sha256) });
      } catch (e) { return Response.json({ reason:e.reason, stored:Boolean(await env.MATERIALS.head(kind)), canceled },{status:e.statusCode || 500}); }
    } };`, loader: "ts", resolveDir: dirname(path) }, bundle: true, write: false, format: "esm", platform: "node", external: ["node:*"], logLevel: "silent" });
  const external: string[] = [];
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text,
    compatibilityDate: "2026-09-11", compatibilityFlags: ["nodejs_compat"], cf: false, r2Buckets: { MATERIALS: "notebook-material-local-only" },
    outboundService: async (request: Request) => { external.push(new URL(request.url).hostname); throw new Error("external_requests_forbidden"); },
  } as any));
  try {
    const exact = await runtime.dispatchFetch("https://local.test/?case=exact");
    assert.equal(exact.status, 200);
    assert.deepEqual(await exact.json(), { size: 6, owner: "local-owner", checksum: true });
    for (const [kind, status] of [["long", 413], ["short", 400], ["checksum", 503]] as const) {
      const response = await runtime.dispatchFetch(`https://local.test/?case=${kind}`);
      assert.equal(response.status, status, kind);
      assert.equal((await response.json() as { stored: boolean }).stored, false, kind);
    }
    const stalled = await runtime.dispatchFetch('https://local.test/?case=stalled');
    assert.equal(stalled.status, 503);
    assert.deepEqual(await stalled.json(), { reason: 'material_upload_timed_out', stored: false, canceled: true });
    assert.deepEqual(external, []);
  } finally { await runtime.dispose(); }
});
