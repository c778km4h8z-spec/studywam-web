import { emptyClassroom, type TeammateClassroom } from "../shared/teammates.ts";
import { startRound, type RoundMode, type RoundSpeaker } from "../shared/teammateRound.ts";
import type { TeammateRoster } from "../shared/teammateRoster.ts";
import type { TeacherBotProfile } from "../shared/botProfiles.ts";
import type { TeammateRoundJob } from "../shared/teammateRoundJob.ts";
import type { ReplyResponse, RoundIds } from "../shared/teammateRoundSteps.ts";

export const A = "mate-0000000a" as const, B = "mate-0000000b" as const, C = "mate-0000000c" as const;
export const OWNER = "11111111-1111-4111-8111-111111111111";
export const AT = "2026-10-18T08:00:00.000Z";
const member = (id: string, name: string, aptitude: "struggling" | "middle" | "top", gender: "female" | "male") => ({ id: id as typeof A, role: "classmate" as const, name,
  personality: "curious", speakingStyle: "", baseline: "", strengths: "", weaknesses: "", learningPace: "", aptitude, gender });
export const roster: TeammateRoster = { version: 1, members: [member(A, "Annie", "struggling", "female"), member(B, "Ben", "top", "male"), member(C, "Cleo", "middle", "female")],
  groups: [{ id: "grp-0000000d", name: "Study", members: [A, B, C], teacher: false }] };
export const teacher: TeacherBotProfile = { id: "teacher", role: "teacher", name: "Ms Li", personality: "", speakingStyle: "", teachingStyle: "" };
export const names: Record<string, string> = { [A]: "Annie", [B]: "Ben", [C]: "Cleo", teacher: "Ms Li" };

export function roundJob(options: { ids?: RoundSpeaker[]; selected?: RoundSpeaker[]; named?: RoundSpeaker[]; followUp?: RoundSpeaker[]; mode?: RoundMode; question?: string; online?: boolean } = {},
  change: (job: TeammateRoundJob) => void = () => {}): TeammateRoundJob {
  const ids = options.ids || [A, B];
  const room: TeammateClassroom = { ...emptyClassroom(), epoch: "epoch-1", messages: [{ id: "msg-u", role: "user", text: options.question || "why is it 3?", at: AT }] };
  const job: TeammateRoundJob = { version: 1, id: "22222222-2222-4222-8222-222222222222", sessionId: "mates-0123456789abcdef0123456789abcdef", subject: "math", locale: "en",
    status: "running", createdAt: AT, updatedAt: AT, userMessageId: "msg-u", question: options.question || "why is it 3?", problem: "1+2", lesson: [], room, roster,
    teacher, groupId: "grp-0000000d", groupsAllowed: true, names,
    round: startRound({ mode: options.mode || "message", ids, selected: options.selected || ids, named: options.named, followUp: options.followUp, online: options.online ?? false }),
    turns: [], privateAsks: [], events: [] };
  change(job);
  return job;
}
/** Sequential ids and a fixed clock. */
export function roundIds(): RoundIds {
  let message = 0, job = 0;
  return { messageId: () => `msg-${++message}`, jobId: () => `00000000-0000-4000-8000-${String(++job).padStart(12, "0")}`, now: () => AT };
}
/** A reply task's final response with this answer text (a state block appended when given). */
export function answer(text: string, state?: Record<string, unknown>, extra: Record<string, unknown> = {}): ReplyResponse {
  return { statusCode: 200, body: JSON.stringify({ content: [{ type: "text", text: state ? `${text}\n<mate-state>${JSON.stringify(state)}</mate-state>` : text }], ...extra }) };
}
export const refused = (statusCode: number, reason: string): ReplyResponse => ({ statusCode, body: JSON.stringify({ reason, error: "x" }) });

/** An in-memory R2 bucket with etags and conditional writes. */
export function memoryBucket() {
  const objects = new Map<string, { text: string; etag: string }>();
  let version = 0;
  const bucket = {
    objects,
    async get(key: string) {
      const object = objects.get(key);
      return object ? { body: new Response(object.text).body!, etag: object.etag, size: object.text.length } : null;
    },
    async head(key: string) { return bucket.get(key); },
    async put(key: string, value: string, options: { onlyIf?: { etagMatches?: string } } = {}) {
      if (options.onlyIf?.etagMatches !== undefined && objects.get(key)?.etag !== options.onlyIf.etagMatches) return null;
      const etag = `e${++version}`;
      objects.set(key, { text: String(value), etag });
      return { etag };
    },
    async delete(keys: string | string[]) { for (const key of [keys].flat()) objects.delete(key); },
    async list({ prefix = "" }: { prefix?: string } = {}) {
      return { objects: [...objects.keys()].filter(key => key.startsWith(prefix)).map(key => ({ key })), truncated: false };
    },
  };
  return bucket;
}
export function memoryQueue() {
  const sent: { message: unknown; options?: { delaySeconds?: number } }[] = [];
  return { sent, async send(message: unknown, options?: { delaySeconds?: number }) { sent.push({ message, ...(options ? { options } : {}) }); } };
}
