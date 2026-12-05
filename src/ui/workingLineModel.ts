import { answerSearchMetadata, type SearchMessageMetadata } from "../search/searchMetadata.ts";
import { paperUiCopy } from "../copy/paperUi.ts";
/**
 * Working Line 转录模型（V2 Phase 2）
 *
 * 契约：docs/studywam-v2/PRODUCT_CONTRACT.md §A（节点状态机）、§C（Turn 定义）、§D（长对话折叠）
 *
 * 这一个模块只做纯数据变换，不碰 React，也不碰存储：
 *   - 把 conversation / messages 切成 turn
 *   - 按契约判定每个 turn 的节点状态
 *   - 计算折叠边界与折叠预览
 *
 * 明确不做的事（Phase 2 范围）：
 *   - 不写任何持久化字段；AI 评价（W04）只在这里读出
 *   - 卡点文本（P1 stuckPoint）不在这里判定，见 study/stuckPoint.ts
 */

export type NodeState = "open" | "got_it" | "stuck" | "break";
import { validNodeEvaluation, type NodeEvaluation } from "./nodeEvidence.ts";
import { validNodeAnnotation, type NodeAnnotation } from "../../shared/nodeAnnotation.ts";
import { conversationCopy as cc } from "../copy/conversation.ts";
import { reviewMarkFrom, type ReviewMark } from "../../shared/reviewChat.ts";
import { storedTeacherChoicesFrom, type StoredTeacherChoices } from "../../shared/teacherTools.ts";
import { storedHomeworkCheckFrom, type StoredHomeworkCheck } from "../../shared/storedHomeworkCheck.ts";

/** 当前 open turn 之后保持展开的最近 completed turn 数（契约 §D.1）。 */
export const EXPANDED_RECENT_TURNS = 3;

export type TranscriptMessage = SearchMessageMetadata & {
  role: "assistant" | "user";
  /** Local immutable message identity; legacy records may carry a legacy:* id. */
  id?: string;
  text: string;
  imageUrls: string[];
  diagrams?: unknown;
  /** Ephemeral compatibility for chat/follow-up's former inline diagram body. */
  hasInlineDiagram?: true;
  /** 历史消息的本地图片引用；实时消息通常只有 imageUrls。 */
  imageIds?: string[];
  /** 既有字段：说明这条 AI 回复属于哪一类（例如 correct_answer_clarification）。 */
  replyKind?: string;
  /** Memory searches behind this reply, shown above it like Claude's "searched memory" (this visit only, never stored). */
  memoryRecall?: string[];
  /** W04 本地评价；只在验证目标后参与节点状态。 */
  evaluation?: unknown;
  revision?: string;
  nodeAnnotation?: unknown;
  /** 老师对这条学生消息做的讲题检查（F18 U6）：批注画在这条消息的文字上。只在学生消息上有意义，用时再校验。 */
  explainCheck?: unknown;
  generationStatus?: "incomplete";
  /** F19 R2: a message the page put into the conversation during a review (an item, a pause line or the summary). Assistant only. */
  review?: ReviewMark;
  /** F19 R3: the teacher's tappable options on this reply, and which one the learner chose. Assistant only. */
  choices?: StoredTeacherChoices;
  /** F20 H5b: the teacher's homework check on this reply: running while it works, then pending, the whole list or failed. Assistant only. */
  homeworkCheck?: StoredHomeworkCheck | { status: "running" };
  /**
   * 该条消息的 ISO 时间戳（如果数据里有）。
   * V2 桌面端页边写 `01 · 21:04`，时间取的就是它；没有就只显示序号。
   */
  at?: string;
};

