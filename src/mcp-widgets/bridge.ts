/** MCP Apps 2026-01-26 wire transport, shared by ChatGPT and compatible MCP hosts. */
export const MCP_APPS_PROTOCOL = '2026-01-26';

export type WidgetHostContext = {
  theme?: 'light' | 'dark';
  locale?: string;
  timeZone?: string;
  containerDimensions?: { width?: number; maxWidth?: number; height?: number; maxHeight?: number };
};
export type WidgetBridgeSnapshot = {
  status: 'connecting' | 'ready' | 'unavailable';
  canCallTools: boolean;
  hostContext: WidgetHostContext;
  result?: unknown;
};
export interface WidgetBridge {
  getSnapshot(): WidgetBridgeSnapshot;
  subscribe(listener: () => void): () => void;
  initialize(): Promise<void>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  notifySize(width: number, height: number): void;
  dispose(): void;
}
type RpcObject = Record<string, unknown>;
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number };
type OpenAiGlobals = {
  toolOutput?: unknown;
  toolResponseMetadata?: unknown;
  theme?: string;
  locale?: string;
};
type OpenAiRuntime = OpenAiGlobals & { callTool?: (name: string, args: Record<string, unknown>) => Promise<unknown> };

function object(value: unknown): RpcObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RpcObject : null;
}

function context(value: unknown): WidgetHostContext {
  const input = object(value);
  if (!input) return {};
  const next: WidgetHostContext = {};
  if (input.theme === 'light' || input.theme === 'dark') next.theme = input.theme;
  if (typeof input.locale === 'string' && input.locale.length <= 80) next.locale = input.locale;
  if (typeof input.timeZone === 'string' && input.timeZone.length <= 80) next.timeZone = input.timeZone;
  const dimensions = object(input.containerDimensions);
  if (dimensions) {
    next.containerDimensions = {};
    for (const key of ['width', 'maxWidth', 'height', 'maxHeight'] as const) {
      const value = dimensions[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) next.containerDimensions[key] = value;
    }
  }
  return next;
}

/** No message or client-side click marker is treated as server authorization. */
export class McpAppsBridge implements WidgetBridge {
  private snapshot: WidgetBridgeSnapshot = { status: 'connecting', canCallTools: false, hostContext: {} };
  private readonly listeners = new Set<() => void>();
  private readonly pending = new Map<string, Pending>();
  private readonly runtime: Window;
  private readonly timeoutMs: number;
  private readonly nonce: string;
  private sequence = 0;
  private origin: string | null = null;
  private initialized = false;
  private disposed = false;
  private mode: 'mcp' | 'openai' = 'mcp';
  private initialization: Promise<void> | undefined;
  private lastSize = '';

  constructor(runtime: Window = window, timeoutMs = 8_000) {
    this.runtime = runtime;
    this.timeoutMs = timeoutMs;
    this.nonce = runtime.crypto.randomUUID();
    this.runtime.addEventListener('message', this.onMessage);
  }

