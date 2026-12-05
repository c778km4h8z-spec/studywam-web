import { UsageHttpError } from "./deepseek-billing.js";

export const STUDY_MESSAGE_ROLES = Object.freeze(["user", "assistant"]);
export const STUDY_IMAGE_MEDIA_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

export const BATCH_CHECK_REQUEST_LIMITS = Object.freeze({
  maxMessages: 1,
  maxImages: 4,
});

export const BATCH_CHECK_TEXT_ADDENDUM = `
补充规则（本次没有图片，题目是学生手动输入的文字）：
8. 每一项的 imageIndex 一律填 1，其余字段和 JSON 结构完全不变。
9. 题号以学生输入里出现的编号为准；输入里没有编号时，按出现顺序从 1 开始编号。
10. 学生只给了题目、没给作答的题，跳过不要标。`;

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function canonicalRequestValue(value, allowedValues, fieldName) {
  const canonical = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!allowedValues.includes(canonical)) {
    throw new UsageHttpError(400, `${fieldName}参数不正确`, `invalid_${fieldName}`);
  }
  return canonical;
}

export function normalizeStudyMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new UsageHttpError(400, "消息内容不正确", "invalid_messages");
  }

  const normalized = messages.map((message) => {
    if (!isRecord(message) || !STUDY_MESSAGE_ROLES.includes(message.role)) {
      throw new UsageHttpError(400, "消息角色不正确", "invalid_messages");
    }

    if (typeof message.content === "string") {
      return { role: message.role, content: message.content };
    }

    if (!Array.isArray(message.content) || message.content.length === 0) {
      throw new UsageHttpError(400, "消息内容不正确", "invalid_messages");
    }

    const content = message.content.map((block) => {
      if (!isRecord(block) || (block.type !== "text" && block.type !== "image")) {
        throw new UsageHttpError(400, "消息内容块不正确", "invalid_messages");
      }

      if (block.type === "text") {
        if (typeof block.text !== "string") {
          throw new UsageHttpError(400, "消息文本不正确", "invalid_messages");
        }
        return { type: "text", text: block.text };
      }

      const source = block.source;
      const mediaType = typeof source?.media_type === "string" ? source.media_type.toLowerCase() : "";
      if (
        !isRecord(source) ||
        source.type !== "base64" ||
        !STUDY_IMAGE_MEDIA_TYPES.includes(mediaType) ||
        typeof source.data !== "string" ||
        !source.data
      ) {
        throw new UsageHttpError(400, "图片内容不正确", "invalid_messages");
      }

      return {
        type: "image",
        source: { type: "base64", media_type: mediaType, data: source.data },
      };
    });

    return { role: message.role, content };
  });

  if (!normalized.some((message) => message.role === "user")) {
    throw new UsageHttpError(400, "消息中缺少用户内容", "invalid_messages");
  }
  return normalized;
}

export function validateBatchCheckMessages(rawMessages) {
  const limits = BATCH_CHECK_REQUEST_LIMITS;
  if (!Array.isArray(rawMessages) || rawMessages.length !== limits.maxMessages) {
    throw new UsageHttpError(
      400,
      "查找错题每次只接受一组题目",
      "batch_check_message_limit_exceeded"
    );
  }

  if (!isRecord(rawMessages[0]) || rawMessages[0].role !== "user") {
    throw new UsageHttpError(
      400,
      "查找错题只接受用户提交的题目",
      "batch_check_user_message_required"
    );
  }

  const messages = normalizeStudyMessages(rawMessages);
  const message = messages[0];

  const blocks = Array.isArray(message.content)
    ? message.content
    : [{ type: "text", text: message.content }];

  let imageCount = 0;
  for (const block of blocks) {
    if (block.type === "image") imageCount += 1;
  }

  if (imageCount > limits.maxImages) {
    throw new UsageHttpError(
      400,
      `每轮最多上传 ${limits.maxImages} 张图片，请减少图片后重试`,
      "image_limit_exceeded"
    );
  }
  return { messages, imageCount };
}

export function countImagesInLatestUserMessage(messages) {
  const latestUserMessage = [...messages].reverse().find((message) => message?.role === "user");
  return Array.isArray(latestUserMessage?.content)
    ? latestUserMessage.content.filter((block) => block?.type === "image").length
    : 0;
}