export type Turn = {
  /** `turn:<序号>`，用于 React key。 */
  id: string;
  /**
   * 这一轮在**完整转录**里的序号（1 起，含 opener）。
   * V2 桌面端在页边写 `01 · 21:04` 用的就是它 —— 两段式，序号 + 时间。
   */
  ordinal: number;
  /**
   * 学生在这一轮说的话。
   *
   * **不要**用 `question` / `answer` 命名：这两个词在两种模式里指向相反的角色
   * （做题页的"提问"是 AI，聊天页的"提问"是学生），渲染器一旦照名字取用就会
   * 把 AI 的话放进"学生的话"的容器里。这里一律用明确的学生/助手角色。
   */
  student: TranscriptMessage | null;
  /** AI 在这一轮说的话。null 表示学生说完还没等到回复。 */
  assistant: TranscriptMessage | null;
  /**
   * 学生先开口、没有对应 AI 提问的那一条（做题页是提交的题目，
   * 聊天页是 AI 主动说话时的兜底）。它不是一轮问答，永远显示在最上方。
   */
  opener: boolean;
  /**
   * AI 已经提问、**学生还没回答** —— 这就是契约 §C 里的当前 open turn。
   * 界面在这里显示"正在等你"，节点是 ○。
   */
  awaitingStudent: boolean;
  /**
   * 学生已经说完、**AI 还没回复** —— 请求进行中，或请求刚刚失败。
   * 界面在这里显示等待短语，失败时改成 ▪ 断点。
   */
  awaitingAssistant: boolean;
  /**
   * 呈现用的节点状态：学生明确修正优先；其余按 AI 判断，未判断时保持待答。
   */
  state: NodeState;
  /** 原始 AI 评价的状态（不含 nodeAnnotation），用于区分来源。 */
  aiState?: NodeState;
  /**
   * 评价这条回答的那条 AI 消息（做题模式里是"下一条"AI 消息）。
   * 不存在 = 还没收到对这次回答的反馈，此时没有反馈证据。
   */
  feedbackMessageId?: string;
  evaluation?: NodeEvaluation;
  nodeAnnotation?: NodeAnnotation;
};

export type TranscriptGroup =
  | { kind: "opener"; turn: Turn }
  | { kind: "turn"; turn: Turn }
  | { kind: "collapsed"; turns: Turn[]; hiddenCount: number };

// ── 归一化：容错读取历史里可能出现的各种消息形状 ──────────────────

function textOf(message: unknown): string {
  if (typeof message === "string") return message;
  if (!message || typeof message !== "object") return "";
  const source = message as Record<string, unknown>;
  const candidate = source.displayText ?? source.text ?? source.content;
  if (typeof candidate === "string") return candidate;
  if (Array.isArray(candidate)) {
    return candidate
      .map((part) => (typeof part === "string" ? part : textOf(part)))
      .filter(Boolean)
      .join(" ");
  }
  return "";
}

function imageUrlsOf(message: unknown): string[] {
  if (!message || typeof message !== "object") return [];
  const source = message as Record<string, unknown>;
  const urls = source.imageDataUrls;
  if (!Array.isArray(urls)) return [];
  return urls.filter((url): url is string => typeof url === "string" && url.length > 0);
}

function imageIdsOf(message: unknown): string[] {
  if (!message || typeof message !== "object") return [];
  const source = message as Record<string, unknown>;
  const ids = source.imageIds;
  if (!Array.isArray(ids)) return [];
  return ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0);
}

