import { createDiagramRepairSession, withDiagramRepairUsage, withoutTeacherToolText, sanitizeTeacherToolReply } from "./diagramRepair.ts";
import { resolveStudyImageDrafts } from "./studyImageDrafts.ts";
import { createLiveStatus, deepSeekSummarizer, liveStatusEnabled, withLiveStatus } from "./liveStatus.ts";
import { ANNOTATION_MARKS_RULES, annotationMarksApply, annotationMarksEnabled, auditAnnotationMarks } from "./annotationMarks.ts";
import { memorySettingsFromMetadata, withoutTeammateMemory } from "../../../shared/memorySettings.ts";
import { TEAMMATE_SYSTEM_BASE, teacherPersonaPrompt, teammatePrompt } from "../teammates/prompt.ts";
import { diagramPromptSuffix } from "../../../shared/copy/diagram.ts";
import { TEAMMATE_LIMITS, teammateGroupTurn } from "../../../shared/teammates.ts";
import { loadMemoryAccess } from "../memory/service.ts";
import { claimTextReceipt } from "./textReceipt.ts";
import { reserveAdmittedStudyAnswer } from "./studyAdmission.ts";
import { timeContextLine } from "./timeContext.ts";
import { withStudyTiming, currentStudyTiming } from "../../../cloudflare/compat/_lib/study-timing.ts";
// 所有 AI 请求都从这里经过：前端只提交学习场景和内容，服务器负责功能权限、
// 用量结算与 DeepSeek 转发。旧模型 id 只用于读取历史，不再是生产请求入口。
// API key 和真正的 system prompt 永远不会进入浏览器。
import { QUESTION_DISCOVERY_MAX_TOKENS } from "../../../shared/questionDiscovery.ts";
import {
  allowedModelsForPlan,
  featuresForPlan,
  maxImagesPerTurnForPlan,
  normalizeModelKey,
} from "../../../shared/billing.ts";
import {
  PRODUCT_MODES,
  isAllFreeProductMode,
} from "../../../shared/productMode.ts";
import {
  DEEPSEEK_MAX_OUTPUT_TOKENS,
  studyModeMaxOutputTokens,
} from "../../../shared/tokenBilling.ts";
import { resolveProviderTokenPricing, withWebToolCalls } from "../../../shared/providerTokenBilling.ts";
import { allFreeEntitlementResult } from "../entitlement.ts";
import { createPromptMemoryLoader, memoryInjectionApplies } from "../memory/injection.ts";
import { createHistoryToolLoader, HISTORY_TOOL_RULES } from "../history/index.ts";
import { createNotionToolLoader, NOTION_TOOL_RULES } from "../notion/teacherTools.ts";
import { createStudentPlanLoader } from "../studentPlan/turn.ts";
import { TEACHER_CONSENT_SECTION_MAX_CHARS, TEACHER_EXPLAIN_SECTION_MAX_CHARS } from "../studentPlan/teacherTools.ts";
import { explainCheckReserveChars } from "../studentPlan/explainTool.ts";
import { reviewChatPrompt } from "../studentPlan/reviewChat.ts";
import { teacherToolsApplyToMode } from "../../../shared/teacherTools.ts";
import { createNotebookStudyContextLoader } from "../notebookStudy/context.ts";
import { notebookStudyContextServerCopy } from "../../../shared/copy/notebookStudyContext.ts";
import { markLegacyAppInstructionsInMessages } from "../../../shared/appNote.ts";
import { claimedUserId, assertAccountActive } from "../supabase.ts";
import { streamWithMemoryTools } from "../memory/tools.ts";
import { streamWithStudyTools } from "./studyTools.ts";
import { createSearchToolLoader, WEB_SEARCH_TOOL_RULES } from "../search/tools.ts";
import { composeToolSessions } from "./toolLoop.ts";
import { readProductMode } from "../../../cloudflare/compat/_lib/product-mode.ts";
import { diagramEnabled, localUnlimitedModeEnabled } from "../../../shared/runtimeFlags.ts";
import { parseStudyTurnRequest } from "../../../shared/studyTurn.ts";
import { withSocraticTutorPrompt } from "../../../shared/socraticTutor.ts";
import { diagramProviderStream, sanitizeDiagramReplyAsync, studentDiagramText } from "../../../shared/diagramMessage.ts";

import { assertStudyModeFeature } from "../../../cloudflare/compat/_lib/feature-access.ts";
import {
  canonicalRequestValue,
  countImagesInLatestUserMessage,
  isRecord,
  normalizeStudyMessages,
} from "./study-request.js";
import {
  STUDY_MODE_KEYS,
  CHAT_SUBJECT_KEYS,
  STUDY_REQUEST_PHASE_KEYS,
  getStudyQuestionExtractionPrompt,
  getStudySystemPrompt,
} from "../../../cloudflare/compat/_lib/study-prompts.js";
import {
  UsageHttpError,
  callDeepSeek,
  streamDeepSeek,
  markTokenProviderStarted,
  refundRejectedImageRequest,
  refundSubscriptionUsage,
  releaseTokenUsage,
  reserveTokenUsage,
  settleTokenUsage,
  throwTokenOverBudget,
  timed,
} from "./deepseek-billing.js";
import { createStudyStreamingBody } from "../../../shared/studyStreaming.ts";
import { collectStudyStream } from "../../../shared/collectStudyStream.ts";
import { isExecutionLost } from "../../../cloudflare/compat/_lib/job-execution-fencing.ts";
import { DEEPSEEK_V41_FLASH_MODEL } from "../../../shared/deepseekModels.ts";

import { usageServerCopy } from "../../../shared/copy/serverUsage.ts";
import { replyLanguageRule } from "../../../shared/replyLanguage.ts";
import { localeFromHeaders } from "../../../shared/i18n.ts";
export {
  UsageHttpError,
  callDeepSeek,
  streamDeepSeek,
  callQwen,
  extractAssistantText,
  createDeepSeekRequest,
  createQwenRequest,
} from "./deepseek-billing.js";

export { countImagesInLatestUserMessage } from "./study-request.js";

// DeepSeek 的 max_tokens 同时包含内部推理和最终答案。这里使用当前 provider 的
// 384K 上限，去掉应用侧原来的短截断；API 没有真正的 Infinity，仍受上下文窗口限制。
// 同步 Function 受平台执行上限约束，历史部署还出现过约 30 秒的网关超时。
// 纯文字保留保守预算；后台图片任务通过 timeBudgetMs 注入更长预算。给重试一个
// 独立的最小预算——已经没有余量时不再触发第二次完整模型调用。
export const DEEPSEEK_TIME_BUDGET_MS = 26_000;
// 纯文字直接流式回答在 Worker 上边生成边推送，不再受旧同步函数的 30 秒网关限制；
// 思考模式下复杂题可能要想很久，给足预算，并由流里的心跳保持连接。
export const DEEPSEEK_STREAM_TIME_BUDGET_MS = 10 * 60_000;
export const MIN_BUDGET_MS_FOR_RETRY = 8_000;
export const PROVIDER_SETTLEMENT_HEADROOM_MS = 4_000;
// 纯文字入口与图片任务回放共用的白名单。查找错题已改为 submit → 后台检查 → status 的异步链路，
// 旧客户端若继续命中这里，用 409 指过去，不能悄悄走另一套「按请求扣额度」的规则（附录 B-1）。
const STUDY_TURN_ANSWER_ENTRY = Object.freeze({
  subjects: CHAT_SUBJECT_KEYS,
  modes: STUDY_MODE_KEYS,
  phases: STUDY_REQUEST_PHASE_KEYS,
  movedModes: Object.freeze({
    batch_check: Object.freeze({ status: 409, reason: "batch_check_async_required", copyKey: "batchCheckMoved" }),
  }),
});

