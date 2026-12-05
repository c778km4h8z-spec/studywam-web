// SPDX-License-Identifier: Apache-2.0
// Adapted from Fei2411/DeepSeek-Bot ds-bot/src/shared/mentions.js
// 9411ac3629f4c0494c7963a371dee703c2cfd7aa. TypeScript port for named AI classmates.
// Copyright 2026 Fei2411 and the DS Bot contributors. See third_party/ai-teammates.
import { teammateNames as names } from "./copy/teammateNames.ts";
import type { TeammateId } from "./teammateIds.ts";
const ALL_WORDS = [names.en.all, names.en.everyone, names.zh.all, names.zh.everyone];
const NAME_GOES_ON = /^(?:[a-z0-9_\-/\\]|\.[a-z0-9_-])/i;
const ADDRESS_BEFORE = /[a-z0-9_./]/i;
const LITERAL = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\[[^\]\n]*\]\([^)\s]*(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)|https?:\/\/[^\s]+/g;
const fitsAt = (text: string, at: number, name: string) => text.slice(at, at + name.length).toLowerCase() === name.toLowerCase()
  && !NAME_GOES_ON.test(text.slice(at + name.length));
/** Names the learner gave their teammates: the only way to address one with @. */
export type TeammateDisplayNames = Partial<Record<TeammateId, string>>;
const withCustomNames = (custom?: TeammateDisplayNames) => Object.entries(custom || {})
  .flatMap(([id, name]) => name?.trim() ? [{ id: id as TeammateId, names: [name.trim()] }] : []);
/** Only user-authored text chooses speakers. AI @mentions never schedule work. */
export function mentionedTeammates(text: string, custom?: TeammateDisplayNames): { all: boolean; ids: TeammateId[] } {
  const members = withCustomNames(custom);
  const skip = [...text.matchAll(LITERAL)].map(m => ({ start: m.index, end: m.index + m[0].length }));
  const ids: TeammateId[] = []; let all = false;
  for (let at = text.indexOf("@"); at !== -1; at = text.indexOf("@", at + 1)) {
    if ((at > 0 && ADDRESS_BEFORE.test(text[at - 1])) || skip.some(s => at >= s.start && at < s.end)) continue;
    // The longest fitting name wins, so "@Ann" is not read as "@An".
    const member = members.flatMap(m => m.names.filter(name => fitsAt(text, at + 1, name)).map(name => ({ id: m.id, length: name.length })))
      .sort((a, b) => b.length - a.length)[0];
    if (member) { if (!ids.includes(member.id)) ids.push(member.id); }
    else if (ALL_WORDS.some(name => fitsAt(text, at + 1, name))) all = true;
  }
  return { all, ids };
}
export function teammateRound(text: string, selected: TeammateId | "all", included: readonly TeammateId[], custom?: TeammateDisplayNames): TeammateId[] {
  const mentioned = mentionedTeammates(text, custom);
  const planned: TeammateId[] = mentioned.all || !mentioned.ids.length && selected === "all" ? [...included]
    : mentioned.ids.length ? mentioned.ids : selected === "all" ? [] : [selected];
  return planned.filter(id => included.includes(id));
}

const ADDRESS_AFTER = /^[，,：:]/;
const BREAK_BEFORE = /(?:[。！？.!?…~～，,、]|嗯|好的|好|那|哎|诶|喂)$/;
/** Whether the text calls `name` out like "@name" without the "@": the name is followed at once by ， , ： : and stands at the start of
 * the message or a line, after sentence-ending punctuation, or after a comma / 、 / interjection (嗯 好 好的 那 哎 诶 喂).
 * "我觉得 Annie 说得对", "和 Annie 一起复习" and "Annie 你…" are not calls. Case-insensitive; code and links are skipped. */
export function addressedByName(text: string, name: string): boolean {
  const word = name.trim().toLowerCase();
  if (!word) return false;
  const lower = text.toLowerCase();
  const skip = [...text.matchAll(LITERAL)].map(m => ({ start: m.index, end: m.index + m[0].length }));
  for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + 1)) {
    if (skip.some(s => at >= s.start && at < s.end) || !ADDRESS_AFTER.test(text.slice(at + word.length))) continue;
    const before = text.slice(0, at), tail = before.match(/\s*$/)![0];
    const head = before.slice(0, before.length - tail.length);
    if (!head || tail.includes("\n") || BREAK_BEFORE.test(head)) return true;
  }
  return false;
}