/** 任何形状的消息都能安全读成 TranscriptMessage；缺字段降级，不抛错。 */
export function normalizeMessage(message: unknown): TranscriptMessage {
  const source = (message && typeof message === "object" ? message : {}) as Record<string, unknown>;
  const normalized: TranscriptMessage = {
    role: source.role === "assistant" ? "assistant" : "user",
    text: textOf(message),
    imageUrls: imageUrlsOf(message),
    imageIds: imageIdsOf(message),
  };
  if (normalized.role === "assistant") {
    Object.assign(normalized, answerSearchMetadata(source));
    if (source.searchStatus === "searching") normalized.searchStatus = "searching";
  }
  if (normalized.role === "assistant" && Array.isArray(source.memoryRecall)) normalized.memoryRecall = source.memoryRecall.filter((query): query is string => typeof query === "string" && Boolean(query.trim()));
  if (normalized.role === "assistant" && source.diagrams !== undefined) normalized.diagrams=source.diagrams;
  if (normalized.role === "assistant" && source.hasInlineDiagram === true) normalized.hasInlineDiagram = true;
  if (typeof source.id === "string" && source.id.trim()) normalized.id = source.id.trim();
  const replyKind = source.replyKind;
  if (typeof replyKind === "string" && replyKind) normalized.replyKind = replyKind;
  if (source.evaluation && typeof source.evaluation === "object") normalized.evaluation = source.evaluation;
  if (typeof source.revision === "string" && source.revision.trim()) normalized.revision = source.revision.trim();
  if (normalized.role === "user" && source.nodeAnnotation) normalized.nodeAnnotation = source.nodeAnnotation;
  if (normalized.role === "user" && source.explainCheck && typeof source.explainCheck === "object") normalized.explainCheck = source.explainCheck;
  if (source.generationStatus === "incomplete") normalized.generationStatus = "incomplete";
  if (normalized.role === "assistant" && source.review) {
    const review = reviewMarkFrom(source.review);
    if (review) normalized.review = review;
  }
  if (normalized.role === "assistant" && source.choices) {
    const choices = storedTeacherChoicesFrom(source.choices);
    if (choices) normalized.choices = choices;
  }
  if (normalized.role === "assistant" && source.homeworkCheck && typeof source.homeworkCheck === "object") {
    const check = source.homeworkCheck as Record<string, unknown>;
    const homework = check.status === "running" ? { status: "running" as const } : storedHomeworkCheckFrom(check);
    if (homework) normalized.homeworkCheck = homework;
  }
  const at = source.at ?? source.createdAt ?? source.timestamp;
  if (typeof at === "string" && at) normalized.at = at;
  return normalized;
}

// ── 节点状态（契约 §A.1 / §A.3）─────────────────────────────────

/**
 * 判定一个 turn 的节点状态。
 *
 * Phase 2 只有两个**有证据**的来源，因此只输出两种状态：
 *   - `● got_it` —— 学生已回答，且 AI 判定这一步走通了（`correct_answer_clarification`）
 *   - `○ open`   —— 其余情况：等待学生动作，或学生已答但还没有"想通了"的证据
 *
 * `▪ break` 与 `◎ stuck` 都不在这里输出，理由：
 *   - `▪` 的前提是"这一轮请求失败"，而失败不会写进 conversation，必须由调用方
 *     用 `applyFailureState` 从 hook 的 apiError 传进来；
 *   - `◎` 的定义是"学生自己的知识或推理过程曾经卡住"，判定它需要 P1 的
 *     stuckPoint 证据链。Phase 4A 落地前给出 `◎` 就是伪造诊断
 *     （契约 §A.3：缺证据一律降级到 `○`）。
 *
 * 两个状态都**不会**仅凭"AI 给出了答案"产生。
 */
export function nodeStateFor(input: { hasStudentMessage: boolean; student?: TranscriptMessage | null; evaluation?: unknown }): NodeState {
  // Phase 2 没有"评价某条学生回答"的证据来源，所以只输出 ○。
  //
  // 曾经用 `correct_answer_clarification` 推断 ●，那是错的：
  //   1. 该标记在服务端只用于"学生刚提交的整道题已经作答正确"，
  //      明确写着「不用于学生在后续引导中自己答对的情形」；
  //   2. 它是挂在 **AI 消息**上的，被我读成了下一轮学生回答的依据，
  //      于是学生答"我不知道"也会被标成 ●。
  // 契约 §A.3：证据不足一律降级 ○。真的 ● 要等"节点证据协议"（评价明确
  // 指向某条学生消息）落地，见 IMPLEMENTATION_PLAN.md 工作包 4。
  if (!input.hasStudentMessage || !input.student || !input.evaluation) return "open";
  const evaluation = validNodeEvaluation(input.evaluation, input.student);
  return evaluation?.verdict === "got_it" ? "got_it" : evaluation?.verdict === "stuck" ? "stuck" : "open";
}

// ── 转录切分 ────────────────────────────────────────────────────

