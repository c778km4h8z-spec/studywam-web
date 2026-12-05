import { QUESTION_DISCOVERY_PROMPT } from "../../shared/questionDiscovery.ts";
import { appNote } from "../../shared/appNote.ts";

type ResumeMessage = {
  role?: string;
  displayText?: string;
  apiContent?: unknown;
  imageObjects?: unknown[];
  [key: string]: unknown;
};

/** Replaying an unanswered turn is explicit, never an automatic billable call. */
export function unansweredResume(
  messages: ResumeMessage[],
  subject: string,
  images: unknown[],
  problem: string,
  rediscoverFirstImage: boolean,
) {
  const partial = messages.at(-1)?.generationStatus === "incomplete" ? messages.at(-1) : null;
  if (partial) messages = messages.slice(0, -1);
  if (messages.at(-1)?.role !== "user") return null;
  const tutorChoice = messages.at(-1)?.socraticTutor;
  const allowQuestionExtraction = rediscoverFirstImage && images.length > 0
    && !messages.some((message) => message.role === "assistant");
  const base = allowQuestionExtraction ? messages.map((message, index) => (
    index === 0 && Array.isArray(message.apiContent)
      ? {
          ...message,
          apiContent: [
            ...message.apiContent.filter((block) => block?.type === "image"),
            { type: "text", text: appNote(QUESTION_DISCOVERY_PROMPT) },
          ],
        }
      : message
  )) : messages;
  return {
    resume: true,
    base,
    turnSubject: subject,
    turnModel: "default",
    requestOptions: {
      ...(partial?.id ? { replyMessageId: partial.id } : {}),
      allowQuestionExtraction,
      questionQueueSource: { images, text: problem, ...(typeof tutorChoice === "boolean" ? { socraticTutor: tutorChoice } : {}) },
    },
  };
}