function throwStudyTurnFailure(failure) {
  // 白名单字段沿用 canonicalRequestValue 的原有错误文案：用同样的值再校验一次，它会直接抛出。
  if (failure.field) canonicalRequestValue(failure.field.value, failure.field.allowed, failure.field.name);
  const message = failure.copyKey === "notebookContextInvalid" ? notebookStudyContextServerCopy.invalid
    : failure.copyKey === "notebookContextTooLarge" ? notebookStudyContextServerCopy.tooLarge
      : usageServerCopy[failure.copyKey];
  throw new UsageHttpError(failure.status, message, failure.reason);
}

function imagePayloadStats(messages) {
  let imageCount = 0;
  let imageBytes = 0;
  let textCharacters = 0;
  for (const message of messages) {
    const content = message?.content;
    if (typeof content === "string") {
      textCharacters += content.length;
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (block?.type === "text") {
        textCharacters += typeof block.text === "string" ? block.text.length : 0;
      } else if (block?.type === "image") {
        imageCount += 1;
        const base64Length = typeof block.source?.data === "string" ? block.source.data.length : 0;
        // 仅记录近似传输字节，不把 base64 内容写入日志。
        imageBytes += Math.floor((base64Length * 3) / 4);
      }
    }
  }
  return { imageCount, imageBytes, textCharacters, messageCount: messages.length };
}

function localUsage(modelKey) {
  const selectedModel = normalizeModelKey(modelKey);
  return {
    ok: true,
    accessMode: "local_unlimited",
    unlocked: true,
    planKey: "max",
    planLabel: usageServerCopy.localDev,
    quotaLimit: null,
    quotaUsed: 0,
    remaining: null,
    topupBalance: 0,
    limit: null,
    usedCount: 0,
    allowedModels: allowedModelsForPlan("max"),
    features: featuresForPlan("max"),
    canUploadImages: true,
    maxImagesPerTurn: maxImagesPerTurnForPlan("max"),
    modelUsage: {},
    periodEndsAt: null,
    modelKey: selectedModel,
    modelAllowed: true,
    reason: null,
    productMode: PRODUCT_MODES.subscriptions,
  };
}