/**
 * 会话的配对方向。
 *
 * 产品里两种会话的消息顺序**约定不同**，而且在结构上无法自动区分：
 *
 *   solve（引导做题）：
 *     `[user:题目, assistant:提问, user:回答, assistant:提问, …]`
 *     —— 学生先提交题目，AI 才开始提问。首条 `user` 是题目，不是回答。
 *
 *   chat（聊天）：
 *     `[user:你说的话, assistant:回复, user:你说的话, assistant:回复, …]`
 *     —— 学生说话，AI 回复。首条 `user` 就是第一句提问。
 *
 * 两者都是 user/assistant 交替，靠消息本身**推不出来**，所以由调用方显式声明；
 * 猜错的代价是整条转录错位一格（AI 的回答被当成提问）。
 */
export type TranscriptMode = "solve" | "chat" | "explain";

/**
 * 两种模式的配对方式。**两处**不同，都要显式写出来：
 *
 *   solve：`[题目(学生), 提问(AI), 回答(学生), 提问(AI), …]`
 *          · 学生第一句是"提交的题目"，不需要前面有 AI 的话 → opener
 *          · AI 的提问在学生的**回答之前**
 *
 *   chat： `[你说的话(学生), 回复(AI), 你说的话(学生), 回复(AI), …]`
 *          · 学生第一句就是普通的一句话 → 配对
 *          · AI 的回复在学生的**提问之后**（AI 是来回答的，不是来提问的）
 *
 * 只改"谁说第一句"是不够的：两种模式的配对方向本来就相反，
 * 用一种顺序去套另一种，AI 的话就会跟错人（真实出现过的缺陷）。
 */
type Pairing = {
  first: TranscriptMessage["role"];
  /** true = AI 的话排在学生那句**后面**（聊天）；false = 排在前面（做题）。 */
  replyFollowsStudent: boolean;
};
const PAIRING: Readonly<Record<TranscriptMode, Pairing>> = Object.freeze({
  solve: { first: "assistant", replyFollowsStudent: false },
  chat: { first: "user", replyFollowsStudent: true },
  // 讲题检查的消息顺序与做题同构：学生先讲、AI 再给反馈。
  // 只是 AI 那一侧是"批改结果"而不是"苏格拉底式提问"，视觉不同，配对相同。
  explain: { first: "assistant", replyFollowsStudent: false },
});

/**
 * 把一串消息切成 turn。
 *
 * 规则（契约 §C.2）：
 *   - 每条 `user` 消息结束一个 completedTurn（`solve` 模式下首条题目除外）；
 *   - 末尾若存在未被回答的 AI 提问，就是当前 open turn，最多一个。
 *
 * 容错：非数组、非法 role、缺字段一律降级，不抛错（契约 §C.2）。
 */
export function turnsFromMessages(
  messages: unknown,
  mode: TranscriptMode = "solve",
): Turn[] {
  if (!Array.isArray(messages)) return [];
  const normalized = messages.map(normalizeMessage);
  const pairing = PAIRING[mode] ?? PAIRING.solve;
  const turns = pairing.replyFollowsStudent
    ? pairChat(normalized)
    : pairSolve(normalized);
  // 历史损坏、导入合并或旧客户端重试都可能带来重复消息 id。React key、
  // 阅读锚点和后续证据引用都不能共享同一个 turn id；第一次出现的 id 保持
  // 不变，后续重复项只在 UI 层得到确定性的后缀，追加新消息不会改写旧轮次。
  return stabilizeTurnIds(turns);
}

function stabilizeTurnIds(turns: Turn[]): Turn[] {
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();
  return turns.map((turn) => {
    const baseId = turn.id;
    let id = baseId;
    let suffix = nextSuffix.get(baseId) ?? 1;
    if (used.has(id)) {
      do {
        suffix += 1;
        id = `${baseId}:duplicate-${suffix}`;
      } while (used.has(id));
    }
    nextSuffix.set(baseId, suffix);
    used.add(id);
    return id === baseId ? turn : { ...turn, id };
  });
}

/**
 * 聊天：`[学生说话, AI 回复, 学生说话, AI 回复, …]`
 * 每一对就是一个 turn；末尾单独一句就是"还在等对方"。
 */
