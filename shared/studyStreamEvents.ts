import { searchStatusFrom, type SearchStatus } from "./webSearch.ts";
/**
 * 学习回合的流式事件：事件名和数据形状只在这里定义（docs/HARNESS_REPLY_PLAN.md 5a）。
 * 纯文字 SSE（studyStreaming.ts）、图片流（studyJobStream.ts）和前端读流（src/ai/studyApi.ts）共用。
 * 编码仍走 encodeSseEvent，传输字节与统一前完全一致（test/study-stream-wire.test.ts）。
 *
 * 两条服务端路径现有的差别只登记、不改：
 * - 图片流的 done 带完整 result，记忆操作在 result 里；文字流单独发 memory 事件，done 不带 result。
 * - 图片流的 usage 总带 billing（可能为 null）；文字流只在结算给出 billing 时才带。
 */
import { encodeSseEvent, type SseEvent } from "./sse.ts";
import {
  explainCheckFrom, homeworkCheckFrom, teacherChoicesFrom, teacherFollowUpsFrom, teacherOfferFrom, teacherPlacementFrom, teacherToolUpdateFrom,
  type ExplainCheckEvent, type HomeworkCheckEvent, type TeacherChoices, type TeacherFollowUp, type TeacherOffer, type TeacherPlacement, type TeacherToolUpdate,
} from "./teacherTools.ts";

export type StudyStreamEventData = {
  start: { requestId?: unknown };
  /** 只表示「模型正在思考」，不带任何推理内容。 */
  thinking: Record<string, never>;
  delta: { text: string };
  /** The teacher's live status line while it thinks (docs/POLISH_2026-10-31_PLAN.md 5b): one short sentence, never reasoning text. Not stored. */
  status: { text: string };
  /** Status only: sources never reach the browser. */
  search: { status?: SearchStatus };
  /** A memory search the learner sees: "recalling", then the words looked up and how many records matched. */
  recall: { status: "recalling" | "done"; query?: string; found?: number };
  /** The teacher is using a tool (docs/TEACHER_TOOLS_PLAN.md 3.2): a status line by kind, never a tool name. Not stored. */
  teacherTool: TeacherToolUpdate;
  /** Tappable choices for this reply. The teacher page stores the card and the pick on the finished reply (F19 R3). */
  choices: TeacherChoices;
  /** A signed offer to run a costlier action. The browser returns the token as toolConsent when the learner agrees. Not stored. */
  offer: TeacherOffer;
  /** Buttons under the finished answer, once per answer. Not stored. */
  followUp: { items: TeacherFollowUp[] };
  /** The teacher moved the current conversation to another notebook study mode (takes effect next turn). Not stored. */
  placement: TeacherPlacement;
  /** The full result of the teacher's explanation check on the learner's last message (docs/TEACHER_UNIFY_PLAN.md U5). Not stored by the server. */
  explainCheck: ExplainCheckEvent;
  /** The teacher's homework check (docs/HOME_TEACHER_PLAN.md H4): running, pending with the job id, the whole list, or failed. Not stored by the server. */
  homeworkCheck: HomeworkCheckEvent;
  usage: { usage: unknown; billing?: unknown };
  /** 学习记忆：本轮实际生效的操作，在可见回答之后、done 之前发出。 */
  memory: { operations: unknown };
  done: { finishReason?: string; result?: unknown };
  error: { code: string; usageRefunded?: true };
};
export type StudyStreamEventName = keyof StudyStreamEventData;

export const STUDY_STREAM_EVENT_NAMES = Object.freeze(
  ["start", "thinking", "delta", "status", "search", "recall", "teacherTool", "choices", "offer", "followUp", "placement", "explainCheck", "homeworkCheck", "usage", "memory", "done", "error"] as const satisfies readonly StudyStreamEventName[],
);

/** SSE 注释行：保持连接，读流时被解析器跳过，永远不会成为回答文字。 */
export const STUDY_STREAM_HEARTBEAT = ": heartbeat\n\n";
export const STUDY_STREAM_HEARTBEAT_MS = 15_000;

export function encodeStudyStreamEvent<K extends StudyStreamEventName>(event: K, data: StudyStreamEventData[K]): string {
  return encodeSseEvent(event, data);
}

