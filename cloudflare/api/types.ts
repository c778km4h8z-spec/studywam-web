export interface CloudflareAssetBinding {
  fetch(request: Request): Promise<Response>;
}

export type AsyncJobMessage =
  | { family: "memory_review"; ownerId: string; conversationId: string; token: string }
  | { family: "study_reply"; jobId: string; roomNotification?: import("./multiplayer/roomAiNotification.ts").RoomAiNotificationTarget }
  | { family: "batch_check"; jobId: string }
  | { family: "notebook_material_recognition"; jobId: string }
  | { family: "practice_generation"; jobId?: string; replacementId?: string }
  | { family: "card_generation"; jobId?: string; replacementId?: string }
  /** One step of a teammate round the server runs (docs/MULTIPLAYER_PLAN.md, B3). */
  | { family: "teammate_round"; ownerId: string; roundId: string }
  /** Rebuild one conversation's history search rows after a failed index write (docs/DSBOT_026_ADOPTION_PLAN.md R2). */
  | { family: "history_reindex"; userId: string; conversationId: string; revision: number };

export interface CloudflareQueueBinding {
  send(message: AsyncJobMessage, options?: { delaySeconds?: number }): Promise<void>;
}

export interface CloudflareQueueMessage<T = unknown> {
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

export interface CloudflareQueueBatch<T = unknown> {
  readonly queue?: string;
  readonly messages: readonly CloudflareQueueMessage<T>[];
}

export interface CloudflareR2Object {
  body: ReadableStream;
  httpMetadata?: {
    contentType?: string;
    contentLanguage?: string;
    contentDisposition?: string;
    contentEncoding?: string;
    cacheControl?: string;
    cacheExpiry?: Date;
  };
  customMetadata?: Record<string, string>;
  etag?: string;
  size?: number;
  checksums?: { sha256?: ArrayBuffer };
}

export interface CloudflareR2BucketBinding {
  get(key: string): Promise<CloudflareR2Object | null>;
  head(key: string): Promise<CloudflareR2Object | null>;
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | Blob | ReadableStream | string,
    options?: {
      httpMetadata?: CloudflareR2Object["httpMetadata"];
      customMetadata?: Record<string, string>;
      sha256?: string;
      /** Conditional write: resolves to null when the stored object's etag no longer matches. */
      onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string };
    },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    limit?: number;
    cursor?: string;
  }): Promise<{
    objects: Array<{ key: string; size?: number; etag?: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

/** The parts of a Durable Object namespace the Worker uses (no Workers type package in this repo). */
export interface DurableObjectStubLike { fetch(input: Request | string, init?: RequestInit): Promise<Response> }
export interface DurableObjectNamespaceLike { idFromName(name: string): unknown; get(id: unknown): DurableObjectStubLike }

/** The slice of the D1 binding the study stores use (also implemented over node:sqlite in tests). */
export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[]; meta?: { changes?: number } }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<{ meta?: { changes?: number } }>;
}
export interface D1DatabaseLike {
  prepare(sql: string): D1PreparedStatementLike;
  /** One transaction: all statements apply or none do. */
  batch<T = Record<string, unknown>>(statements: D1PreparedStatementLike[]): Promise<Array<{ results: T[]; meta?: { changes?: number } }>>;
}

/** Minimal Workers AI universal gateway contract (workerd AiGateway.run). */
export interface AiGatewayBinding {
  gateway(id: string): {
    run(request: {
      provider: string;
      endpoint: string;
      headers: Record<string, string>;
      query: unknown;
    }, options?: { signal?: AbortSignal; gateway?: { skipCache?: boolean; retries?: { maxAttempts?: 1 } } }): Promise<Response>;
  };
}

