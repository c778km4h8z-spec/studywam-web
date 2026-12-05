/** Adapted from DS-Bot v0.2.4 (f823773) src/host/memory.js: review selection, parsing and secret heuristics. */
import { containsSensitivePersonalInfo, isMemoryKind, isMemorySubject, type LearningMemory, type MemoryKind, type MemorySubject } from "../../../shared/learningMemory.ts";
import { validateExamInput, validateTaskInput, type ExamInput, type TaskInput } from "../../../shared/studentPlan.ts";
export type ReviewLine = { message_id: string; ordinal: number; role: string; kind: string; at: string; text: string };
export type ReviewEvidence = { messageId: string; quote: string };
type Change = ReviewEvidence & ({ op: "add"; text: string; kind: MemoryKind; subject: MemorySubject | null } | { op: "edit"; entry: number; text: string } | { op: "remove"; entry: number });
export type Review = { changes: Change[]; proposals: Array<ReviewEvidence & { text: string; reason: string }>; exams: Array<ReviewEvidence & { input: ExamInput }>; tasks: Array<ReviewEvidence & { input: TaskInput }>; portrait: (ReviewEvidence & { text: string }) | null };
const record = (v: unknown): v is Record<string, any> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && Array.from(v).length <= max;
/** Known key formats and mixed credential runs, labelled passwords/IDs, bank cards and phone numbers. */
export function looksSecret(value: string): boolean {
  const s = value.normalize("NFKC");
  return containsSensitivePersonalInfo(s) || /\+\d{1,3}[ ().-]*(?:\d[ ().-]*){9,14}\d/.test(s) || /\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_\w{20,}|AKIA[0-9A-Z]{16}|xox[abposr]-[\w-]{10,}|AIza[\w-]{30,}|[rs]k_(?:live|test)_\w{16,}|hf_\w{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.)|-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s)
    || /(?:passw(?:or)?d(?! policy\b)|passcode|\bpwd\b|\bpin\b|\botp\b|\bcvv\b|密码|口令|验证码)[^\n.。;；,，]{0,40}?(?:\bis\b|\bare\b|\bwas\b|是|设为|改成|[:：=])\s*\S/i.test(s)
    || /(?:\buse[sd]?\b[^\n,.;]{1,60}\bas\b[^\n,.;]{0,30}\bpassword\b|用[^\n,，。;；]{1,40}(?:当作?|作为?|做)[^\n]{0,6}(?:密码|口令|验证码))/i.test(s)
    || /(?:\bssn\b|passport|tax (?:id|number)|driver.?s licen[cs]e|national id|护照|身份证|社保|税号|驾照)[^\n.。;；,，]{0,30}?(?!\d{4}-\d{1,2}-\d{1,2}(?!\d))[a-z]{0,2}\d[\d -]{4,}\d/i.test(s)
    || /\d{15,}/.test(s.replace(/(?<=\d) (?=\d)/g, "").replace(/(?<=\d{3})-(?=\d{3})/g, ""))
    || (s.match(/[A-Za-z0-9+=]{32,}/g) || []).some(run => /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run));
}
const URL = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,63}\b(?:[/:?#]\S*)?/gi;
export const hasReviewUrl = (s: string) => new RegExp(URL.source, "i").test(s);
/** Drop sensitive messages whole; strip image markup, data URLs, HTML and links before the third-party boundary. */
export function sanitizeReviewText(s: string): string {
  if (looksSecret(s)) return "";
  return s.replace(/!\[[^\]]*\]\([^)]*\)|<img\b[^>]*>|data:image\/[^\s]+/gi, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(URL, " ").replace(/<[^>]*>/g, " ").trim();
}
const words = (s: string) => {
  const lower = s.toLowerCase(), terms = new Set(lower.match(/[a-z0-9]{3,}/g) || []);
  for (const run of lower.match(/[\p{Script=Han}]{2,}/gu) || []) for (let i = 0; i + 1 < run.length; i++) terms.add(run.slice(i, i + 2));
  return terms;
};
/** Relevant entries first, then newest. Private teammate notes never enter shared review. */
export function reviewEntries(entries: LearningMemory[], about: string, budget = 3000): LearningMemory[] {
  const terms = words(about); let used = 0;
  return entries.filter(e => !e.evidence.some(v => v.companionId) && !looksSecret(e.content) && !hasReviewUrl(e.content) && sanitizeReviewText(e.content) === e.content)
    .map(e => ({ e, score: [...words(e.content)].filter(w => terms.has(w)).length }))
    .sort((a, b) => b.score - a.score || b.e.updatedAt.localeCompare(a.e.updatedAt))
    .flatMap(({ e }) => { const size = e.content.length + 100; if (used + size > budget) return []; used += size; return [e]; });
}
/** Structural errors reject the WHOLE document. Sensitive operations are discarded after parsing. */
export function parseReview(raw: string): Review | null {
  let v: any;
  try { v = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { return null; }
  if (!record(v) || !Array.isArray(v.changes)) return null;
  for (const key of ["proposals", "exams", "tasks"]) if (v[key] === undefined) v[key] = [];
  if (v.portrait === undefined) v.portrait = null;
  const ev = (x: unknown) => record(x) && text(x.messageId, 256) && text(x.quote, 200);
  if (v.changes.length > 8 || !v.changes.every((c: any) => ev(c) && ((c.op === "add" && text(c.text, 200) && isMemoryKind(c.kind) && (c.subject == null || isMemorySubject(c.subject))) || (c.op === "edit" && text(c.text, 200) && Number.isInteger(c.entry) && c.entry > 0) || (c.op === "remove" && Number.isInteger(c.entry) && c.entry > 0)))) return null;
  if (!Array.isArray(v.proposals) || v.proposals.length > 3 || !v.proposals.every((p: any) => ev(p) && text(p.text, 200) && text(p.reason, 300))) return null;
  if (!Array.isArray(v.exams) || v.exams.length > 3 || !v.exams.every((p: any) => ev(p) && validateExamInput(p.input).ok)) return null;
  if (!Array.isArray(v.tasks) || v.tasks.length > 3 || !v.tasks.every((p: any) => ev(p) && validateTaskInput(p.input).ok)) return null;
  if (v.portrait !== null && !(ev(v.portrait) && text(v.portrait.text, 400))) return null;
  return v as Review;
}
export function supportedByStudent(item: ReviewEvidence, lines: ReviewLine[]) {
  const safeStrings = (value: unknown): boolean => typeof value === "string" ? sanitizeReviewText(value) === value
    : Array.isArray(value) ? value.every(safeStrings) : record(value) ? Object.values(value).every(safeStrings) : true;
  return !looksSecret(JSON.stringify(item)) && !hasReviewUrl(JSON.stringify(item)) && safeStrings(item) && lines.some(line => line.role === "user" && line.message_id === item.messageId && line.text.includes(item.quote));
}
