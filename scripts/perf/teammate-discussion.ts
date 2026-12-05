// Offline before/after of task C: a synthetic group chat growing from 170 to 230 messages (~2,600 characters each,
// so the old 500k-character budget drops a message every turn). Same speaker, consecutive rounds. No network, no model.
import { writeFile } from "node:fs/promises";
import { emptyClassroom, teammateInput, type TeammateClassroom, type TeammateMessage } from "../../shared/teammates.ts";
import { planDiscussionArchive } from "../../src/teammates/discussionArchive.ts";

const A = "mate-0000a001", B = "mate-0000a002";
const message = (index: number): TeammateMessage => index % 3 === 0
  ? { id: `m${index}`, role: "user", text: `learner ${index} ` + "x".repeat(2_600), at: "2026-10-18T00:00:00.000Z" }
  : { id: `m${index}`, role: "assistant", speaker: index % 3 === 1 ? A : B, text: `mate ${index} ` + "y".repeat(2_600), at: "2026-10-18T00:00:00.000Z" };
const room = (count: number): TeammateClassroom => ({ ...emptyClassroom(), messages: Array.from({ length: count }, (_, index) => message(index)) });
const common = (a: string, b: string) => { let index = 0; while (index < a.length && a[index] === b[index]) index++; return index; };
const SUMMARY = "s".repeat(3_000);

const rows = [];
let archive: { text: string; covered: number; untilId: string } | undefined, prevBefore = "", prevAfter = "", batches = 0;
for (let count = 170; count <= 230; count += 3) {
  const current = room(count);
  const plan = planDiscussionArchive(current.messages, archive ?? null);
  if (plan) { batches++; archive = { text: SUMMARY, covered: plan.to, untilId: current.messages[plan.to - 1].id }; }
  const before = teammateInput("problem", [], current, "next?", undefined, A);
  const after = teammateInput("problem", [], current, "next?", undefined, A, archive ? { archive } : {});
  if (prevBefore) rows.push({ messages: count, inputCharsBefore: before.length, inputCharsAfter: after.length,
    samePrefixBefore: Number((100 * common(prevBefore, before) / before.length).toFixed(1)),
    samePrefixAfter: Number((100 * common(prevAfter, after) / after.length).toFixed(1)), archiveBatches: batches });
  prevBefore = before; prevAfter = after;
}
const mean = (key: string) => Number((rows.reduce((total, row) => total + (row as Record<string, number>)[key], 0) / rows.length).toFixed(1));
const report = { schemaVersion: 1,
  measurement: "Synthetic group chat, same speaker on consecutive rounds; identical leading characters of the user content as a share of its length. Not live cache hits; the system prompt per role is unchanged and not counted.",
  averages: { samePrefixBefore: mean("samePrefixBefore"), samePrefixAfter: mean("samePrefixAfter"), inputCharsBefore: mean("inputCharsBefore"), inputCharsAfter: mean("inputCharsAfter") },
  rows };
console.table(rows.filter((_, index) => index % 4 === 0));
console.log(report.averages);
if (process.argv[2]) await writeFile(process.argv[2], JSON.stringify(report, null, 2) + "\n");