function pairChat(messages: TranscriptMessage[]): Turn[] {
  const turns: Turn[] = [];
  let pending: TranscriptMessage | null = null;

  for (const message of messages) {
    if (message.role === "user") {
      // 上一条学生的话还没等到回复，它自己就是一轮
      if (pending) turns.push(makeTurn(turns.length, pending, null, "chat"));
      pending = message;
      continue;
    }
    if (pending) {
      turns.push(makeTurn(turns.length, pending, message, "chat"));
      pending = null;
      continue;
    }
    // AI 主动说话（兜底）
    turns.push(makeTurn(turns.length, null, message, "chat"));
  }
  if (pending) turns.push(makeTurn(turns.length, pending, null, "chat"));
  return turns;
}

/**
 * 做题：真实序列是
 *   `[题目(学生), 提问(AI), 回答(学生), 提问(AI), 回答(学生), …]`
 *
 * 所以不能简单地"交替配对"：第一条学生消息是**提交的整道题目**，
 * 它不回答任何提问；从第二条 AI 提问开始才是常规问答。
 *
 * 用一个显式的"待配对的 AI 提问"来判定学生这句到底是回答还是新开场：
 *   - 有待配对的提问 → 学生这句是回答，配对成一轮
 *   - 没有             → 学生这句没有对应提问（题目 / 兜底），单独成一轮
 *
 * 前两版分别栽在"按下标硬判"和"按最后一条消息硬配"上，
 * 结果学生的回答永远配不上、等待中的轮次从界面上消失。
 */
function pairSolve(messages: TranscriptMessage[]): Turn[] {
  const turns: Turn[] = [];
  let awaitingStudent: TranscriptMessage | null = null;
  let pendingStudent: TranscriptMessage | null = null;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (message.role === "assistant") {
      // 上一条学生的话在等 AI 回复 —— 它单独成一轮
      if (pendingStudent) {
        turns.push(makeTurn(turns.length, pendingStudent, null, "solve"));
        pendingStudent = null;
      }
      // 上一条提问还没被回答，它也是一个等待中的 turn
      if (awaitingStudent) {
        turns.push(makeTurn(turns.length, null, awaitingStudent, "solve"));
      }
      awaitingStudent = message;
      continue;
    }

    if (awaitingStudent) {
      // 学生回答了这条提问 → 配对成一轮。
      //
      // 节点证据挂在**下一条 AI 消息**上（服务端在提出下一个问题的同时评价
      // 这次回答，见 study-prompts.js 的 NODE_EVIDENCE_RULE），不是挂在
      // "这条回答正在回应的那条提问"（也就是这里的 awaitingStudent）上——
      // 两者是相邻的两条不同 assistant 消息。之前把 evaluation 读成
      // `assistant?.evaluation`（也就是 awaitingStudent），永远读到的是上
      // 一条提问，从来读不到真正评价这次回答的那条，节点因此永远判不出
      // 青/红（真实出现过的缺陷）。
      const evaluatingMessage = messages[index + 1];
      turns.push(makeTurn(
        turns.length,
        message,
        awaitingStudent,
        "solve",
        evaluatingMessage?.role === "assistant" ? evaluatingMessage : null,
      ));
      awaitingStudent = null;
      continue;
    }

    // 没有待配对的提问：这是学生提交的题目（或数据异常时的兜底）
    if (pendingStudent) turns.push(makeTurn(turns.length, pendingStudent, null, "solve"));
    pendingStudent = message;
  }

  // 末尾还没被回应的那一条
  if (awaitingStudent) turns.push(makeTurn(turns.length, null, awaitingStudent, "solve"));
  if (pendingStudent) turns.push(makeTurn(turns.length, pendingStudent, null, "solve"));
  return turns;
}

