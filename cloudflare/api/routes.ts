import { handleAnnotationLearningRequest } from "./annotationLearning/handler.ts";
import { handleMaxGiftRequest } from "./handlers/max-gift.ts";
import { handleAskClaudeRequest } from "./handlers/ask-claude.ts";
import { handleMaxLearningInsightsRequest } from "./handlers/max-learning-insights.ts";
import { handleContextSummaryRequest } from "./handlers/context-summary.ts";
import { handleSideChatRequest } from "./handlers/side-chat.ts";
import { handleMemoryReviewRequest } from "./handlers/memory-review.ts";
import { handleWrongBookImageRequest } from "./handlers/wrong-book-images.ts";
import { handleCloudBackupRequest } from "./handlers/cloud-backup.ts";
import { handleConversationRequest } from "./handlers/conversations.ts";
import { handleTeammateRoundRequest } from "./handlers/teammate-rounds.ts";
import { handleMultiplayerRoomRequest } from "./handlers/multiplayer-rooms.ts";
import { handleAccountStatusRequest } from "./handlers/account-status.ts";
import type { ApiRoute, HttpMethod } from "./types.ts";
import { handleCheckUsageRequest } from "./handlers/check-usage.ts";
import { handleCommunityRequest } from "./handlers/community.ts";
import {
  handleBatchCheckStatus,
  handleBatchCheckSubmit,
  handleCardGeneration,
  handlePracticeGeneration,
  handleQueueOnlyEndpoint,
  handleStudyReplyStatus,
  handleStudyReplyCancel,
  handleStudyReplySubmit,
  handleStudyReplyStream,
} from "./handlers/async-jobs.ts";
import {
  handleAppSettingsRequest,
  handleManualPaymentRequest,
} from "./handlers/billing-admin.ts";
import { handlePaymentProofRequest } from "./handlers/payment-proof.ts";
import { handleLearningMemoryRequest } from "./handlers/learning-memory.ts";
import { handleStudentPlanRequest } from "./handlers/student-plan.ts";
import { handleNotebookStudySettingsRequest } from "./notebookStudy/settings.ts";
import { handleNotebookMaterialRequest } from "./notebookStudy/materials.ts";
import { handleNotebookMaterialRecognitionRequest } from "./notebookStudy/recognition.ts";

export const API_PREFIX = "/api";
export const LEGACY_FUNCTION_PREFIX = "/.netlify/functions";

const POST: readonly HttpMethod[] = ["POST"];
const GET: readonly HttpMethod[] = ["GET"];
const GET_OR_POST: readonly HttpMethod[] = ["GET", "POST"];
const WRONG_BOOK_IMAGE_METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT"];

/**
 * Registry of the current Netlify-compatible HTTP entrypoints. Each route is
 * backed by a native Worker handler or a TypeScript adapter that preserves the
 * existing request, auth, billing, and response contracts. Queue-only worker
 * paths remain intentionally unreachable over public HTTP.
 */