  getSnapshot = (): WidgetBridgeSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  private publish(patch: Partial<WidgetBridgeSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach(listener => listener());
  }
  private post(payload: RpcObject): void {
    if (this.disposed) return;
    // The first handshake has no known sandbox origin. Pin it only after the matching response.
    this.runtime.parent.postMessage(payload, this.origin && this.origin !== 'null' ? this.origin : '*');
  }
  private request(method: string, params: RpcObject): Promise<unknown> {
    if (this.disposed) return Promise.reject(new Error('bridge_disposed'));
    const id = `${this.nonce}:${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = this.runtime.setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('bridge_timeout'));
      }, method === 'ui/initialize' ? Math.min(this.timeoutMs, 2_000) : this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.post({ jsonrpc: '2.0', id, method, params });
    });
  }

  initialize = (): Promise<void> => {
    if (!this.initialization) this.initialization = this.connect();
    return this.initialization;
  };
  private async connect(): Promise<void> {
    if (this.disposed) return;
    try {
      if (this.runtime.parent === this.runtime) throw new Error('no_parent_host');
      const response = object(await this.request('ui/initialize', {
        protocolVersion: MCP_APPS_PROTOCOL,
        appInfo: { name: 'StudyWAM review', version: '1.0.0' },
        appCapabilities: { availableDisplayModes: ['inline'] },
      }));
      if (this.disposed) return;
      if (response?.protocolVersion !== MCP_APPS_PROTOCOL) throw new Error('unsupported_ui_protocol');
      const capabilities = object(response.hostCapabilities);
      this.initialized = true;
      this.publish({ status: 'ready', canCallTools: Boolean(object(capabilities?.serverTools)), hostContext: context(response.hostContext) });
      this.post({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
    } catch {
      if (this.disposed) return;
      // Legacy Apps SDK runtime is optional; never assume its globals exist on other hosts.
      const openai = this.openai();
      if (openai && (typeof openai.callTool === 'function' || openai.toolOutput !== undefined)) {
        this.mode = 'openai';
        this.initialized = true;
        this.runtime.addEventListener('openai:set_globals', this.onOpenAiGlobals);
        this.applyOpenAi(openai);
      } else this.publish({ status: 'unavailable', canCallTools: false });
    }
  }
  private openai(): OpenAiRuntime | undefined {
    return (this.runtime as Window & { openai?: OpenAiRuntime }).openai;
  }
  private applyOpenAi(globals: OpenAiGlobals): void {
    const runtime = this.openai();
    this.publish({
      status: 'ready',
      canCallTools: typeof runtime?.callTool === 'function',
      hostContext: { ...this.snapshot.hostContext, ...context(globals) },
      ...(globals.toolOutput !== undefined ? { result: {
        structuredContent: globals.toolOutput,
        _meta: globals.toolResponseMetadata ?? runtime?.toolResponseMetadata,
      } } : {}),
    });
  }
  private onOpenAiGlobals = (event: Event): void => {
    const detail = object((event as CustomEvent).detail);
    const globals = object(detail?.globals);
    if (globals && this.mode === 'openai') this.applyOpenAi(globals);
  };
  private onMessage = (event: MessageEvent): void => {
    if (this.disposed || this.mode !== 'mcp' || event.source !== this.runtime.parent) return;
    if (this.origin !== null && event.origin !== this.origin) return;
    const message = object(event.data);
    if (!message || message.jsonrpc !== '2.0') return;
    if (typeof message.id === 'string') {
      const pending = this.pending.get(message.id);
      if (pending && ('result' in message || 'error' in message)) {
        if (this.origin === null) this.origin = event.origin;
        this.runtime.clearTimeout(pending.timer);
        this.pending.delete(message.id);
        if ('error' in message) pending.reject(new Error('host_request_failed'));
        else pending.resolve(message.result);
        return;
      }
    }
    if (!this.initialized) return;
    if (message.method === 'ui/notifications/tool-result' && object(message.params)) this.publish({ result: message.params });
    else if (message.method === 'ui/notifications/host-context-changed') {
      const update = context(message.params);
      this.publish({ hostContext: { ...this.snapshot.hostContext, ...update,
        ...(update.containerDimensions ? { containerDimensions: { ...this.snapshot.hostContext.containerDimensions, ...update.containerDimensions } } : {}),
      } });
    } else if (message.method === 'ui/resource-teardown' && (typeof message.id === 'string' || typeof message.id === 'number')) {
      this.post({ jsonrpc: '2.0', id: message.id, result: {} });
      this.dispose();
    } else if (message.method === 'ping' && (typeof message.id === 'string' || typeof message.id === 'number')) {
      this.post({ jsonrpc: '2.0', id: message.id, result: {} });
    }
  };

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.initialized || !this.snapshot.canCallTools || this.disposed) throw new Error('tool_calls_unavailable');
    if (this.mode === 'openai') {
      const call = this.openai()?.callTool;
      if (!call) throw new Error('tool_calls_unavailable');
      // The legacy runtime owns its own RPC lifecycle. Bound waiting without retrying writes.
      return new Promise((resolve, reject) => {
        const id = `${this.nonce}:${++this.sequence}`;
        const timer = this.runtime.setTimeout(() => { this.pending.delete(id); reject(new Error('bridge_timeout')); }, this.timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        Promise.resolve().then(() => call.call(this.openai(), name, args)).then(result => {
          const pending = this.pending.get(id);
          if (!pending) return;
          this.runtime.clearTimeout(pending.timer); this.pending.delete(id); pending.resolve(result);
        }, () => {
          const pending = this.pending.get(id);
          if (!pending) return;
          this.runtime.clearTimeout(pending.timer); this.pending.delete(id); pending.reject(new Error('host_request_failed'));
        });
      });
    }
    return this.request('tools/call', { name, arguments: args });
  }
  notifySize(width: number, height: number): void {
    if (!this.initialized || this.disposed || this.mode !== 'mcp') return;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const size = `${Math.ceil(width)}:${Math.ceil(height)}`;
    if (size === this.lastSize) return;
    this.lastSize = size;
    this.post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: Math.ceil(width), height: Math.ceil(height) } });
  }
  dispose(): void {
    if (this.disposed) return;
    this.initialized = false;
    this.publish({ status: 'unavailable', canCallTools: false });
    this.disposed = true;
    this.runtime.removeEventListener('message', this.onMessage);
    this.runtime.removeEventListener('openai:set_globals', this.onOpenAiGlobals);
    for (const pending of this.pending.values()) {
      this.runtime.clearTimeout(pending.timer);
      pending.reject(new Error('bridge_disposed'));
    }
    this.pending.clear(); this.listeners.clear();
  }
}
