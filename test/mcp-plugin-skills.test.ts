import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { parse } from 'yaml';
import { createLearningServer } from '../cloudflare/api/mcp/server.ts';
import { LearningService } from '../cloudflare/api/mcp/learning.ts';
import { teachingResources, teachingSkill } from '../cloudflare/api/mcp/skills.generated.ts';
import { buildStudywamSkills } from '../scripts/plugins/buildStudywamSkills.ts';
import { LearningStateService } from '../cloudflare/api/mcp/learningState.ts';
import { mcpLearningStateText } from '../shared/copy/mcpLearningState.ts';
import { copyFor } from '../shared/i18n.ts';

const catalogSchema = z.object({ skills: z.array(z.unknown()), nextCursor: z.string().optional() });
const skillSchema = z.object({ skill: z.unknown() });
test('packaged teaching contract binds agreement to exact content, destination and account and stops withdrawn retries',()=>{
  const skill=teachingResources.find(r=>r.uri===teachingSkill.uri)!.text;
  assert.match(skill,/exact content, destination and account/);
  assert.match(skill,/Silence, refusal or withdrawal is not approval/);
  assert.match(skill,/stop without writing or retrying/);
  assert.match(skill,/cannot independently prove student consent/);
  assert.match(copyFor(mcpLearningStateText,'en').instructions,/fresh explicit agreement/);
  assert.match(copyFor(mcpLearningStateText,'zh').instructions,/内容、位置或账号变化须重新明确同意/);
});
async function connect(beforeCall = async () => {}, locale: 'zh' | 'en' = 'en') {
  let storageCalls = 0;
  const service = new LearningService(async () => { storageCalls++; throw new Error('No storage access expected'); }, 'https://study.test');
  const server = createLearningServer(service, ['study:read'], beforeCall, new LearningStateService({} as never, 'test-user'), locale);
  const client = new Client({ name: 'plugin-import-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a); await client.connect(b);
  return { server, client, storageCalls: () => storageCalls, close: async () => { await client.close(); await server.close(); } };
}

test('MCP teaching snapshot matches every packaged file, digest and complete frontmatter', () => {
  assert.equal(readFileSync(new URL('../cloudflare/api/mcp/skills.generated.ts', import.meta.url), 'utf8'), buildStudywamSkills(),
    'Run npm run plugin:skills after editing the packaged teaching skill');
  for (const resource of teachingResources) {
    const path = resource.uri.slice('skill://studywam/studywam-teaching/'.length);
    const bytes = readFileSync(new URL(`../plugins/studywam/skills/studywam-teaching/${path}`, import.meta.url));
    assert.equal(resource.text, bytes.toString('utf8'));
    assert.equal(resource.digest, `sha256:${createHash('sha256').update(bytes).digest('hex')}`);
  }
  const source = teachingResources.find(resource => resource.uri === teachingSkill.uri)!;
  const frontmatter = parse(source.text.match(/^---\n([\s\S]*?)\n---/)![1]);
  assert.deepEqual(teachingSkill.frontmatter, frontmatter);
  const manifest = JSON.parse(readFileSync(new URL('../plugins/studywam/plugin.json', import.meta.url), 'utf8'));
  const dependency = parse(readFileSync(new URL('../plugins/studywam/skills/studywam-teaching/agents/openai.yaml', import.meta.url), 'utf8'));
  const mcp = JSON.parse(readFileSync(new URL('../plugins/studywam/mcp.json', import.meta.url), 'utf8'));
  assert.equal(dependency.dependencies.tools[0].url, mcp.mcpServers[manifest.name].url);
});

test('SDK scan imports a complete one-page skill catalog and every exact text resource without learning reads', async () => {
  let guarded = 0;
  const h = await connect(async () => { guarded++; });
  try {
    assert.deepEqual(h.client.getServerCapabilities()?.extensions?.['io.modelcontextprotocol/skills'], {});
    assert.equal(h.client.getServerCapabilities()?.experimental?.['io.modelcontextprotocol/skills'], undefined);
    const catalog = await h.client.request({ method: 'skills/list', params: {} }, catalogSchema);
    assert.deepEqual(catalog.skills, [teachingSkill]); assert.equal(catalog.nextCursor, undefined);
    const single = await h.client.request({ method: 'skills/get', params: { uri: teachingSkill.uri } }, skillSchema);
    assert.deepEqual(single.skill, catalog.skills[0]);
    const listed = await h.client.listResources();
    assert.deepEqual(listed.resources.map(item => item.uri).sort(), teachingSkill.resources.map(item => item.uri).sort());
    for (const resource of teachingSkill.resources) {
      const result = await h.client.readResource({ uri: resource.uri });
      assert.equal(result.contents.length, 1);
      assert.equal(result.contents[0].uri, resource.uri);
      assert.ok('text' in result.contents[0]);
      assert.equal(`sha256:${createHash('sha256').update(result.contents[0].text).digest('hex')}`, resource.digest);
    }
    assert.equal(guarded, 2 + teachingSkill.resources.length);
    assert.equal(h.storageCalls(), 0);
  } finally { await h.close(); }
});

test('skill import rejects unknown cursors and URIs, traversal and guarded reads', async () => {
  let blocked = false;
  const h = await connect(async () => { if (blocked) throw new Error('Import access blocked'); });
  try {
    await assert.rejects(h.client.request({ method: 'skills/list', params: { cursor: 'unknown' } }, catalogSchema),
      (error: unknown) => error instanceof McpError && error.code === ErrorCode.InvalidParams);
    for (const uri of ['skill://studywam/missing/SKILL.md', `${teachingSkill.uri}/../secret`, 'file:///etc/passwd', 'https://example.com/skill']) {
      await assert.rejects(h.client.request({ method: 'skills/get', params: { uri } }, skillSchema));
      await assert.rejects(h.client.readResource({ uri }));
    }
    blocked = true;
    await assert.rejects(h.client.request({ method: 'skills/list', params: {} }, catalogSchema));
    await assert.rejects(h.client.request({ method: 'skills/get', params: { uri: teachingSkill.uri } }, skillSchema));
    await assert.rejects(h.client.readResource({ uri: teachingSkill.uri }));
    assert.equal(h.storageCalls(), 0);
  } finally { await h.close(); }
});

test('all eleven tools expose human titles and documented parameters in both locale metadata paths, preserving scopes and hints', async () => {
  for (const locale of ['zh', 'en'] as const) {
    const h = await connect(undefined, locale);
    try {
      const list = await h.client.listTools(); assert.equal(list.tools.length, 11);
      // The standard SDK drops OpenAI's top-level auth extension when parsing.
      const wire = await h.client.request({ method: 'tools/list', params: {} }, z.object({
        tools: z.array(z.object({ name: z.string(), securitySchemes: z.unknown() })),
      }));
      for (const tool of list.tools) {
        assert.ok(tool.title); assert.notEqual(tool.title, tool.name);
        assert.equal(/[\u3400-\u9fff]/.test(tool.title!), locale === 'zh');
        const write = ['start_learning_session', 'append_learning_turn'].includes(tool.name);
        assert.deepEqual(tool.annotations, { readOnlyHint: !write, destructiveHint: false, openWorldHint: false, idempotentHint: true });
        const securitySchemes = wire.tools.find(item => item.name === tool.name)!.securitySchemes;
        assert.deepEqual(securitySchemes, [{ type: 'oauth2', scopes: [write ? 'study:write' : 'study:read'] }]);
        assert.deepEqual(tool._meta?.securitySchemes, securitySchemes);
        const properties = tool.inputSchema.properties as Record<string, { description?: string }>;
        for (const property of Object.values(properties)) assert.ok(property.description?.trim(), `${tool.name} has an undocumented parameter`);
        if (write) assert.deepEqual(tool._meta?.['openai/fileParams'], ['images']);
      }
      const denied = await h.client.callTool({ name: 'start_learning_session', arguments: {
        operationId: 'metadata_scope_001', title: 'Example', subject: 'math', userText: 'x + 2 = 5', assistantText: 'What should we subtract?',
      } });
      assert.equal(denied.isError, true); assert.ok(denied._meta?.['mcp/www_authenticate']);
      assert.equal(h.storageCalls(), 0);
    } finally { await h.close(); }
  }
});
