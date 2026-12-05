import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { buildWidgets, writeWidgetArtifacts } from '../scripts/mcp/buildWidgets.ts';

test('portable widget resource is reproducible, self-contained and within the mobile payload budget', async () => {
  const artifacts = await buildWidgets();
  if (process.env.UPDATE_MCP_WIDGETS === '1') await writeWidgetArtifacts(artifacts);
  const generated = await readFile(new URL('../cloudflare/api/mcp/widgets.generated.ts', import.meta.url), 'utf8');
  assert.equal(artifacts.module, generated, 'Update both widget artifacts after changing the source');
  const { widgetHtml, widgetDigest } = await import(`data:text/javascript;base64,${Buffer.from(generated).toString('base64')}`);
  assert.equal(await readFile(new URL('../public/mcp-review-widget.txt', import.meta.url), 'utf8'), widgetHtml);
  assert.equal(artifacts.html, widgetHtml);
  assert.equal(artifacts.digest, widgetDigest);
  assert.equal(createHash('sha256').update(widgetHtml).digest('hex'), widgetDigest);
  assert.ok(Buffer.byteLength(widgetHtml) < 512 * 1024);
  const dom = new JSDOM(widgetHtml);
  try {
    assert.equal(dom.window.document.querySelectorAll('script').length, 1);
    assert.equal(dom.window.document.querySelectorAll('script[src],link[href],img[src],iframe[src]').length, 0);
    const styles = [...dom.window.document.querySelectorAll('style')].map(style => style.textContent).join('\n');
    assert.doesNotMatch(styles, /url\(\s*["']?(?:https?:|\/|\.\.)/i);
    assert.ok(dom.window.document.getElementById('root'));
  } finally { dom.window.close(); }
});

test('Worker MCP modules never import the generated widget payload', async () => {
  for (const file of ['widgetTools.ts', 'server.ts']) {
    const source = await readFile(new URL(`../cloudflare/api/mcp/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /widgets\.generated/);
  }
});
