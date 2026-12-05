import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { contentHash, stableJson } from '../../../shared/conversationCloud.ts';
import { mcpParameterCopy as params } from '../../../shared/copy/mcpTools.ts';
import { mcpLearningWriteCopy as copy } from '../../../shared/copy/mcpLearningWrites.ts';
import { reject } from '../feature-http.ts';
import { createSupabaseMcpLearningStore, type McpLearningStore } from '../studyDomain/mcp.ts';

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/);
const text = (max: number) => z.string().trim().min(1).max(max).refine(value => !/data:image\/|data:application\/|blob:/i.test(value), 'text_only');
const operationId = z.string().regex(/^[A-Za-z0-9_-]{16,80}$/).describe(params.operationId);
const placement = {
  operationId,
  notebookId: identifier.describe(params.notebookId),
  sectionId: identifier.nullable().default(null).describe('A real section ID from get_notebook_context, or null for no section. Never invent a section.'),
  subject: z.enum(['math','physics','chemistry','biology','english','chinese']).describe(params.subject),
  chapter: text(200).describe('The student-approved chapter label. Keep stored subject and chapter identifiers unchanged.'),
  timeZone: z.string().max(80).refine(value => { try { new Intl.DateTimeFormat('en-US',{timeZone:value}); return true; } catch { return false; } })
    .default('UTC').describe(params.timeZone),
};
export const learningWriteSchemas = {
  save_wrong_question: z.object({ ...placement, problem: text(20000).describe('Complete student-approved problem text. No images, invented OCR or review fields.') }).strict(),
  create_flashcard: z.object({ ...placement, front: text(4000).describe('Student-approved question side of one card.'), back: text(8000).describe('Student-approved answer side of the same card.') }).strict(),
  record_stuck_point: z.object({ operationId, questionId: identifier.describe(params.questionId),
    expectedUpdatedAt: z.iso.datetime({offset:true}).describe('Exact updatedAt from a fresh get_wrong_question result. On conflict, read again and ask the student; never retry with an automatically changed version.'),
    text: text(240).describe('The exact short stuck-point note the student agreed to save. Not a mastery judgment or independent AI evaluation.') }).strict(),
};
export type LearningWriteTool = keyof typeof learningWriteSchemas;
export const learningWriteTools = (Object.keys(learningWriteSchemas) as LearningWriteTool[]).map(name => ({name, schema:learningWriteSchemas[name], description:copy[name]}));

/** Identity comes only from OAuth. The store commits the record and retry receipt together. */
export class LearningWriteService {
  private records: McpLearningStore;
  private userId: string;
  /** `records` is the study-record store chosen by STUDY_RECORDS_STORE (selectMcpLearningStore); default is Supabase. */
  constructor(client: SupabaseClient, userId: string, records?: McpLearningStore) { this.records=records||createSupabaseMcpLearningStore(client); this.userId=userId; }
  async call(name: LearningWriteTool, raw: unknown): Promise<Record<string,unknown>> {
    const args=learningWriteSchemas[name].parse(raw);
    let data: Record<string,unknown> | undefined;
    try {
      data=await this.records.writeLearningState(this.userId, name, args.operationId, await contentHash(stableJson({tool:name,args})),
        args as Record<string,unknown>, AbortSignal.timeout(15000));
    } catch { /* answered below */ }
    if (!data || typeof data !== 'object') reject(503,'learning_write_unavailable',copy.unavailable);
    if (data.status !== 'learning_state_saved') reject(409,typeof data.reason==='string'?data.reason:'learning_write_unconfirmed',copy.conflict);
    return {...data,notice:copy.saved,imagesIncluded:false};
  }
}