/**
 * 组装一个 turn，并把"谁说了哪句"翻译成明确的学生/助手角色。
 *
 * 注意 `pending` 在两种模式里是**相反的角色**：solve 里它是 AI 的提问，
 * chat 里它是学生说的话。这里一次性翻好，渲染层就不需要再判断模式。
 *
 * `evaluatingMessage` 是"应该从哪条消息读节点证据"的显式指定，只有
 * pairSolve 的完整轮次会传（那条评价挂在**下一条** AI 消息上，跟这一轮
 * 配对的 `assistant` 不是同一条）。不传时退回 `assistant`——chat 模式的
 * 配对本身就是"学生说话、AI 紧接着回应"，`assistant` 已经是正确的那条。
 */
function makeTurn(
  index: number,
  student: TranscriptMessage | null,
  assistant: TranscriptMessage | null,
  mode: TranscriptMode,
  evaluatingMessage: TranscriptMessage | null = null,
): Turn {
  // solve/explain normally anchor to the assistant prompt/feedback. The solve
  // opener has no assistant yet, so preserve the submitted student's id too.
  const anchor = mode === "solve" || mode === "explain"
    ? (assistant ?? student)
    : student;
  // Anchor a turn to its opener. Adding the answer must not remount the node
  // or invalidate scroll and annotation anchors.
  const id = anchor?.id
    ? `turn:${anchor.id}`
    : `turn:unstable:${mode}:${index}`;
  const aiState = nodeStateFor({
    hasStudentMessage: student !== null,
    student,
    evaluation: student?.evaluation ?? (evaluatingMessage ?? assistant)?.evaluation,
  });
  const feedback = mode === "solve" ? evaluatingMessage : null;
  const nodeAnnotation = mode === "solve" && student && feedback && (aiState === "got_it" || aiState === "stuck")
    ? validNodeAnnotation(student.nodeAnnotation, student) ?? undefined : undefined;
  return {
    /*
      opener = 「学生先开口、没有对应的 AI 那句」，**只在做题模式里成立**：
      它是学生提交的整道题目，不属于任何一轮问答，永远显示在最上面。
      聊天里学生说的每一句都是普通的一句话，不能被当成题目，
      否则渲染器会把它塞进"题目"的样式里。
    */
    opener: mode === "solve" && student !== null && assistant === null,
    id,
    // 1 起：V2 桌面端页边写 `01 · 21:04` 用的就是这个序号
    ordinal: index + 1,
    student,
    assistant,
    /*
      等待方向由模式决定：
        solve —— AI 提问在前，所以"AI 说了学生没说"= 等学生（契约 §C 的 open turn）
        chat  —— 学生说话在前，所以"学生说了 AI 没说"= 等 AI 回复
    */
    awaitingStudent:
      mode === "solve"
        ? student === null && assistant !== null
        : student === null && assistant !== null,
    // opener 是"提交的题目"，本身不等待谁 —— 等待它的是下一轮 AI 提问
    awaitingAssistant:
      !(mode === "solve" && student !== null && assistant === null)
      && student !== null
      && assistant === null,
    state: nodeAnnotation?.state ?? aiState,
    aiState,
    ...(student ? { evaluation: validNodeEvaluation(student.evaluation ?? (evaluatingMessage ?? assistant)?.evaluation, student) ?? undefined } : {}),
    ...(nodeAnnotation ? { nodeAnnotation } : {}),
    ...(feedback?.id ? { feedbackMessageId: feedback.id } : {}),
  };
}

/**
 * 把"这一段请求失败了"应用成节点状态。
 *
 * 失败不会写进 conversation（失败时不追加 assistant 消息），所以由调用方从
 * hook 的错误状态传进来。契约 §A.1：失败只可能是 `▪ break`，永远不得被渲染
 * 成学生做错（`◎`）。
 *
 * 真实的失败序列**不一定存在等待中的 turn**：
 *   - 首轮提交题目就失败：只有 opener，没有等待中的 turn；
 *   - 回答 AI 提问后失败：那一轮已经有 assistant…不，是学生刚说完、AI 没回。
 *
 * 所以这里按优先级找"失败该挂在哪"：
 *   1. 末尾等待 AI 回复的那一轮 —— 正常情况；
 *   2. 末尾那一条学生消息（含 opener）—— 学生刚说完就断线；
 *   3. 整条转录为空时，返回一个独立的断点 turn，让界面仍能显示"没发出去"。
 */