export interface CloudflareEnv {
  STUDY_ANNOTATION_MARKS_ENABLED?: string;
  /** P6 老师等待时的实时状态句（推理摘要）。"1" 才打开，默认关。 */
  STUDY_LIVE_STATUS_ENABLED?: string;
  AI?: AiGatewayBinding;
  AI_GATEWAY_ENABLED?: string;
  AI_GATEWAY_ID?: string;
  /** D1 database for study data (docs/D1_MIGRATION_PLAN.md); not bound in wrangler.jsonc until the user approves. */
  STUDY_DB?: D1DatabaseLike;
  /** Which store serves learning memories: supabase (default) | readonly | d1. */
  LEARNING_MEMORY_STORE?: string;
  /** "true": index synced conversations in STUDY_DB and give the teacher history_search (docs/TEACHER_HISTORY_PLAN.md). */
  HISTORY_SEARCH_ENABLED?: string;
  /** "true": serve the student profile, exams and study tasks from STUDY_DB (docs/STUDENT_ECOSYSTEM_PLAN.md S2, d1/0015). */
  STUDENT_PLAN_ENABLED?: string;
  /** S8: exact true, disabled by default; requires migration 0016. */
  MEMORY_REVIEW_ENABLED?: string;
  MEMORY_REVIEW_MODEL?: string;
  /** F22 Notion 连接：exact "true" 才开启，默认关；需要迁移 d1/0017 和 NOTION_TOKEN_KEY（docs/NOTION_MCP_PLAN.md）。 */
  NOTION_MCP_ENABLED?: string;
  /** Notion 令牌的 AES-GCM 密钥：32 字节 base64，Worker secret；不得写进源码或 wrangler.jsonc。 */
  NOTION_TOKEN_KEY?: string;
  OPENROUTER_API_KEY?: string;
  /** Which store serves cloud backup rows: supabase (default) | readonly | d1; anything else fails closed (503). */
  STUDY_RECORDS_STORE?: string;
  /** One Durable Object per multiplayer room (docs/MULTIPLAYER_PLAN.md, batch 3). */
  MULTIPLAYER_ROOMS?: DurableObjectNamespaceLike;
  AUTH_LOCAL_JWT?: string;
  STUDY_ADMISSION_RPC?: string;
  STUDY_MCP_ENABLED?: string;
  /** F12 UI resources/tools are opt-in; unset and malformed values remain closed. */
  STUDY_MCP_WIDGETS_ENABLED?: string;
  /** New learning writes only: unset/off closes; allowlist pilots; all opens explicitly. */
  STUDY_MCP_LEARNING_WRITES_MODE?: string;
  /** JSON array of authenticated account UUIDs for allowlist mode; omit for all. */
  STUDY_MCP_LEARNING_WRITES_USER_IDS?: string;
  STUDY_MCP_ORIGIN?: string;
  STUDY_MCP_CLIENT_ID?: string;
  STUDY_MCP_REDIRECT_URIS?: string;
  /** F12：Claude 自定义连接器使用的预注册公共客户端（在连接器高级设置里填写的 Client ID）。 */
  STUDY_MCP_CLAUDE_CLIENT_ID?: string;
  STUDY_MCP_CLAUDE_REDIRECT_URIS?: string;
  /** Comma-separated account IDs or emails allowed to keep a non-expiring MCP refresh token. */
  STUDY_MCP_PERSISTENT_USER_IDS?: string;
  STUDY_MCP_PERSISTENT_USER_EMAILS?: string;
  ASSETS: CloudflareAssetBinding;
  /** Public project URL; the browser already receives the same URL. */
  SUPABASE_URL?: string;
  /** Candidate-only secret; never place its value in source or wrangler.jsonc. */
  SUPABASE_SECRET_KEY?: string;
  /** Compatibility name used by the existing Netlify environment. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** Local-only flags retained for parity with the existing dev handler. */
  UNLIMITED_MODE?: string;
  CONTEXT?: string;
  /** Opt-in content-free P5 diagnostics; not an execution or billing flag. */
  STUDY_TIMING_ENABLED?: string;
  /** 学习记忆总开关（"1" 打开）；关闭时只对 LEARNING_MEMORY_ALLOWLIST 里的账号开放。 */
  LEARNING_MEMORY_ENABLED?: string;
  /** Opt-in diagram instructions and validation for teaching replies (exact "true"). */
  DIAGRAM_ENABLED?: string;
  /** Opt-in search; unset/off preserves the current answer path. */
  WEB_SEARCH_ENABLED?: string;
  CONVERSATION_SEARCH_METADATA_ENABLED?: string;
  /** Secret, never exposed to browser/settings responses. */
  BRAVE_SEARCH_API_KEY?: string;
  /** Search provider: unset or "deepseek" (uses DEEPSEEK_API_KEY), or "brave" (uses BRAVE_SEARCH_API_KEY). */
  WEB_SEARCH_PROVIDER?: string;
  /** F11 opt-in; unset/false leaves old notebook and conversation paths intact. */
  NOTEBOOK_STUDY_ENABLED?: string;
  /** 逗号或空白分隔的用户 ID，开关关闭时也可使用学习记忆。 */
  LEARNING_MEMORY_ALLOWLIST?: string;
  SUPPORT_EMAIL?: string;
  DEEPSEEK_API_KEY?: string;
  /** TypeSafe secret for the optional batch-check Jev first pass. Never commit a value. */
  TYPESAFE_API_KEY?: string;
  /** "true" or "1" turns on Jev. Unset and every other value keep the deepseek path. */
  JEV_BATCH_CHECK_ENABLED?: string;
  /** Optional correct-probability cutoff in (0.5, 1]. Invalid values use 0.85. */
  JEV_BATCH_CHECK_THRESHOLD?: string;
  /** Historical queued batch jobs may still reference Qwen model IDs. */
  QWEN_API_KEY?: string;
  DASHSCOPE_API_KEY?: string;
  QWEN_API_BASE_URL?: string;
  QWEN_MODEL?: string;
  PAYMENT_TOKEN_SECRET?: string;
  PAYMENT_AMOUNT_CENTS?: string;
  PAYMENT_MAINTENANCE_BATCH_SIZE?: string;
  PAYMENT_OPERATION_RETENTION_DAYS?: string;
  /** 监听式支付（vmq 协议兼容）的共享密钥。只通过 wrangler secret 设置，绝不进代码与 wrangler.jsonc。*/
  LISTEN_PAYMENT_KEY?: string;
  LISTEN_PAYMENT_KEY_PREVIOUS?: string;
  LISTEN_PAYMENT_ACTIVATION_HOURLY_CAP?: string;
  /** Cloudflare Queue transport for durable Supabase-backed async jobs. */
  STUDY_JOBS?: CloudflareQueueBinding;
  /** Candidate-only private R2 bucket for wrong-book image objects. */
  R2_WRONG_BOOK_IMAGES?: CloudflareR2BucketBinding;
  R2_CONVERSATIONS?: CloudflareR2BucketBinding;
  R2_NOTEBOOK_MATERIALS?: CloudflareR2BucketBinding;
  STUDY_IMAGE_REUSE_ENABLED?: string;
  STUDY_IMAGE_STREAM_ENABLED?: string;
  /** Default off: admit ordinary durable jobs for direct HTTP execution with Queue backup. */
  STUDY_DURABLE_STREAM_ENABLED?: string;
  /** Default off: teammate/teacher round replies are durable_stream tasks the open chat streams token by token. */
  STUDY_TEAMMATE_STREAM_ENABLED?: string;
  /** Candidate-only private R2 bucket for payment proof objects. */
  R2_PAYMENT_PROOFS?: CloudflareR2BucketBinding;
}

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";

export interface ApiRoute {
  readonly name: string;
  readonly methods: readonly HttpMethod[];
  readonly migration: "not_migrated" | "migrated";
  readonly migratedActions?: readonly string[];
  readonly handler?: ApiHandler;
}

export type ApiHandler = (
  request: Request,
  env: CloudflareEnv,
  context?: { waitUntil(promise: Promise<unknown>): void },
) => Response | Promise<Response>;
