/** 记忆的两个账号级开关（docs/MEMORY_PAGE_REDESIGN_PLAN.md §4）。
 * 存在 `user_metadata.memory_settings`，浏览器写、服务端从 JWT / 管理端用户记录读取，不进请求体、不迁移数据库。
 * 缺字段或类型不对时一律按默认值（两个都开），也就是没有设置的账号行为不变。 */

export type MemorySettings = { reference: boolean; generate: boolean };

export const MEMORY_SETTINGS_KEY = "memory_settings";
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = Object.freeze({ reference: true, generate: true });

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** `metadata` 是整个 `user_metadata`（不是 `memory_settings` 本身）。 */
export function parseMemorySettings(metadata: unknown): MemorySettings {
  const raw = isRecord(metadata) ? metadata[MEMORY_SETTINGS_KEY] : undefined;
  if (!isRecord(raw)) return { ...DEFAULT_MEMORY_SETTINGS };
  return {
    reference: typeof raw.reference === "boolean" ? raw.reference : DEFAULT_MEMORY_SETTINGS.reference,
    generate: typeof raw.generate === "boolean" ? raw.generate : DEFAULT_MEMORY_SETTINGS.generate,
  };
}

/** 不参考旧记忆就不往里写，避免重复写入：`reference` 关闭时 `generate` 也算关闭。 */
export function effectiveMemorySettings(settings: MemorySettings): MemorySettings {
  return settings.reference ? { reference: true, generate: settings.generate } : { reference: false, generate: false };
}

/** 一步到位：从 `user_metadata` 得到实际生效的设置。 */
export const memorySettingsFromMetadata = (metadata: unknown): MemorySettings => effectiveMemorySettings(parseMemorySettings(metadata));

/** 队友请求把自己的印象（`ownState.memory`）和老师的旧记事（`teacherMemory`）放在最后一条用户消息的 JSON 里。
 * 「参考记忆」关闭时服务端在这里去掉它们，`level`、`learner`、`focus` 等其它字段保留。
 * 解析不了的内容原样返回；没有要去掉的字段时返回同一个对象。 */
function stripMemoryFromInput(text: string): string {
  if (!text.includes("ownState") && !text.includes("teacherMemory")) return text;
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return text; }
  if (!isRecord(parsed)) return text;
  let changed = false;
  const next: Record<string, unknown> = { ...parsed };
  if (isRecord(next.ownState) && "memory" in next.ownState) {
    const { memory: _memory, ...rest } = next.ownState;
    next.ownState = rest;
    changed = true;
  }
  if ("teacherMemory" in next) { delete next.teacherMemory; changed = true; }
  return changed ? JSON.stringify(next) : text;
}

type ChatMessage = { role?: unknown; content?: unknown; [key: string]: unknown };
export function withoutTeammateMemory<T extends ChatMessage>(messages: readonly T[]): T[] {
  return messages.map((message): T => {
    if (message?.role !== "user") return message;
    if (typeof message.content === "string") {
      const content = stripMemoryFromInput(message.content);
      return content === message.content ? message : { ...message, content };
    }
    if (!Array.isArray(message.content)) return message;
    let changed = false;
    const content = message.content.map((block: unknown) => {
      if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") return block;
      const text = stripMemoryFromInput(block.text);
      if (text === block.text) return block;
      changed = true;
      return { ...block, text };
    });
    return changed ? { ...message, content } : message;
  });
}
