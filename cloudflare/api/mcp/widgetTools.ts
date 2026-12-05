import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListResourcesRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { MCP_WIDGET_URI, MCP_WIDGET_MIME, type WidgetToolResult } from '../../../shared/mcpWidgets.ts';
import { copyFor, type Locale } from '../../../shared/i18n.ts';
import { mcpWidgetText } from '../../../shared/copy/mcpWidgets.ts';
import { teachingResources } from './skills.generated.ts';
import { widgetSchemas, widgetOutputSchemas, widgetOutputSchema, type LearningWidgetService, type WidgetToolName } from './widgets.ts';
import { reject } from '../feature-http.ts';

export interface WidgetAccess {
  service: LearningWidgetService;
  loadHtml: () => Promise<string>;
  isEnabled: () => boolean;
  canGrade: () => boolean;
  beforeWrite: () => Promise<void>;
}
export type WidgetDescriptor = {
  name: string; title: string; description: string; inputSchema: { type: 'object'; [key: string]: unknown };
  outputSchema?: { [key: string]: unknown };
  annotations: Record<string, boolean>; securitySchemes: { type: string; scopes: string[] }[]; _meta: Record<string, unknown>;
};

/** One portable resource and app-only mutation tools; flags are checked on cached calls too. */
export function registerWidgetTools(server: McpServer, access: WidgetAccess, scopes: string[], locale: Locale,
  beforeCall: () => Promise<void>, descriptors: WidgetDescriptor[], availability: Map<string, () => boolean>): void {
  const copy = copyFor(mcpWidgetText, locale);
  if (access.isEnabled()) server.server.registerCapabilities({ extensions: { 'io.modelcontextprotocol/ui': {} } });
  const assertOpen = () => { if (!access.isEnabled()) reject(403, 'mcp_widgets_disabled', copy.disabled); };
  const tool = (name: WidgetToolName, write: boolean, run: (args: unknown) => Promise<WidgetToolResult>) => {
    const available = () => access.isEnabled() && scopes.includes('study:read') && (!write || access.canGrade());
    const securitySchemes = [{ type: 'oauth2', scopes: write ? ['study:read', 'study:write'] : ['study:read'] }];
    const meta = { securitySchemes, ui: { ...(write ? {} : { resourceUri: MCP_WIDGET_URI }), visibility: write ? ['app'] : ['model', 'app'] },
      'openai/widgetAccessible': true, ...(write ? { 'openai/visibility': 'private' } : { 'openai/outputTemplate': MCP_WIDGET_URI }) };
    const annotations = { readOnlyHint: !write, destructiveHint: name === 'grade_review_card', openWorldHint: false, idempotentHint: name !== 'prepare_review_grade' };
    const outputSchema = widgetOutputSchema(name);
    descriptors.push({ name, title: copy.titles[name], description: copy.descriptions[name],
      inputSchema: { ...z.toJSONSchema(widgetSchemas[name], { io: 'input' }), type: 'object' }, outputSchema, annotations, securitySchemes, _meta: meta });
    availability.set(name, available);
    server.registerTool(name, { title: copy.titles[name], description: copy.descriptions[name], inputSchema: widgetSchemas[name], outputSchema: widgetOutputSchemas[name], annotations, _meta: meta }, async (args: unknown) => {
      try {
        assertOpen();
        if (!available()) reject(403, 'learning_writes_disabled', copy.readOnly);
        await beforeCall();
        assertOpen();
        if (write) { await access.beforeWrite(); if (!available()) reject(403, 'learning_writes_disabled', copy.readOnly); }
        const result = await run(args);
        widgetOutputSchemas[name].parse(result.structuredContent);
        // Concrete MCP content shape; frontend result typing deliberately accepts only text here.
        return { ...result, content: (result.content || []).map(item => ({ type: 'text' as const, text: item.text || '' })) };
      } catch (error) {
        const reason = (error as { reason?: string }).reason || 'review_storage_unavailable';
        return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ status: 'not_confirmed', reason,
          retry: reason === 'mcp_widgets_disabled' ? copy.disabled : copy.unavailable }) }] };
      }
    });
  };
  tool('show_review_card', false, args => access.service.showCard(args, access.canGrade()));
  tool('show_solution_nodes', false, args => access.service.showNodes(args));
  tool('prepare_review_grade', true, args => access.service.prepare(args));
  tool('grade_review_card', true, args => access.service.grade(args));

  const resource = { uri: MCP_WIDGET_URI, name: 'studywam-review', mimeType: MCP_WIDGET_MIME };
  server.registerResource(resource.name, resource.uri, { mimeType: resource.mimeType }, async uri => {
    assertOpen();
    if (!scopes.includes('study:read')) reject(403, 'insufficient_scope', copy.readOnly);
    await beforeCall(); assertOpen();
    return { contents: [{ uri: uri.href, mimeType: resource.mimeType, text: await access.loadHtml(),
      _meta: { ui: { csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: false },
        'openai/widgetCSP': { connect_domains: [], resource_domains: [] }, 'openai/widgetPrefersBorder': false } }] };
  });
  // Teaching resources stay identical; the new UI resource disappears immediately on closure.
  server.server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [
    ...teachingResources.map(item => ({ uri: item.uri, name: item.uri, mimeType: 'text/plain' })),
    ...(access.isEnabled() && scopes.includes('study:read') ? [resource] : []),
  ] }));
}
