import type { TeammateId } from "./teammateIds.ts";

type DiscussionMessage = { id: string; role: string; speaker?: string; text: string; to?: string };

/** "Let them keep discussing": every teammate in the chat speaks once, among themselves. The order starts right after
 * the teammate who spoke last, so nobody answers themselves and the turns rotate. The teacher does not take part. */
export function peerRound(mates: readonly TeammateId[], messages: readonly DiscussionMessage[]): TeammateId[] {
  const last = [...messages].reverse().find(message => message.role === "assistant" && !message.to && mates.includes(message.speaker as TeammateId))?.speaker;
  const at = last ? mates.indexOf(last as TeammateId) : -1;
  return [...mates.slice(at + 1), ...mates.slice(0, at + 1)];
}

/** A peer round adds no learner message: it continues from the latest one, which the replies are grouped under. */
export const latestLearnerMessage = <T extends DiscussionMessage>(messages: readonly T[]): T | undefined =>
  [...messages].reverse().find(message => message.role === "user");
