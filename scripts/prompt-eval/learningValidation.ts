import { z } from "zod";
import type { Recording, RunManifest, StudentReply } from "./learningTypes.ts";
import { rejectRepeatedKeys } from "./learningScoring.ts";

const text = z.string().trim().min(1).max(100_000);
const level = z.enum(["weak", "medium", "careless"]);
const scenario = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/), subject: z.enum(["math", "physics", "chemistry"]), stage: z.enum(["middle", "high"]),
  topic: text, problem: text, answer: text, solution: text, misconception: text,
  initialWork: z.object({ weak: text, medium: text, careless: text }).strict(),
  transfer: z.object({ problem: text, answer: text, solution: text }).strict(),
}).strict();
export const manifestSchema = z.object({
  schemaVersion: z.literal(1), rubricVersion: z.literal("1.0"), label: text,
  provenance: z.enum(["live", "handwritten-fixture"]), root: text, revision: text,
  maxRounds: z.number().int().min(1).max(8), repeat: z.number().int().min(1).max(20),
  levels: z.array(level).min(1).max(3).refine(v => new Set(v).size === v.length),
  scenarios: z.array(scenario).min(1).max(200).refine(v => new Set(v.map(s => s.id)).size === v.length),
  teacherSystems: z.record(z.string(), text), firstTurnNote: z.string().max(100_000), createdAt: z.iso.datetime(),
  evaluator: z.object({ student: z.object({ endpoint: z.url(), model: text }).strict(), grader: z.object({ endpoint: z.url(), model: text }).strict(), protocolHash: z.string().regex(/^[a-f0-9]{64}$/) }).strict().optional(),
}).strict().superRefine((m, ctx) => {
  for (const s of m.scenarios) if (!m.teacherSystems[`${s.subject}:${s.stage}`]) ctx.addIssue({ code: "custom", message: "Missing teacher system" });
});
export const studentSchema = z.object({ utterance: text, privateThought: text, learned: z.string().max(8_000), done: z.boolean() }).strict();
export function parseStudent(raw: string): StudentReply {
  rejectRepeatedKeys(raw);
  return studentSchema.parse(JSON.parse(raw));
}
const callSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+\/(weak|medium|careless)\/\d+\/(studywam|baseline)\/(teacher|student|transfer|grade)\/\d+$/),
  request: z.object({ role: z.enum(["teacher", "student", "grader"]), json: z.boolean(), maxTokens: z.number().int().min(1).max(8_000), messages: z.array(z.object({ role: z.enum(["system", "user", "assistant"]), content: z.string().max(1_000_000) }).strict()).min(2).max(40) }).strict(),
  response: z.object({ content: z.string().max(1_000_000), model: text, finishReason: text, usage: z.object({ input: z.number().int().nonnegative(), output: z.number().int().nonnegative() }).strict(), ms: z.number().finite().nonnegative() }).strict(),
}).strict();
export function parseManifest(value: unknown): RunManifest { return manifestSchema.parse(value); }
export function parseRecording(value: unknown): Recording {
  return z.object({ manifest: manifestSchema, calls: z.array(callSchema).max(100_000).refine(v => new Set(v.map(c => c.id)).size === v.length) }).strict().parse(value);
}