export type DecodedStudyStreamEvent =
  | { [K in StudyStreamEventName]: { event: K; data: StudyStreamEventData[K] } }[StudyStreamEventName]
  | { event: "unknown"; name: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * 前端读流用：返回 null 表示这是已知事件、但数据不合规（调用方按协议错误处理）。
 * 不认识的事件返回 unknown，由调用方忽略，这样服务端以后增加元数据事件不会打坏旧客户端。
 * thinking 只是装饰性信号，不检查数据。
 */
export function decodeStudyStreamEvent(sse: SseEvent): DecodedStudyStreamEvent | null {
  const name = sse.event;
  if (!(STUDY_STREAM_EVENT_NAMES as readonly string[]).includes(name)) return { event: "unknown", name };
  if (name === "thinking") return { event: "thinking", data: {} };
  let data: unknown;
  try {
    data = JSON.parse(sse.data);
  } catch {
    return name === "choices" ? { event: "unknown", name } : null;
  }
  if (!isObject(data)) return name === "choices" ? { event: "unknown", name } : null;
  switch (name) {
    case "search": {
      // An older server may still send a source list: it is dropped and read as "searched".
      const status = Array.isArray(data.sources) && data.sources.length ? "searched" : searchStatusFrom(data.status);
      return { event: "search", data: status ? { status } : {} };
    }
    case "recall":
      if (data.status !== "recalling" && data.status !== "done") return null;
      return { event: "recall", data: { status: data.status,
        ...(typeof data.query === "string" && data.query.trim() ? { query: data.query.trim().slice(0, 120) } : {}),
        ...(Number.isSafeInteger(data.found) && Number(data.found) >= 0 ? { found: Number(data.found) } : {}) } };
    // Decorative, like thinking: a malformed one is skipped (read as unknown), never an error for the answer.
    case "teacherTool": {
      const update = teacherToolUpdateFrom(data);
      return update ? { event: "teacherTool", data: update } : { event: "unknown", name };
    }
    case "choices": {
      const choices = teacherChoicesFrom(data);
      return choices ? { event: "choices", data: choices } : { event: "unknown", name };
    }
    case "offer": {
      const offer = teacherOfferFrom(data);
      return offer ? { event: "offer", data: offer } : { event: "unknown", name };
    }
    case "followUp": {
      const items = teacherFollowUpsFrom(data.items);
      return items.length ? { event: "followUp", data: { items } } : { event: "unknown", name };
    }
    case "placement": {
      const placement = teacherPlacementFrom(data);
      return placement ? { event: "placement", data: placement } : { event: "unknown", name };
    }
    case "explainCheck": {
      const check = explainCheckFrom(data);
      return check ? { event: "explainCheck", data: check } : { event: "unknown", name };
    }
    case "homeworkCheck": {
      const check = homeworkCheckFrom(data);
      return check ? { event: "homeworkCheck", data: check } : { event: "unknown", name };
    }
    case "status": {
      // Decorative, like thinking: a malformed or empty one is skipped, never an error for the answer.
      const text = typeof data.text === "string" ? data.text.trim().slice(0, 120) : "";
      return text ? { event: "status", data: { text } } : { event: "unknown", name };
    }
    case "start":
      return { event: "start", data: { requestId: data.requestId } };
    case "delta":
      return typeof data.text === "string" ? { event: "delta", data: { text: data.text } } : null;
    case "usage":
      if (data.usage !== null && typeof data.usage !== "object") return null;
      // 与统一前的前端写法逐条一致：billing 只要是对象（含数组）就保留。
      return { event: "usage", data: { usage: data.usage, billing: data.billing && typeof data.billing === "object" ? data.billing : null } };
    case "memory":
      return { event: "memory", data: { operations: data.operations } };
    case "done":
      if (data.finishReason !== undefined && typeof data.finishReason !== "string") return null;
      return { event: "done", data: { ...(data.finishReason === undefined ? {} : { finishReason: data.finishReason }), result: data.result } };
    case "error":
      return { event: "error", data: {
        code: typeof data.code === "string" ? data.code : "stream_failed",
        ...(data.usageRefunded === true ? { usageRefunded: true as const } : {}),
      } };
    default:
      return null;
  }
}
