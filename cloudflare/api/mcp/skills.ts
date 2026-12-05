import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError, RequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { teachingResources, teachingSkill } from './skills.generated.ts';

const listSchema = RequestSchema.extend({
  method: z.literal('skills/list'),
  params: z.object({ cursor: z.string().optional() }).passthrough().optional(),
});
const getSchema = RequestSchema.extend({
  method: z.literal('skills/get'),
  params: z.object({ uri: z.string() }).passthrough(),
});

/** OpenAI supports this static subset of the draft SEP-2640 at submission time. */
export function registerTeachingSkills(server: McpServer, beforeRead: () => Promise<void>): void {
  server.server.registerCapabilities({ extensions: { 'io.modelcontextprotocol/skills': {} } });
  server.server.setRequestHandler(listSchema, async request => {
    await beforeRead();
    // The bounded one-skill catalog fits one page; no continuation cursor exists.
    if (request.params?.cursor !== undefined) throw new McpError(ErrorCode.InvalidParams, 'Unknown skill cursor');
    return { skills: [teachingSkill] };
  });
  server.server.setRequestHandler(getSchema, async request => {
    await beforeRead();
    if (request.params.uri !== teachingSkill.uri) throw new McpError(ErrorCode.InvalidParams, 'Unknown skill URI');
    return { skill: teachingSkill };
  });
  for (const resource of teachingResources) {
    server.registerResource(resource.uri, resource.uri, { mimeType: 'text/plain' }, async uri => {
      await beforeRead();
      return { contents: [{ uri: uri.href, mimeType: 'text/plain', text: resource.text }] };
    });
  }
}