export function applyFailureState(turns: Turn[], failed: boolean): Turn[] {
  if (!failed) return turns;

  if (!Array.isArray(turns) || turns.length === 0) {
    return [breakTurn("turn:break", null)];
  }

  // 1) 末尾是"学生说完、AI 没回"的那一轮 —— 正常失败路径
  const last = turns[turns.length - 1];
  if (last.awaitingAssistant) {
    return turns.map((turn, index) =>
      index === turns.length - 1 ? { ...turn, state: "break" as NodeState } : turn,
    );
  }

  // 2) 末尾是 AI 刚提问就断了（还没等到学生说话）
  if (last.awaitingStudent) {
    return turns.map((turn, index) =>
      index === turns.length - 1 ? { ...turn, state: "break" as NodeState } : turn,
    );
  }

  // 3) 末尾是学生先开口（做题页提交题目 / 聊天页第一句）后断线
  if (last.student && !last.assistant) {
    return turns.map((turn, index) =>
      index === turns.length - 1 ? { ...turn, state: "break" as NodeState } : turn,
    );
  }

  // 4) 其它情况（例如末尾是完整的一轮）：追加独立断点，
  //    **绝不改动已有轮次的状态** —— 产品自己的失败不能写进学生已经完成的一轮。
  return [...turns, breakTurn("turn:break", null)];
}

function breakTurn(id: string, student: TranscriptMessage | null): Turn {
  return {
    id,
    ordinal: 0,
    student,
    assistant: null,
    opener: false,
    awaitingStudent: false,
    awaitingAssistant: false,
    state: "break",
  };
}

// ── 折叠（契约 §D）──────────────────────────────────────────────

/**
 * 计算折叠分组。
 *
 * 契约 §D.1：当前 open turn 永远展开；最近 EXPANDED_RECENT_TURNS 个 completed turn
 * 保持展开；更早的 completed turn 折叠。第一条（提交的题目）永远单独显示在最上方，
 * 不参与折叠 —— 它是整条思路线的前提。
 */
export function groupTurns(
  turns: Turn[],
  expandedRecent: number = EXPANDED_RECENT_TURNS,
): TranscriptGroup[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];

  const opener = turns.find((turn) => turn.opener) ?? null;
  const rest = opener ? turns.filter((turn) => turn !== opener) : turns;

  /*
    末尾"进行中"的那一轮永远展开、且不参与折叠。有两种：
      · awaitingStudent   —— AI 问了、学生还没答（契约 §C 的 open turn）
      · awaitingAssistant —— 学生说了、AI 还没回（请求进行中）
    第二种如果被算进 completed，就会被折叠区吞掉 —— 学生刚发出去的话会
    直接从界面上消失（这是真实出现过的缺陷）。
  */
  const active = rest.filter((turn) => turn.awaitingStudent || turn.awaitingAssistant);
  const completed = rest.filter((turn) => !active.includes(turn));
  const keepExpanded = Math.max(0, expandedRecent);
  const collapsibleCount = Math.max(0, completed.length - keepExpanded);

  const groups: TranscriptGroup[] = [];
  if (opener) groups.push({ kind: "opener", turn: opener });

  if (collapsibleCount > 0) {
    groups.push({
      kind: "collapsed",
      turns: completed.slice(0, collapsibleCount),
      // `hiddenCount` 是"还有多少轮"，不是预览文案（契约 §D.2）。
      hiddenCount: collapsibleCount,
    });
  }
  for (const turn of completed.slice(collapsibleCount)) {
    groups.push({ kind: "turn", turn });
  }
  for (const turn of active) groups.push({ kind: "turn", turn });

  return groups;
}

/**
 * 折叠预览：学生原话的 verbatim 前缀 + 省略号。
 *
 * 契约 §D.2：**禁止** AI 改写、总结、概括学生原话后作为预览。
 * 因此这里只允许做一件事：截断。本函数不接受任何"摘要"输入。
 */