export function createAskClaudeHandler({
  env = {},
  getClient = /** @type {() => any} */ (() => { throw new Error("Missing request client"); }),
  requireUser = /** @type {(event: any, client: any) => Promise<any>} */ (async () => { throw new Error("Missing request identity"); }),
  unlimitedMode = localUnlimitedModeEnabled(env),
  fetchImpl = fetch,
  getProductMode = readProductMode,
  assertModeFeature = assertStudyModeFeature,
  tokenPricingForModel = (provider, model) => resolveProviderTokenPricing(provider, model, env),
  now = Date.now,
  timeBudgetMs = DEEPSEEK_TIME_BUDGET_MS,
  onTokenReservation = /** @type {null | ((info: any) => Promise<unknown>)} */ (null),
  onProviderStarted = /** @type {null | ((info: any) => Promise<unknown>)} */ (null),
  onProviderStartCombined = /** @type {null | ((info: any) => Promise<boolean>)} */ (null),
  onProviderResult = null,
  executionFence = null,
  onVisibleDelta = null,
  onThinking = null,
  onSearch = null,
  onTeacherEvent = null,
  // True only when the study reply task's worker runs this turn (cloudflare/compat/_lib/study-jobs.ts: the queue consumer or the live
  // stream, both of which save the result with the task). A constructor option, never read from the request.
  replyJobWorker = false,
  requestSignal = /** @type {AbortSignal | null} */ (null),
  // 学习记忆注入（docs/LEARNING_MEMORY_PLAN.md §5）；开关关闭时直接返回 null，提示词不变。
  loadPromptMemories = createPromptMemoryLoader({ env }),
  loadSearchTools = createSearchToolLoader({ env, fetchImpl }),
  // 老师搜索学生自己的历史对话（docs/TEACHER_HISTORY_PLAN.md H2）；开关关闭时为 null。
  loadHistoryTools = createHistoryToolLoader({ env }),
  // 老师只读学生的 Notion（docs/NOTION_MCP_PLAN.md N3）；开关关、无连接或需要重连时为 null。
  loadNotionTools = createNotionToolLoader({ env, fetchImpl }),
  // 老师对这位学生的了解（档案、考试、任务）、同班共享块、计划工具与学习查询工具（docs/STUDENT_ECOSYSTEM_PLAN.md S4）；
  // STUDENT_PLAN_ENABLED 关闭时返回 null，提示词与工具和原来逐字相同。
  loadStudentPlan = createStudentPlanLoader({ env }),
  loadNotebookStudyContext = createNotebookStudyContextLoader({ env }),
  // Teammate group chats need a paid plan; a lookup failure lets the turn through rather than block a paying learner.
  loadGroupChatAccess = async (client, userId, productModeLoad) => {
    const [mode, access] = await Promise.all([productModeLoad || getProductMode(client), loadMemoryAccess(client, userId)]);
    return isAllFreeProductMode(mode) || access.developer || access.planKey !== "free";
  },
} = {}) {
  return async (event) => withStudyTiming(event, "cloudflare", env.STUDY_TIMING_ENABLED === "1", async () => {
    const requestStartedAt = now();
    if (event.httpMethod !== "POST") return { statusCode: 405, body: "Method not allowed" };

    let textReceipt = null;
    let receiptBillingStatus;
    try {
      const client = getClient();
      // 产品模式与用户无关：和登录校验同时读取，少等一次数据库往返。
      // 登录失败时这个结果直接丢弃（先挂上 catch，避免未处理的拒绝）。
      let useAdmission = env.STUDY_ADMISSION_RPC === "1" && !unlimitedMode;
      const productModeLoad = unlimitedMode || useAdmission
        ? null
        : timed("get_product_mode", () => getProductMode(client));
      productModeLoad?.catch(() => {});
      // 预取：用令牌里声明的用户 id 和请求里的学习模式，在登录校验的同时开始检查套餐权限、读取学习记忆。
      // 只有登录校验确认的 id、以及规范化后的模式 / 学科 / 阶段与预取时完全一致，才采用预取结果；否则按原顺序重新执行。
      // 预取没有任何写入（记忆的「最近使用」在采用后才写），结果也不会返回给请求方。
      const prefetch = (() => {
        const authorization = event.headers?.authorization || event.headers?.Authorization || "";
        const userId = typeof authorization === "string" && authorization.startsWith("Bearer ")
          ? claimedUserId(authorization.slice(7).trim())
          : null;
        if (!userId) return null;
        let peek;
        try { peek = JSON.parse(event.body || "{}"); } catch { return null; }
        if (!isRecord(peek) || typeof peek.mode !== "string" || typeof peek.subject !== "string") return null;
        // Companion scoping depends on the canonical parser below; never prefetch
        // a scoped memory set from an unvalidated client identity.
        if (Object.hasOwn(peek, "teammate")) return null;
        const phase = peek.phase === undefined ? "default" : peek.phase;
        if (typeof phase !== "string") return null;
        const feature = unlimitedMode || !productModeLoad
          ? null
          : productModeLoad
            .then((productMode) => assertModeFeature(client, userId, peek.mode, { productMode, now: new Date(now()) }))
            .then(() => null, (error) => ({ error }));
        const memories = Promise.resolve()
          .then(() => loadPromptMemories({ client, userId, mode: peek.mode, phase, subject: peek.subject }))
          .catch(() => null);
        return { userId, mode: peek.mode, subject: peek.subject, phase, feature, memories };
      })();
      const user = await timed("require_user", () => requireUser(event, client));
      let body;
      try {
        body = JSON.parse(event.body || "{}");
      } catch {
        throw new UsageHttpError(400, usageServerCopy.badRequest, "invalid_request");
      }

      // 学习回合字段只在 shared/studyTurn.ts 定义和校验（docs/HARNESS_PLAN.md §3.1）。
      // system、max_tokens、temperature 以及其它未知字段都不读取，phase 只接受白名单值，
      // 因而客户端不能覆盖服务端的提示词或供应商参数。
      const parsed = parseStudyTurnRequest(body, STUDY_TURN_ANSWER_ENTRY);
      if (!parsed.ok) throwStudyTurnFailure(parsed);
      const { turn } = parsed;
      if (turn.diagramForbidInvalid) console.warn("invalid_diagram_forbid");
      const diagramForbid = turn.diagramForbid;
      const selectedSubject = turn.subject;
      const selectedMode = turn.mode;
      const selectedPhase = turn.phase;
      const selectedModel = turn.modelKey;
      // 旧会话和旧版 PWA 仍会把第一人称的流程要求当成用户原话发来；补包成应用附注，
      // 模型就不会把它们当成学生偏好记进学习记忆（shared/appNote.ts）。
      // 账号级记忆开关（user_metadata.memory_settings，shared/memorySettings.ts）：没有设置时两个都开，行为不变。
      // 「参考记忆」关闭时队友请求里自带的印象（ownState.memory）与老师旧记事（teacherMemory）也不进提示词。
      const memorySettings = memorySettingsFromMetadata(user.user_metadata);
      const normalizedMessages = markLegacyAppInstructionsInMessages(normalizeStudyMessages(await resolveStudyImageDrafts(turn.messages, user.id, client, env)));
      const messages = turn.teammate && !memorySettings.reference ? withoutTeammateMemory(normalizedMessages) : normalizedMessages;
      // Teammates draw too (the teacher when a picture helps, a classmate when asked); their role rules say when.
      const diagramsEnabled = diagramEnabled(env);
      const locale = localeFromHeaders(event.headers);
      // Enable validation with teaching diagrams; preserve extraction and off-state bytes.
      const diagramContext = (diagramsEnabled && selectedPhase === "default") || diagramForbid?.length
        ? { student: studentDiagramText(messages), ...(diagramForbid?.length ? { forbid: diagramForbid } : {}) }
        : null;
      if (turn.teammate && !unlimitedMode && teammateGroupTurn(messages)
        && !(await timed("group_chat_access", () => loadGroupChatAccess(client, user.id, productModeLoad)).catch(() => true))) {
        throw new UsageHttpError(403, usageServerCopy.teammateGroupsPlan, "teammate_groups_locked");
      }
      const imageCount = countImagesInLatestUserMessage(messages);
      const payloadStats = imagePayloadStats(messages);
      if (turn.requestKey !== undefined && payloadStats.imageCount === 0 && selectedPhase === "default"
        && typeof onProviderStarted !== "function" && typeof onTokenReservation !== "function") {
        textReceipt = await claimTextReceipt(client, user.id, turn.requestKey, now);
      }
      /* Runtime logging is emitted at the native boundary. */
      const baseSystem = selectedPhase === "question_extraction"
        ? getStudyQuestionExtractionPrompt(selectedSubject)
        : turn.teammate ? TEAMMATE_SYSTEM_BASE + diagramPromptSuffix(selectedSubject, "chat", { diagramsEnabled, locale }) : getStudySystemPrompt(selectedSubject, selectedMode, user.user_metadata?.learning_stage, {
          diagramsEnabled, locale,
        });
      // 英文界面：追加回答语言要求（题目转录保持原文，不追加）。
      const system = baseSystem && selectedPhase !== "question_extraction"
        ? baseSystem + replyLanguageRule(locale)
        : baseSystem;
      if (!system) {
        // 这是白名单和提示词表不一致时的防御性分支，不应由正常请求触发。
        throw new UsageHttpError(400, usageServerCopy.badMode, "invalid_mode");
      }
      // 预取与这次请求确认的身份和参数一致时直接采用；否则按确认的值重新执行。
      const prefetched = prefetch
        && !turn.teammate
        && prefetch.userId === user.id
        && prefetch.mode === selectedMode
        && prefetch.subject === selectedSubject
        && prefetch.phase === selectedPhase
        ? prefetch
        : null;
      const teacherTurn = turn.teammate?.id === "teacher";
      // 与套餐、权限检查同时读取记忆；读取失败或超时只是这一轮不带记忆。
      // 「参考记忆」关闭：不读记忆，预取的结果也丢掉（预取没有写入，丢掉即可；它的套餐检查结果照常采用）。
      const memoryLoad = !memorySettings.reference
        ? Promise.resolve(null)
        : prefetched
        ? prefetched.memories
        : Promise.resolve()
          .then(() => loadPromptMemories({
            client, userId: user.id, mode: selectedMode, phase: selectedPhase, subject: selectedSubject,
            ...(turn.teammate ? { companionId: turn.teammate.id } : {}),
          }))
          .catch(() => null);
      // These authenticated, read-only inputs do not depend on mode access or
      // one another. Observe early failures until their ordered joins below.
      const notebookLoad = turn.notebookContext
        ? timed("notebook_context_load", () => loadNotebookStudyContext({
          client, userId: user.id, context: turn.notebookContext, locale,
        })) : Promise.resolve(null);
      notebookLoad.catch(() => {});
      // 学习计划与记忆、书本并行读取；读取失败、超时或开关关闭都得到 null，这一轮照常回答。
      // The teacher's analysis tools (docs/TEACHER_TOOLS_PLAN.md) need the text stream, where their status, offers and buttons can
      // reach the learner: solo teacher turns only, no image, answer phase.
      const soloTeacher = !turn.teammate && turn.wantsStream && payloadStats.imageCount === 0 && selectedPhase === "default";
      // The homework check (docs/HOME_TEACHER_PLAN.md H4, H4b) is the one teacher tool for a turn with photos, and only where its last
      // state is saved with the answer: inside a study reply task's worker (replyJobWorker: the queue and the live stream both count).
      // There the final state (the list, or "pending" with its job id) goes into the task's result, so a queued delivery and a dropped
      // connection still reach the learner. A plain request has no such result: a "pending" job id would be lost, so no tool there.
      const homeworkTurn = !turn.teammate && payloadStats.imageCount > 0 && selectedPhase === "default" && replyJobWorker === true;
      const studentPlanLoad = Promise.resolve()
        .then(() => loadStudentPlan({
          client, user, teacherTurn: !turn.teammate || teacherTurn, classmateTurn: Boolean(turn.teammate) && !teacherTurn,
          memoryToolsAllowed: turn.memoryTools !== false, generate: memorySettings.generate, reference: memorySettings.reference,
          mode: selectedMode, phase: selectedPhase, timeZone: turn.timeZone, now: () => new Date(now()),
          soloTeacher, homeworkTurn, consent: turn.toolConsent, locale, productMode: productModeLoad,
          // The teacher's explanation check reads the learner's last message and the problem from the request (F18 U5).
          subject: selectedSubject, messages, explainRequested: turn.explainRequested === true,
          // Review in the conversation (F19 R1): a start_review choice is only allowed while items are due and no review item is open.
          dueReviewCount: turn.dueReviewCount, reviewItemActive: Boolean(turn.reviewItem),
        }))
        .catch(() => null);
      const lastLearner = [...messages].reverse().find(message => message?.role === "user");
      const learnerText = typeof lastLearner?.content === "string" ? lastLearner.content
        : Array.isArray(lastLearner?.content) ? lastLearner.content.map(part => typeof part?.text === "string" ? part.text : "").join("\n") : "";
      const searchLoad = Promise.resolve().then(() => loadSearchTools({
        client, userId: user.id, mode: selectedMode, phase: selectedPhase, enabled: turn.webSearch,
        locale, signal: requestSignal || event.signal, learnerText,
      }));
      searchLoad.catch(() => {});
      // Same conditions as history search, started now so it runs alongside the other loads (no extra wait before the first token).
      const notionLoad = turn.memoryTools !== false && (!turn.teammate || teacherTurn) && memoryInjectionApplies({ mode: selectedMode, phase: selectedPhase })
        ? Promise.resolve().then(() => loadNotionTools({ userId: user.id })).catch(() => null) : Promise.resolve(null);
      let resolvedSystem = system;
      resolvedSystem = withSocraticTutorPrompt(resolvedSystem,
        turn.socraticTutor === true && selectedMode === "solve" && selectedPhase === "default" && !turn.teammate);

      let productMode = PRODUCT_MODES.subscriptions;
      let tokenBillingEnabled = !unlimitedMode;
      const provider = "deepseek";
      const providerModel = DEEPSEEK_V41_FLASH_MODEL;
      let pricing = null;
      let usage = unlimitedMode ? localUsage(selectedModel) : null;
      const checkUnbilledImages = async () => {
        if (!tokenBillingEnabled) {
          const maxImagesPerTurn = usage.maxImagesPerTurn ?? maxImagesPerTurnForPlan(usage.planKey);
          if (imageCount > 0 && !usage.canUploadImages) {
            const error = new UsageHttpError(403, usageServerCopy.imagesNotInPlan, "images_locked");
            await refundRejectedImageRequest(client, user.id, selectedModel, usage, error);
            throw error;
          }
          if (imageCount > maxImagesPerTurn) {
            const error = new UsageHttpError(
              400,
              usageServerCopy.tooManyImages(maxImagesPerTurn),
              "image_limit_exceeded"
            );
            await refundRejectedImageRequest(client, user.id, selectedModel, usage, error);
            throw error;
          }
        }
      };
      const legacyAccess = async () => {
        // The identity-only entry needs its ban check restored on every fallback.
        if (env.STUDY_ADMISSION_RPC === "1" && !unlimitedMode) {
          try { await timed("account_active", () => assertAccountActive(client, user.id)); }
          catch (error) { error.statusCode = error.status || error.statusCode; throw error; }
        }
        productMode = unlimitedMode ? PRODUCT_MODES.subscriptions
          : await (productModeLoad || timed("get_product_mode", () => getProductMode(client)));
        if (!unlimitedMode) {
          // 这是只读 feature gate，必须位于 token reservation / 旧额度扣减以及
          // provider 调用之前。worker 也复用此 handler，因此异步讲题不会绕过它。
          if (prefetched?.feature) {
            const outcome = await timed("assert_mode_feature", () => prefetched.feature);
            if (outcome) throw outcome.error;
          } else {
            await timed("assert_mode_feature", () => assertModeFeature(
              client,
              user.id,
              selectedMode,
              { productMode, now: new Date(now()) },
            ));
          }
        }
        tokenBillingEnabled = !unlimitedMode && !isAllFreeProductMode(productMode);
        if (tokenBillingEnabled) {
          try { pricing = tokenPricingForModel(provider, providerModel); }
          catch { throw new UsageHttpError(500, usageServerCopy.billingConfigIncomplete, "token_pricing_missing"); }
        }
        usage = tokenBillingEnabled ? null : unlimitedMode ? localUsage(selectedModel) : allFreeEntitlementResult(selectedModel);
        await checkUnbilledImages();
      };
      if (useAdmission) {
        try { pricing = tokenPricingForModel(provider, providerModel); }
        catch { useAdmission = false; }
      }
      if (!useAdmission) await legacyAccess();
      // 记忆必须在预扣额度之前拼进提示词，预扣才按真实输入长度计算。
      const promptMemories = await timed("memory_load", () => memoryLoad);
      await textReceipt?.begin();
      // The teacher is one global teacher (2026-10-17): on the teammates page it reads and writes the same learning
      // memory as the solve and chat pages. Classmates keep their own impressions and may only search the teacher's.
      if (!useAdmission && (!turn.teammate || teacherTurn)) promptMemories?.markUsed?.();
      // 「从对话中记下新内容」关闭（且参考开启）：老师和队友一样只有只读搜索，没有写入规则（学生在记忆页手动改不受影响）。
      const readOnlyMemory = !memorySettings.generate;
      const memoryTools = turn.memoryTools === false ? null
        : (turn.teammate && !teacherTurn) || readOnlyMemory ? promptMemories?.searchTools || null : promptMemories?.tools || null;
      // Classmates can search but not write; a turn without memory tools gets no tool instructions at all.
      const memoryText = turn.memoryTools === false ? promptMemories?.contextText
        : (turn.teammate && !teacherTurn) || readOnlyMemory ? (promptMemories?.searchTools ? promptMemories?.searchText ?? promptMemories?.contextText : promptMemories?.contextText)
        : typeof promptMemories?.toolRules === "string" ? promptMemories?.searchText ?? promptMemories?.contextText
        : promptMemories?.text;
      // The authoritative brief and all L1/L2 text join the same reservation input.
      // Failures are deliberately not swallowed: never lose notebook scope silently.
      let notebookText = "";
      if (turn.notebookContext) {
        const notebook = await notebookLoad;
        notebookText = notebook.text;
      }
      // Keep all fixed policies ahead of student records and notebook data. A memory edit
      // must not invalidate the role, drawing, search or memory-tool policy prefix.
      if (turn.teammate) resolvedSystem = `${resolvedSystem}\n\n${teammatePrompt(turn.teammate, { diagrams: diagramsEnabled, memory: Boolean(memoryTools), remember: memorySettings.generate })}`;
      else if (turn.teacherProfile && selectedPhase === "default") {
        const persona = teacherPersonaPrompt(turn.teacherProfile);
        if (persona) resolvedSystem = `${resolvedSystem}\n\n${persona}`;
      }
      // Teammate turns may search too (2026-10-17), when the learner lets them go online; still paid plans only.
      const searchTools = await searchLoad;
      if (searchTools) resolvedSystem = `${resolvedSystem}\n\n${WEB_SEARCH_TOOL_RULES}`;
      // History search follows the memory rules: the "use memories" switch, the memory modes, never a classmate's turn.
      const historyTools = turn.memoryTools !== false && (!turn.teammate || teacherTurn) && memorySettings.reference
        && memoryInjectionApplies({ mode: selectedMode, phase: selectedPhase }) ? loadHistoryTools({ userId: user.id }) : null;
      if (historyTools) resolvedSystem = `${resolvedSystem}\n\n${HISTORY_TOOL_RULES}`;
      const notionTools = await notionLoad;
      if (notionTools) resolvedSystem = `${resolvedSystem}\n\n${NOTION_TOOL_RULES}`;
      const studentPlan = await studentPlanLoad;
      // Web, history, plan and learning-state tools share the study-tool stream (only web tools are billed per call and filtered).
      const extraParts = [searchTools, historyTools, notionTools, studentPlan?.planTools, studentPlan?.learningTools, studentPlan?.teacherTools, studentPlan?.homeworkTools].filter(Boolean);
      // An agreed action (the learner pressed Start) runs at the start of the stream even when the turn has no other tool.
      const teacherConsent = studentPlan?.teacherConsent || null;
      // The learner chose "I'll explain it" and the account may use the explanation check: one check runs before the first model call.
      const teacherExplain = studentPlan?.teacherExplain || null;
      const extraTools = extraParts.length > 1 ? composeToolSessions(...extraParts) : extraParts[0] || (teacherConsent ? composeToolSessions() : null);
      if (memoryTools && (!turn.teammate || teacherTurn) && !readOnlyMemory && promptMemories?.toolRules) {
        resolvedSystem = `${resolvedSystem}\n\n${promptMemories.toolRules}`;
      }
      // Plan tool rules are fixed policy, so they sit with the other rules, ahead of every record of the learner.
      if (studentPlan?.toolRules) resolvedSystem = `${resolvedSystem}\n\n${studentPlan.toolRules}`;
      // The analysis tools' rules (or, for an account without them, the locked rule) are fixed policy too.
      if (studentPlan?.teacherToolRules) resolvedSystem = `${resolvedSystem}\n\n${studentPlan.teacherToolRules}`;
      if (studentPlan?.homeworkRules) resolvedSystem = `${resolvedSystem}\n\n${studentPlan.homeworkRules}`;
      // Review in the conversation (F19 R1): the solo teacher's solve and chat turns only (not a teammate, not a classmate, not explain), any plan.
      // The rules are fixed policy and sit here; the learner's due count / current item is data and joins below, just ahead of the clock.
      const reviewChat = !turn.teammate && selectedPhase === "default" && teacherToolsApplyToMode(selectedMode)
        ? reviewChatPrompt({ dueReviewCount: turn.dueReviewCount, reviewItem: turn.reviewItem, offerAvailable: Boolean(studentPlan?.teacherTools) })
        : null;
      if (reviewChat) resolvedSystem = `${resolvedSystem}\n\n${reviewChat.rules}`;
      // D1-2 批改学生作业（默认关）：固定策略，和其他老师规则放在一起，在学生数据之前。
      const marksOn = annotationMarksApply({ enabled: annotationMarksEnabled(env), teammate: Boolean(turn.teammate), teacherTurn, phase: selectedPhase, mode: selectedMode });
      if (marksOn) resolvedSystem = `${resolvedSystem}\n\n${ANNOTATION_MARKS_RULES}`;
      if (memoryText) resolvedSystem = `${resolvedSystem}\n\n${memoryText}`;
      // What the teacher knows about the learner (or the short class block for a classmate) follows the memories, ahead of the book.
      const studentText = turn.teammate && !teacherTurn ? studentPlan?.classText : studentPlan?.teacherText;
      if (studentText) resolvedSystem = `${resolvedSystem}\n\n${studentText}`;
      if (notebookText) resolvedSystem = `${resolvedSystem}\n\n${notebookText}`;
      // What is due, or the item under review, is per-turn data: after the book, before the clock.
      if (reviewChat) resolvedSystem = `${resolvedSystem}\n\n${reviewChat.data}`;
      // The clock is the last paragraph (after fixed policy, memory and book data) and is rounded to the hour,
      // so the stable prefix stays cacheable. It joins the prompt before the reservation is sized below.
      if (selectedPhase === "default") resolvedSystem = `${resolvedSystem}\n\n${timeContextLine(new Date(now()), turn.timeZone)}`;
      // 搜索 / 读页的次数写进本轮用量，结算时按比例计入额度（含任务恢复结算）。
      const withWebTools = (providerUsage) => withWebToolCalls(providerUsage, searchTools?.billableCalls() || 0);
      const answerTools = extraTools
        ? composeToolSessions(...(memoryTools ? [memoryTools] : []), extraTools)
        : memoryTools;
      // 工具定义也是输入的一部分，预扣时一并估算（§6.3）。
      const toolSystem = answerTools
        ? `${resolvedSystem}\n${JSON.stringify(answerTools.definitions)}`
        : resolvedSystem;
      // The note about an agreed action joins the prompt after the reservation (the action runs inside the stream); keep room for it.
      const consentReservedSystem = teacherConsent ? `${toolSystem}\n${" ".repeat(TEACHER_CONSENT_SECTION_MAX_CHARS)}` : toolSystem;
      // The explanation check is a model call of its own inside this answer, and its usage is settled with the answer (never charged
      // separately). When it is offered (the tool is registered, or "I'll explain it" was chosen), the reservation counts one more
      // call's input and output, priced like the reservation prices them, plus the note it adds to the prompt (explainTool.ts).
      const reservationSystem = studentPlan?.explainReserve
        ? `${consentReservedSystem}\n${" ".repeat(explainCheckReserveChars(pricing?.rates) + TEACHER_EXPLAIN_SECTION_MAX_CHARS)}`
        : consentReservedSystem;
      // 带记忆工具时统一走流式调用：可见文字照常交出，工具调用在服务端执行，必要时续写一次（§6.2）。
      const answerStream = (providerOptions) => {
        // P6：开关打开、这一轮有深度思考、且是会把进度推给浏览器的流，才做推理摘要（默认关）。
        const live = providerOptions.liveStatus && providerOptions.thinkingEnabled && liveStatusEnabled(env) && selectedPhase === "default" && !turn.teammate
          ? createLiveStatus({ locale, signal: providerOptions.signal,
            summarize: deepSeekSummarizer({ callDeepSeek, apiKey: env.DEEPSEEK_API_KEY, fetchImpl }) })
          : null;
        if (live) providerOptions = { ...providerOptions, onReasoning: (text) => live.pushReasoning(text) };
        const rawSource = extraTools
          ? streamWithStudyTools({ stream: streamDeepSeek, messages, system: resolvedSystem, options: providerOptions, memory: memoryTools, search: extraTools, now, teacherConsent, teacherExplain, log: (event, detail) => console.info(event, detail) })
          : memoryTools
          ? streamWithMemoryTools({ stream: streamDeepSeek, messages, system: resolvedSystem, options: providerOptions, session: memoryTools, now })
          : streamDeepSeek(messages, resolvedSystem, providerOptions);
        const source = answerTools ? rawSource : withoutTeacherToolText(rawSource);
        if (!diagramContext) return live ? withLiveStatus(source, live) : source;
        const startedAt = now();
        const repairSession = createDiagramRepairSession({ call: callDeepSeek, options: providerOptions,
          signal: providerOptions.signal,
          remainingMs: () => providerOptions.timeoutMs - (now() - startedAt),
        });
        const repaired = withDiagramRepairUsage(diagramProviderStream(source, diagramContext, undefined, { repair: repairSession.repair }), repairSession);
        return live ? withLiveStatus(repaired, live) : repaired;
      };
      let tokenReservation = null;
      let billing = null;
      let data;
      try {
        const providerMaxTokens = turn.teammate ? TEAMMATE_LIMITS.outputTokens : provider === "deepseek"
          ? Math.min(pricing?.maxCompletionTokens || DEEPSEEK_MAX_OUTPUT_TOKENS, studyModeMaxOutputTokens(selectedMode))
          : 4096;
        let maxTokens = selectedPhase === "question_extraction"
          ? Math.min(providerMaxTokens, QUESTION_DISCOVERY_MAX_TOKENS)
          : providerMaxTokens;
        if (useAdmission) {
          const result = await reserveAdmittedStudyAnswer(client, {
            userId: user.id, mode: selectedMode, modelKey: selectedModel,
            markStarted: typeof onTokenReservation !== "function" && typeof onProviderStarted !== "function",
            messages, system: reservationSystem, imageCount, maxTokens, pricing,
          });
          if (result.admission.kind === "unavailable") {
            await legacyAccess();
          } else if (result.admission.kind === "billing_skipped") {
            productMode = result.admission.productMode;
            tokenBillingEnabled = false;
            usage = allFreeEntitlementResult(selectedModel);
            await checkUnbilledImages();
          } else {
            tokenReservation = result.reservation;
          }
        }
        if (useAdmission && !tokenBillingEnabled) {
          maxTokens = selectedPhase === "question_extraction"
            ? Math.min(DEEPSEEK_MAX_OUTPUT_TOKENS, QUESTION_DISCOVERY_MAX_TOKENS)
            : turn.teammate ? TEAMMATE_LIMITS.outputTokens : studyModeMaxOutputTokens(selectedMode);
        }
        if (tokenBillingEnabled) {
          tokenReservation = tokenReservation || await reserveTokenUsage(
            client,
            user.id,
            selectedModel,
            productMode,
            {
              messages,
              system: reservationSystem,
              imageCount,
              maxTokens,
              pricing,
            }
          );
          usage = tokenReservation.usage;
          maxTokens = tokenReservation.maxTokens;
          if (maxTokens < 1) {
            throw new UsageHttpError(
              429,
              usageServerCopy.notEnoughForInput,
              "quota_exhausted"
            );
          }
          const maxImagesPerTurn = usage.maxImagesPerTurn ?? maxImagesPerTurnForPlan(usage.planKey);
          if (imageCount > 0 && !usage.canUploadImages) {
            throw new UsageHttpError(403, usageServerCopy.imagesNotInPlan, "images_locked");
          }
          if (imageCount > maxImagesPerTurn) {
            throw new UsageHttpError(
              400,
              usageServerCopy.tooManyImages(maxImagesPerTurn),
              "image_limit_exceeded"
            );
          }
        }
        if (useAdmission && (!turn.teammate || turn.teammate.id === "teacher")) promptMemories?.markUsed?.();
        if (typeof onTokenReservation === "function") {
          await onTokenReservation({
            reservation: tokenReservation,
            usage,
            selectedModel,
            provider,
            providerModel,
            imageCount,
          });
        }
        // The background job writes its own provider_started marker immediately
        // before this call. Keep this callback before the billing ledger marker
        // so a crash cannot leave a provider-started ledger with no job marker.
        const combined = imageCount === 0 && !turn.teammate && tokenReservation
          && tokenReservation.status !== "provider_started"
          && typeof onProviderStartCombined === "function"
          && await onProviderStartCombined({ selectedModel, provider, providerModel, imageCount, tokenReservation });
        if (!combined && typeof onProviderStarted === "function") {
          await onProviderStarted({
            selectedModel,
            provider,
            providerModel,
            imageCount,
          });
        }
        if (!combined && tokenReservation && tokenReservation.status !== "provider_started") {
          await markTokenProviderStarted(client, user.id, tokenReservation);
        }
        const directTextStream = turn.wantsStream
          && payloadStats.imageCount === 0
          && selectedPhase === "default";
        const effectiveBudgetMs = directTextStream ? Math.max(timeBudgetMs, DEEPSEEK_STREAM_TIME_BUDGET_MS) : timeBudgetMs;
        const providerTimeoutMs = Math.min(effectiveBudgetMs
          - (now() - requestStartedAt)
          - PROVIDER_SETTLEMENT_HEADROOM_MS, textReceipt?.remainingMs() ?? Infinity);
        if (providerTimeoutMs <= 1_000) {
          throw new UsageHttpError(
            504,
            usageServerCopy.prepareTimeout,
            "sync_budget_exhausted"
          );
        }

        // Direct text requests can keep this HTTP response open. Image input,
        // question extraction, and background jobs deliberately stay on the
        // existing JSON/Queue paths.
        const streamRequested = turn.wantsStream
          && payloadStats.imageCount === 0
          && selectedPhase === "default";
        if (streamRequested && typeof onVisibleDelta !== "function") {
          const streamBody = createStudyStreamingBody({
            requestId: currentStudyTiming()?.requestId,
            requestSignal: event.signal,
            providerStream: ({ signal }) => answerStream({
              fetchImpl,
              apiKey: env.DEEPSEEK_API_KEY,
              reasoningEffort: "high",
              thinkingEnabled: turn.thinking !== false,
              liveStatus: true,
              maxTokens,
              responseFormat: null,
              timeoutMs: providerTimeoutMs,
              signal,
            }),
            onComplete: async (state) => {
              const streamData = {
                content: [{ type: "text", text: state.text }],
                providerUsage: withWebTools(state.providerUsage),
                finishReason: state.finishReason || "stop",
                providerRequestId: state.providerRequestId,
                ...(state.memoryOps?.length ? { memory: state.memoryOps } : {}),
                ...(state.searchStatus ? { searchStatus: state.searchStatus } : {}),
              };
              if (typeof onProviderResult === "function") {
                try {
                  await onProviderResult({
                    data: streamData,
                    usage,
                    tokenReservation,
                    selectedModel,
                    provider,
                    providerModel,
                    imageCount,
                  });
                } catch (receiptError) {
                  receiptError.providerUsage = receiptError.providerUsage || state.providerUsage || null;
                  receiptError.finishReason = receiptError.finishReason || state.finishReason || null;
                  receiptError.providerRequestId = receiptError.providerRequestId || state.providerRequestId || null;
                  receiptError.providerResult = receiptError.providerResult || streamData;
                  receiptError.providerResponseReceived = true;
                  throw receiptError;
                }
              }
              if (tokenReservation) {
                try {
                  const settlement = await settleTokenUsage(
                    client,
                    user.id,
                    tokenReservation,
                    streamData.providerUsage,
                    imageCount,
                    { pricing, executionFence },
                  );
                  tokenReservation.status = settlement.status;
                  usage = settlement.usage;
                  billing = settlement.billing;
                  if (settlement.overBudget) throwTokenOverBudget(settlement);
                } catch (settlementError) {
                  if (isExecutionLost(settlementError)) throw settlementError;
                  tokenReservation.status = tokenReservation.status === "over_budget"
                    ? tokenReservation.status
                    : "settlement_failed";
                  throw settlementError;
                }
              }
              await textReceipt?.finish(true, tokenReservation?.status);
              return { usage, ...(billing ? { billing } : {}) };
            },
            onFailure: async (streamError, state) => {
              if (streamError.reason === "network_error") streamError.reason = "provider_network_error";
              if (!streamError.providerUsage && state.providerUsage) streamError.providerUsage = state.providerUsage;
              if (!streamError.providerRequestId && state.providerRequestId) streamError.providerRequestId = state.providerRequestId;
              if (["reserved", "provider_started"].includes(tokenReservation?.status)) {
                const undeliverable = ["ai_output_truncated", "empty_ai_response"].includes(streamError.reason);
                if (streamError.providerUsage && !undeliverable) {
                  try {
                    const settlement = await settleTokenUsage(
                      client,
                      user.id,
                      tokenReservation,
                      withWebTools(streamError.providerUsage),
                      imageCount,
                      { pricing, executionFence },
                    );
                    tokenReservation.status = settlement.status;
                    usage = settlement.usage;
                    billing = settlement.billing;
                    if (settlement.overBudget) throwTokenOverBudget(settlement);
                  } catch (settlementError) {
                    if (isExecutionLost(settlementError)) streamError.reason = "stream_failed";
                    else if (settlementError?.reason === "actual_usage_exceeds_balance") {
                      Object.assign(streamError, settlementError);
                    } else {
                      streamError.reason = "token_settlement_failed";
                      streamError.message = usageServerCopy.usageSettleFailed;
                    }
                  }
                } else {
                  try {
                    await releaseTokenUsage(
                      client,
                      user.id,
                      tokenReservation,
                      streamError.reason || "provider_error",
                      { executionFence },
                    );
                    tokenReservation.status = "released";
                    streamError.usageRefunded = true;
                  } catch {
                    // Preserve the original stream failure if recovery fails.
                  }
                }
              } else if (!tokenBillingEnabled && usage && usage.accessMode !== "local_unlimited" && usage.accessMode !== "site_free") {
                try {
                  await refundSubscriptionUsage(client, user.id, selectedModel, usage);
                  streamError.usageRefunded = true;
                } catch {
                  // Preserve the original stream failure if recovery fails.
                }
              }
              await textReceipt?.finish(false, tokenReservation?.status);
              return { usageRefunded: streamError.usageRefunded === true };
            },
          });
          return {
            statusCode: 200,
            headers: {
              "Content-Type": "text/event-stream; charset=utf-8",
              "Cache-Control": "no-cache, no-store",
              "X-Accel-Buffering": "no",
            },
            body: streamBody,
          };
        }
        // 空响应/截断重试是完整的第二次模型调用；已经没有多少预算时,
        // 与其让它大概率也撞上平台超时,不如提前放弃,把"重新生成"交还给
        // 用户手动触发——那样至少能拿到一次明确的结果而不是裸 504。
        // 注意这里传的是函数，不是提前算好的布尔值：第一次调用本身可能就
        // 花了很久,只有等它真正返回、要决定要不要发第二次时再看剩余预算,
        // 才能拦住"第一次已经耗尽预算,还是又发了一次"这种情况。
        const allowRetryOnEmpty = () =>
          !textReceipt && timeBudgetMs - (now() - requestStartedAt) - PROVIDER_SETTLEMENT_HEADROOM_MS >= MIN_BUDGET_MS_FOR_RETRY;
        const providerOptions = {
                fetchImpl,
                apiKey: env.DEEPSEEK_API_KEY,
                reasoningEffort: "high",
                // 识题始终不思考；教学回答按学生这一轮的选择。
                thinkingEnabled: selectedPhase !== "question_extraction" && turn.thinking !== false,
                retryOnEmpty: allowRetryOnEmpty,
                maxTokens,
                responseFormat: null,
                timeoutMs: providerTimeoutMs,
              };
        // Only the authenticated, claimed job executor supplies this callback.
        // Request JSON cannot opt into a second/bypass execution path.
        data = await timed("provider_call", () => typeof onVisibleDelta === "function" && selectedPhase === "default"
          ? collectStudyStream(answerStream({ ...providerOptions, liveStatus: true, signal: requestSignal }), onVisibleDelta, requestSignal, onThinking, onSearch, onTeacherEvent)
          : answerTools
            // 排队任务与非流式请求：同样用流式调用执行工具，只收集结果，不推送中间文字。
            ? collectStudyStream(answerStream({ ...providerOptions, signal: requestSignal }), () => {}, requestSignal)
            : callDeepSeek(messages, resolvedSystem, providerOptions));
        if (searchTools && data?.providerUsage) data = { ...data, providerUsage: withWebTools(data.providerUsage) };

        if (!answerTools && !(typeof onVisibleDelta === "function" && selectedPhase === "default")) {
          const repairSession = createDiagramRepairSession({ call: callDeepSeek, options: providerOptions,
            signal: requestSignal || event.signal,
            remainingMs: () => Math.min(providerTimeoutMs, timeBudgetMs - (now() - requestStartedAt) - PROVIDER_SETTLEMENT_HEADROOM_MS, textReceipt?.remainingMs() ?? Infinity),
          });
          data = {
            ...data,
            content: await Promise.all(data.content.map(async (block) => block.type === "text" && typeof block.text === "string"
              ? { ...block, text: diagramContext
                ? await sanitizeDiagramReplyAsync(sanitizeTeacherToolReply(block.text), diagramContext, undefined, { repair: repairSession.repair })
                : sanitizeTeacherToolReply(block.text) }
              : block)),
          };
          data.providerUsage = repairSession.withUsage(data.providerUsage);
        }

        // 批改只记日志、不改原文；任何意外都不能影响这次回答。
        if (marksOn) { try { auditAnnotationMarks(data?.content, messages); } catch { /* audit only */ } }

        if (typeof onProviderResult === "function") {
          try {
            await onProviderResult({
              data,
              usage,
              tokenReservation,
              selectedModel,
              provider,
              providerModel,
              imageCount,
            });
          } catch (receiptError) {
            // The provider has already returned. Preserve its accounting
            // evidence while the outer billing path handles the callback
            // failure; it must never release a possibly charged request.
            receiptError.providerUsage = receiptError.providerUsage || data.providerUsage || null;
            receiptError.finishReason = receiptError.finishReason || data.finishReason || null;
            receiptError.providerRequestId = receiptError.providerRequestId || data.providerRequestId || null;
            receiptError.providerResult = receiptError.providerResult || data;
            receiptError.providerResponseReceived = true;
            throw receiptError;
          }
        }

        if (tokenReservation) {
          try {
            const settlement = await settleTokenUsage(
              client,
              user.id,
              tokenReservation,
              data.providerUsage,
              imageCount,
              { pricing, executionFence }
            );
            tokenReservation.status = settlement.status;
            usage = settlement.usage;
            billing = settlement.billing;
            if (settlement.overBudget) throwTokenOverBudget(settlement);
            } catch (settlementError) {
              if (isExecutionLost(settlementError)) throw settlementError;
              // provider 已经消耗了资源，结算 RPC 失败时不能再走 release；否则
              // 真实成本会被错误地退回。数据库中的 provider_started 不参与过期退款。
              if (tokenReservation.status !== "over_budget") {
              tokenReservation.status = "settlement_failed";
            }
            throw settlementError;
          }
        }

        const reasoningTokens = data.providerUsage?.completion_tokens_details?.reasoning_tokens;
        /* Runtime logging is emitted at the native boundary. */
      } catch (aiError) {
        if (isExecutionLost(aiError)) throw aiError;
        if (["reserved", "provider_started"].includes(tokenReservation?.status)) {
          // 长度截断/空响应也可能已经产生 provider usage；有真实 usage 就结算，
          // 只有连供应商都没有返回 usage 时才释放整笔预扣。
          const undeliverable = ["ai_output_truncated", "empty_ai_response"].includes(aiError?.reason);
          if (aiError?.providerUsage && !undeliverable) {
            try {
              const settlement = await settleTokenUsage(
                client,
                user.id,
                tokenReservation,
                withWebTools(aiError.providerUsage),
                imageCount,
                { pricing, executionFence }
              );
              tokenReservation.status = settlement.status;
              usage = settlement.usage;
              billing = settlement.billing;
              if (settlement.overBudget) throwTokenOverBudget(settlement);
            } catch (settlementError) {
              if (isExecutionLost(settlementError)) throw settlementError;
              if (settlementError?.reason === "actual_usage_exceeds_balance") {
                throw settlementError;
              }
              /* Runtime logging is emitted at the native boundary. */
              aiError.statusCode = 502;
              aiError.reason = "token_settlement_failed";
              aiError.message = usageServerCopy.usageSettleFailed;
            }
          } else {
            try {
              await releaseTokenUsage(
                client,
                user.id,
                tokenReservation,
                aiError?.reason || "provider_error",
                { executionFence }
              );
              tokenReservation.status = "released";
              aiError.usageRefunded = true;
            } catch (releaseError) {
              if (isExecutionLost(releaseError)) throw releaseError;
              /* Runtime logging is emitted at the native boundary. */
            }
          }
        } else if (!tokenBillingEnabled && usage && usage.accessMode !== "local_unlimited" && usage.accessMode !== "site_free") {
          try {
            await refundSubscriptionUsage(client, user.id, selectedModel, usage);
            aiError.usageRefunded = true;
          } catch (refundError) {
            // 退回失败只能记日志：这时候把退回的错误抛给用户，反而会盖住
            // "AI 为什么失败"这个更重要的信息。
            /* Runtime logging is emitted at the native boundary. */
          }
        }
        receiptBillingStatus = tokenReservation?.status;
        throw aiError;
      }

      await textReceipt?.finish(true, tokenReservation?.status);
      const {
        providerUsage: _providerUsage,
        finishReason: _finishReason,
        providerRequestId: _providerRequestId,
        upstreamStatus: _upstreamStatus,
        ...responseData
      } = data;
      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        body: JSON.stringify({ ...responseData, usage, ...(billing ? { billing } : {}) }),
      };
    } catch (error) {
      await textReceipt?.finish(false, receiptBillingStatus);
      if (error.reason === "network_error") error.reason = "provider_network_error";
      if (!error.statusCode) {
        // Receipt recovery metadata may include the provider answer. Keep it
        // on the private response object, but never serialize it to logs.
        /* Runtime logging is emitted at the native boundary. */
      }
      const failureResponse = {
        statusCode: error.statusCode || 500,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        body: JSON.stringify({
          error: error.statusCode ? error.message : usageServerCopy.aiUnavailableRetry,
          reason: error.reason || "internal_error",
          // 告诉前端这次没有真的扣额度，用户看到"不计入额度"才不会以为钱白花了。
          usageRefunded: error.usageRefunded === true,
        }),
      };
      // Background study-reply workers may need to retry only the durable
      // receipt after a provider response was received. Keep this evidence on
      // the in-process response object, never in the public JSON body.
      if (error.providerResponseReceived || error.providerResult || error.providerUsage || error.providerRequestId) {
        Object.defineProperty(failureResponse, "providerReceipt", {
          enumerable: false,
          value: {
            providerResult: error.providerResult || null,
            providerUsage: error.providerUsage || null,
            finishReason: error.finishReason || null,
            providerRequestId: error.providerRequestId || null,
            providerResponseReceived: error.providerResponseReceived === true,
          },
        });
      }
      if (isExecutionLost(error)) {
        Object.defineProperty(failureResponse, "executionLost", {
          enumerable: false,
          value: true,
        });
      }
      return failureResponse;
    }
  });
}