export const API_ROUTES: readonly ApiRoute[] = [
  { name: "annotation-learning", methods: POST, migration: "migrated", handler: handleAnnotationLearningRequest },
  { name: "notebook-material-recognition", methods: ["POST", "PUT"], migration: "migrated", handler: handleNotebookMaterialRecognitionRequest },
  { name: "notebook-materials", methods: ["GET", "POST", "PUT"], migration: "migrated", handler: handleNotebookMaterialRequest },
  { name: "max-gift", methods: POST, migration: "migrated", handler: handleMaxGiftRequest },
  { name: "study-reply-stream", methods: GET, migration: "migrated", handler: handleStudyReplyStream },
  { name: "conversations", methods: ["GET", "POST", "PUT"], migration: "migrated", handler: handleConversationRequest },
  { name: "account-status", methods: POST, migration: "migrated", migratedActions: ["status", "export", "exportCards", "exportMemories", "delete"], handler: handleAccountStatusRequest },
  { name: "app-settings", methods: POST, migration: "migrated", migratedActions: ["getAdminState", "setProductMode"], handler: handleAppSettingsRequest },
  { name: "ask-claude", methods: POST, migration: "migrated", handler: handleAskClaudeRequest },
  { name: "batch-check-status", methods: GET_OR_POST, migration: "migrated", handler: handleBatchCheckStatus },
  { name: "batch-check-submit", methods: POST, migration: "migrated", handler: handleBatchCheckSubmit },
  { name: "batch-check-worker-background", methods: POST, migration: "migrated", handler: handleQueueOnlyEndpoint },
  { name: "card-generation", methods: POST, migration: "migrated", handler: handleCardGeneration },
  { name: "card-generation-worker-background", methods: POST, migration: "migrated", handler: handleQueueOnlyEndpoint },
  {
    name: "check-usage",
    methods: POST,
    migration: "migrated",
    migratedActions: ["peek", "consume"],
    handler: handleCheckUsageRequest,
  },
  { name: "cloud-backup", methods: POST, migration: "migrated", migratedActions: ["status", "push", "pull"], handler: handleCloudBackupRequest },
  {
    name: "community",
    methods: POST,
    migration: "migrated",
    migratedActions: ["mine", "submit", "inbox", "resolve", "lookup", "grantCredits", "grantPlan", "restrict"],
    handler: handleCommunityRequest,
  },
  { name: "manual-payment", methods: POST, migration: "migrated", migratedActions: ["submitPayment", "getAdminStatus", "attachProof", "finalizePaymentSubmission", "getMyOrder", "getMyOrders", "getStatus", "cancelOrder", "redeemClaim", "activate", "listOrders", "getProof", "approve", "reject", "resetClaim"], handler: handleManualPaymentRequest },
  { name: "manual-payment-proof", methods: ["GET"], migration: "migrated", handler: handlePaymentProofRequest },
  // 监听式支付（vmq 协议兼容）：/api/listen-payment/* 与 /appPush、/appHeart
  // （含 /index/index/* 兼容路径）都在 worker.ts 入口直接分流，不走注册表
  // （注册表只支持单段路由名）。
  { name: "memory", methods: POST, migration: "migrated", migratedActions: ["list", "add", "update", "delete", "undo", "clearAll", "import"], handler: handleLearningMemoryRequest },
  { name: "student-plan", methods: POST, migration: "migrated", migratedActions: ["get", "saveProfile", "addExam", "updateExam", "deleteExam", "addTasks", "updateTask", "deleteTask"], handler: handleStudentPlanRequest },
  { name: "notebook-study", methods: POST, migration: "migrated", migratedActions: ["get", "put"], handler: handleNotebookStudySettingsRequest },
  { name: "context-summary", methods: POST, migration: "migrated", handler: handleContextSummaryRequest },
  { name: "side-chat", methods: POST, migration: "migrated", handler: handleSideChatRequest },
  { name: "memory-review", methods: POST, migration: "migrated", migratedActions: ["list", "answer", "usage"], handler: handleMemoryReviewRequest },
  { name: "teammate-rounds", methods: ["GET", "POST", "DELETE"], migration: "migrated", handler: handleTeammateRoundRequest },
  { name: "multiplayer-rooms", methods: GET_OR_POST, migration: "migrated", handler: handleMultiplayerRoomRequest },
  { name: "max-learning-insights", methods: POST, migration: "migrated", migratedActions: ["weak_knowledge", "long_term_report", "batch_wrong_book", "review_plan"], handler: handleMaxLearningInsightsRequest },
  { name: "practice-generation", methods: POST, migration: "migrated", handler: handlePracticeGeneration },
  { name: "practice-generation-worker-background", methods: POST, migration: "migrated", handler: handleQueueOnlyEndpoint },
  { name: "study-reply-status", methods: GET, migration: "migrated", handler: handleStudyReplyStatus },
  { name: "study-reply-submit", methods: POST, migration: "migrated", handler: handleStudyReplySubmit },
  { name: "study-reply-cancel", methods: POST, migration: "migrated", handler: handleStudyReplyCancel },
  { name: "study-reply-worker-background", methods: POST, migration: "migrated", handler: handleQueueOnlyEndpoint },
  { name: "wrong-book-images", methods: WRONG_BOOK_IMAGE_METHODS, migration: "migrated", migratedActions: ["upload", "download", "deleteEntry"], handler: handleWrongBookImageRequest },
];

const ROUTES_BY_NAME = new Map(API_ROUTES.map((route) => [route.name, route]));
const API_PREFIXES = [API_PREFIX, LEGACY_FUNCTION_PREFIX] as const;

export type ApiNamespace = "api" | "legacy";

export interface ApiRouteMatch {
  readonly namespace: ApiNamespace;
  readonly route: ApiRoute;
}

function isNamespacePath(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function isApiPath(pathname: string): boolean {
  return API_PREFIXES.some((prefix) => isNamespacePath(pathname, prefix));
}

function routeNameFromPath(pathname: string, prefix: string): string | null {
  if (!pathname.startsWith(`${prefix}/`)) return null;
  const name = pathname.slice(prefix.length + 1);
  if (!name || name.includes("/")) return null;
  return name;
}

export function matchApiRoute(pathname: string): ApiRouteMatch | null {
  const namespaces: readonly [ApiNamespace, string][] = [
    ["api", API_PREFIX],
    ["legacy", LEGACY_FUNCTION_PREFIX],
  ];
  for (const [namespace, prefix] of namespaces) {
    if (!isNamespacePath(pathname, prefix)) continue;
    const name = routeNameFromPath(pathname, prefix);
    const route = name ? ROUTES_BY_NAME.get(name) : null;
    return route ? { namespace, route } : null;
  }
  return null;
}
