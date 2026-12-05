import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { copyFor, type Locale } from '../../../shared/i18n.ts';
import { mcpWidgetText } from '../../../shared/copy/mcpWidgets.ts';
import { contentHash } from '../../../shared/conversationCloud.ts';
import { learningText, recordObject, reviewDay } from '../../../shared/learningStateSummary.ts';
import { reviewCardQuality, selectReviewCardReason, type ReviewCardChoice as ReviewChoice } from '../../../shared/reviewCard.ts';
import type { NodeWidgetData, ReviewWidgetData, WidgetToolResult } from '../../../shared/mcpWidgets.ts';
import { MASTERED_INTERVAL_DAYS, sm2Update } from '../../../shared/sm2.ts';
import { projectWidgetNodes } from './widgetNodes.ts';
import type { LearningService } from './learning.ts';
import { reject } from '../feature-http.ts';
import { createSupabaseMcpLearningStore, type McpLearningStore, type ReviewBinding } from '../studyDomain/mcp.ts';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const timeZone = z.string().max(80).refine(value => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }); return true; } catch { return false; }
}).default('UTC');
const click = {
  cardId: identifier, expectedUpdatedAt: z.iso.datetime({ offset: true }), timeZone,
  operationId: z.string().regex(/^[A-Za-z0-9_-]{16,80}$/),
  choice: z.enum(['know', 'again']),
  // A routing/syntax check only. Authorization is OAuth + gates + server-held capability.
  source: z.literal('widget_click'),
};
export const widgetSchemas = {
  show_review_card: z.object({ cardId: identifier, timeZone }).strict(),
  show_solution_nodes: z.object({ conversationId: identifier, offset: z.number().int().min(0).max(10000).default(0) }).strict(),
  prepare_review_grade: z.object(click).strict(),
  grade_review_card: z.object({ ...click, token: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
};
export type WidgetToolName = keyof typeof widgetSchemas;
const savedSchema = z.object({
  status: z.literal('review_saved'), cardId: identifier, operationId: click.operationId, choice: click.choice,
  updatedAt: z.iso.datetime({ offset: true }), nextReview: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  interval: z.number().int().min(1).max(365000), repetition: z.number().int().nonnegative(),
  easiness: z.number().min(1.3).max(100), reviewCount: z.number().int().positive(), replayed: z.boolean(), notice: z.string(),
}).strict();
const readySchema = z.object({ status: z.literal('review_ready'), expiresAt: z.iso.datetime({ offset: true }),
  cardId: identifier, operationId: click.operationId, choice: click.choice, expectedUpdatedAt: click.expectedUpdatedAt, timeZone }).strict();
const prepareResultSchema = z.object({
  ...savedSchema.partial().shape, ...readySchema.partial().shape,
  status: z.enum(['review_ready', 'review_saved']), cardId: identifier, operationId: click.operationId, choice: click.choice,
}).strict().superRefine((value, context) => {
  const parsed = (value.status === 'review_ready' ? readySchema : savedSchema).safeParse(value);
  if (!parsed.success) for (const issue of parsed.error.issues) context.addIssue({ code: 'custom', path: issue.path, message: issue.message });
});
const reasonSchema = z.union([
  z.object({ kind: z.literal('new') }).strict(), z.object({ kind: z.literal('break') }).strict(),
  z.object({ kind: z.literal('stuck'), text: z.string() }).strict(), z.object({ kind: z.literal('source'), title: z.string() }).strict(),
  z.object({ kind: z.literal('overdue'), days: z.number().int().nonnegative() }).strict(),
  z.object({ kind: z.literal('scheduled'), interval: z.number().int().nonnegative() }).strict(),
]);
export const widgetOutputSchemas = {
  show_review_card: z.object({ kind: z.literal('review_card'), locale: z.enum(['zh', 'en']), timeZone,
    gradingEnabled: z.boolean(), notice: z.string(), card: z.object({ id: identifier, front: z.string().max(4000), back: z.string().max(8000),
      subject: z.string().max(80), chapter: z.string().max(200), updatedAt: z.iso.datetime({ offset: true }), nextReview: z.string().nullable(),
      reviewCount: z.number().int().nonnegative(), reason: reasonSchema }).strict() }).strict(),
  show_solution_nodes: z.object({ kind: z.literal('solution_nodes'), locale: z.enum(['zh', 'en']), conversationId: identifier, notice: z.string(),
    nodes: z.array(z.object({ id: z.string().max(300), label: z.string().max(240), state: z.enum(['open', 'got_it', 'stuck', 'break']) }).strict()).max(50),
    nextOffset: z.number().int().nonnegative().nullable() }).strict(),
  prepare_review_grade: prepareResultSchema,
  grade_review_card: savedSchema,
};
/** SDK 1.30 validates object schemas; publish the precise conditional shape too. */
export function widgetOutputSchema(name: WidgetToolName) {
  return { ...z.toJSONSchema(name === 'prepare_review_grade' ? z.union([readySchema, savedSchema]) : widgetOutputSchemas[name], { io: 'output' }), type: 'object' };
}
type ReviewState = { easiness: number; repetition: number; interval: number; reviewCount: number };

function reviewState(payload: Record<string, unknown>): ReviewState | null {
  const { easiness, repetition, interval } = payload;
  const reviewCount = payload.reviewCount ?? 0;
  if (typeof easiness !== 'number' || !Number.isFinite(easiness) || easiness < 1.3 || easiness > 100
    || ![repetition, interval, reviewCount].every(n => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= 1e9)) return null;
  return { easiness, repetition: repetition as number, interval: interval as number, reviewCount: reviewCount as number };
}

/** The website's sole SM-2 implementation; clients submit no scheduling fields. */
export function widgetReviewPatch(payload: Record<string, unknown>, choice: ReviewChoice, timeZone: string, now: Date) {
  const current = reviewState(payload);
  if (!current) return null;
  const result = sm2Update(current, reviewCardQuality(choice));
  if (!Number.isSafeInteger(result.interval) || result.interval < 1 || result.interval > 365000) return null;
  const date = new Date(`${reviewDay(now, timeZone)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + result.interval);
  return { ...result, nextReview: date.toISOString().slice(0, 10),
    status: result.interval >= MASTERED_INTERVAL_DAYS ? 'mastered' : 'active', reviewCount: current.reviewCount + 1 };
}

/** Request-local service. Every identity is taken from authenticated OAuth, never tool input. */
export class LearningWidgetService {
  private records: McpLearningStore;
  private userId: string;
  private clientId: string;
  private archive: LearningService;
  private locale: Locale;
  private now: () => Date;
  /** `records` is the study-record store chosen by STUDY_RECORDS_STORE (selectMcpLearningStore); default is Supabase. */
  constructor(client: SupabaseClient, userId: string, clientId: string, archive: LearningService,
    locale: Locale = 'en', now = () => new Date(), records?: McpLearningStore) {
    this.records = records || createSupabaseMcpLearningStore(client); this.userId = userId; this.clientId = clientId; this.archive = archive; this.locale = locale; this.now = now;
  }

  private async card(id: string): Promise<{ payload: Record<string, unknown>; updatedAt: string; subject: string } | null> {
    let row: Awaited<ReturnType<McpLearningStore['card']>> | undefined;
    try { row = await this.records.card(this.userId, id, AbortSignal.timeout(8000)); } catch { /* answered below */ }
    if (row === undefined) reject(503, 'review_storage_unavailable', copyFor(mcpWidgetText, this.locale).unavailable);
    if (!row) return null;
    return { payload: recordObject(row.payload), updatedAt: String(row.updated_at), subject: String(row.subject || '') };
  }

  async showCard(raw: unknown, gradingEnabled: boolean): Promise<WidgetToolResult> {
    const args = widgetSchemas.show_review_card.parse(raw), row = await this.card(args.cardId);
    const copy = copyFor(mcpWidgetText, this.locale);
    if (!row) reject(404, 'learning_record_not_found', copy.notFound);
    const front = learningText(row.payload.front, 4000), back = learningText(row.payload.back, 8000);
    // Do not silently grade a clipped or media-dependent card as if it were complete.
    if (!front || !back || front !== row.payload.front || back !== row.payload.back || !reviewState(row.payload))
      reject(409, 'invalid_review_card', copy.invalidCard);
    const nextReview = reviewDay(row.payload.nextReview, args.timeZone);
    const reviewCount = reviewState(row.payload)!.reviewCount;
    const data: ReviewWidgetData = { kind: 'review_card', locale: this.locale, timeZone: args.timeZone, gradingEnabled,
      notice: gradingEnabled ? copy.cloudOnly : copy.readOnly,
      card: { id: args.cardId, front, back, updatedAt: row.updatedAt, subject: learningText(row.subject, 80),
        chapter: learningText(row.payload.chapter, 200), nextReview, reviewCount,
        reason: selectReviewCardReason({ reviewCount, dueAt: nextReview ?? undefined, today: reviewDay(this.now(), args.timeZone)!, interval: reviewState(row.payload)!.interval }) } };
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  }

  async showNodes(raw: unknown): Promise<WidgetToolResult> {
    const args = widgetSchemas.show_solution_nodes.parse(raw);
    // P4 enforces account ownership and hashes; never load image bytes for this projection.
    const result = await this.archive.read(args.conversationId, false);
    const data: NodeWidgetData = { kind: 'solution_nodes', locale: this.locale, conversationId: args.conversationId,
      notice: copyFor(mcpWidgetText, this.locale).cloudOnly, ...projectWidgetNodes(result.document!, args.offset) };
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  }

  async prepare(raw: unknown): Promise<WidgetToolResult> {
    const args = widgetSchemas.prepare_review_grade.parse(raw);
    const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    const tokenHash = await contentHash(token);
    const result = await this.stored(() => this.records.prepareReview(this.binding(args), tokenHash, AbortSignal.timeout(15000)));
    if (result.status === 'review_saved') return this.saved(result);
    if (result.status !== 'review_ready') this.failure(result);
    return { structuredContent: { status: 'review_ready', expiresAt: String(result.expiresAt), cardId: args.cardId,
      operationId: args.operationId, choice: args.choice, expectedUpdatedAt: args.expectedUpdatedAt, timeZone: args.timeZone },
      content: [{ type: 'text', text: JSON.stringify({ status: 'review_ready' }) }],
      // UI-only metadata, never copied to text, structuredContent or model context.
      _meta: { reviewGrant: { token, operationId: args.operationId, cardId: args.cardId,
        expectedUpdatedAt: args.expectedUpdatedAt, timeZone: args.timeZone } } };
  }

  async grade(raw: unknown): Promise<WidgetToolResult> {
    const args = widgetSchemas.grade_review_card.parse(raw), row = await this.card(args.cardId);
    // SQL checks receipt before expiry/version/deletion, so a missing row must not block replay.
    const patch = row ? widgetReviewPatch(row.payload, args.choice, args.timeZone, this.now()) : null;
    const tokenHash = await contentHash(args.token);
    const result = await this.stored(() => this.records.gradeReview(this.binding(args), tokenHash, patch, AbortSignal.timeout(15000)));
    if (result.status !== 'review_saved') this.failure(result);
    return this.saved(result);
  }

  private binding(args: z.infer<typeof widgetSchemas.prepare_review_grade>): ReviewBinding {
    return { userId: this.userId, clientId: this.clientId, operationId: args.operationId, cardId: args.cardId,
      expectedUpdatedAt: args.expectedUpdatedAt, timeZone: args.timeZone, choice: args.choice };
  }
  private async stored(run: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown>> {
    let data: Record<string, unknown> | undefined;
    try { data = await run(); } catch { /* answered below */ }
    if (!data || typeof data !== 'object') reject(503, 'review_storage_unavailable', copyFor(mcpWidgetText, this.locale).unavailable);
    return recordObject(data);
  }
  private failure(result: Record<string, unknown>): never {
    return reject(409, typeof result.reason === 'string' ? result.reason : 'review_unconfirmed', copyFor(mcpWidgetText, this.locale).unavailable);
  }
  private saved(result: Record<string, unknown>): WidgetToolResult {
    // SQL is the authoritative receipt. Unknown server fields are never echoed.
    const data = { status: 'review_saved' as const, cardId: String(result.cardId), operationId: String(result.operationId),
      choice: result.choice as ReviewChoice, updatedAt: String(result.updatedAt), nextReview: String(result.nextReview),
      interval: Number(result.interval), repetition: Number(result.repetition), easiness: Number(result.easiness),
      reviewCount: Number(result.reviewCount), replayed: result.replayed === true, notice: copyFor(mcpWidgetText, this.locale).saved };
    return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }] };
  }
}