export function verbatimPrefix(text: string, maxLength = 24): string {
  const source = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!source) return "";
  const characters = Array.from(source);
  if (characters.length <= maxLength) return source;
  return `${characters.slice(0, Math.max(0, maxLength - 1)).join("")}…`;
}

/**
 * 折叠行用的文案：**学生**原话前缀。
 *
 * 只取学生真正作答过的那一轮 —— 开场那条（提交题目 / 聊天开场白）虽然带
 * `answer`，但那是题目原文或寒暄，不是对某一轮的回答，要跳过，
 * 否则预览会变成题干。
 */
export function collapsedPreview(turns: Turn[], length = 24): string {
  if (!Array.isArray(turns)) return cc.noText;
  for (const turn of turns) {
    if (turn.opener) continue;
    const prefix = verbatimPrefix(turn.student?.text ?? "", length);
    if (prefix) return prefix;
  }
  return cc.noText;
}

// ── 计数（契约 §C.3）───────────────────────────────────────────

/** completedTurn = 已经有学生回答并结束的轮次；"提交题目"不算一轮。 */
export function completedTurnCount(turns: Turn[]): number {
  if (!Array.isArray(turns)) return 0;
  // 一轮 = 学生说过话、且 AI 已经回过（还没回的那种是等待中，不计数）
  return turns.filter((turn) => Boolean(turn.student) && Boolean(turn.assistant)).length;
}

/**
 * 当前 open turn：AI 已经提问、学生还没回答（契约 §C.2）。最多一个。
 * 注意不是"等 AI 回复"那种 —— 那是请求进行中，不是 open turn。
 */
export function openTurnOf(turns: Turn[]): Turn | null {
  if (!Array.isArray(turns)) return null;
  return turns.find((turn) => turn.awaitingStudent) ?? null;
}

// ── 节点状态的文字标签 ─────────────────────────────────────────

/**
 * 转录的"这是哪条会话"标识：**只看第一条消息**，不看条数。
 *
 * 换题 / 新对话时第一条会变，于是标识变；而新消息只会追加到末尾，
 * 不会动第一条，所以"用户正在往上读旧轮次时来了新消息"不会把它重置掉。
 *
 * 数据里没有时间戳时退回首条正文 —— 仍然只看第一条，语义不变。
 */
export function transcriptSessionKey(messages: unknown): string {
  if (!Array.isArray(messages) || messages.length === 0) return "";
  const first = normalizeMessage(messages[0]);
  return first.at || `${first.role}\u0000${first.text}`;
}

/**
 * V2 桌面端页边的两段式标记：`01 · 21:04`。
 *
 * 时间只在数据里确实有 ISO 时间戳时才显示 —— 宁可只给序号，
 * 也不要拿别的东西（例如"现在"）冒充。
 */
export function turnMarginLabel(turn: {
  ordinal?: number;
  student?: TranscriptMessage | null;
  assistant?: TranscriptMessage | null;
}): string {
  const ordinal = Number.isFinite(Number(turn?.ordinal)) && Number(turn?.ordinal) > 0
    ? String(turn?.ordinal).padStart(2, "0")
    : "";
  const at = turn?.student?.at ?? turn?.assistant?.at ?? "";
  const clock = clockLabelFor(at);
  if (ordinal && clock) return `${ordinal} · ${clock}`;
  return ordinal || clock || "";
}

/** ISO 时间戳 → `21:04`（用户本地时区）。解析不了就返回空串。 */
export function clockLabelFor(value: unknown): string {
  if (typeof value !== "string" || !value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export const NODE_LABELS: Readonly<Record<NodeState, string>> = Object.freeze({
  open: cc.nodeLabels.open,
  got_it: cc.nodeLabels.got_it,
  stuck: paperUiCopy.stuck,
  break: cc.nodeLabels.break,
});

/** 状态不允许只靠颜色/形状表达：名字必须在无障碍树里可达（契约 §A）。 */
export function nodeAriaLabel(state: NodeState, context = ""): string {
  const label = NODE_LABELS[state] ?? NODE_LABELS.open;
  return context ? `${label}：${context}` : label;
}
