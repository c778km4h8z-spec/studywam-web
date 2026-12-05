/** F12/F11: pure, text-only projections and counts. Never return stored payloads. */
export type LearningRecord = {
  record_type: string; local_id: string; subject?: string | null;
  payload?: unknown; deleted_at?: unknown; updated_at?: string;
};
export const recordObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** Remove attachment markup/locations even when embedded in an otherwise allowed text field. */
export function learningText(value: unknown, limit = 200): string {
  if (typeof value !== 'string') return '';
  return value.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<img\b[^>]*>/gi, '')
    .replace(/data:[^\s"'<>]+/gi, '').replace(/https?:\/\/[^\s<>"')]+/gi, '')
    .trim().slice(0, limit);
}
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(v) ? v : null;
export function reviewDay(value: unknown, timeZone = 'UTC'): string | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0,10) === value ? value : null;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const fields = Object.fromEntries(new Intl.DateTimeFormat('en-US', {timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(date).map(p=>[p.type,p.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
function stuck(value: unknown) {
  const p = recordObject(value), text = learningText(p.text,240);
  if (typeof p.text !== 'string' || p.text.trim().length>240 || !text || p.cleared === true || (p.source !== 'student' && p.source !== 'ai')) return null;
  if (p.source === 'ai' && !(typeof p.evidenceMessageId === 'string' && /^msg-\d+-[^\s]+$/.test(p.evidenceMessageId.trim())
    && typeof p.contentRevision === 'string' && p.contentRevision.trim())) return null;
  return { text,source:p.source,confirmed:p.confirmed === true };
}
export function questionText(value: unknown): string {
  const text = learningText(value,131_072);
  // Legacy image-selection labels are not transcribed question content.
  return /^(?:第\s*\S{1,12}?\s*题\s*[（(]\s*以原图为准\s*[）)]|Question\s+\S{1,12}\s+\(see the original image\))$/iu.test(text) ? '' : text;
}
export function projectLearningRecord(row: LearningRecord, timeZone = 'UTC') {
  if (row.deleted_at || !id(row.local_id)) return null;
  const p = recordObject(row.payload);
  if (row.record_type !== 'mistake' && row.record_type !== 'flashcard' && row.record_type !== 'notebook') return null;
  const base = { id:row.local_id, updatedAt:learningText(row.updated_at,40) };
  if (row.record_type === 'notebook') return {
    ...base, kind:'notebook' as const, name:learningText(p.name,120), sectionsTruncated:Array.isArray(p.sections) && p.sections.length>500,
    sections:(Array.isArray(p.sections)?p.sections:[]).slice(0,500).map(recordObject)
      .filter(s=>id(s.id)).map(s=>({id:String(s.id),name:learningText(s.name,120)})),
  };
  const problem = row.record_type === 'mistake' ? questionText(p.problem) : '';
  return { ...base,kind:row.record_type as 'mistake' | 'flashcard',subject:learningText(row.subject || p.subject,80),notebookId:id(p.notebookId),sectionId:id(p.sectionId),
    title:learningText(p.title || (row.record_type === 'mistake'?problem:p.front),200),
    status:p.status === 'mastered'?'mastered' as const:'active' as const,
    nextReview:reviewDay(p.nextReview,timeZone),stuckPoint:row.record_type === 'mistake'?stuck(p.stuckPoint):null,
  };
}
export type LearningItem = NonNullable<ReturnType<typeof projectLearningRecord>>;
export type Counts = { wrongQuestions:number; flashcards:number; dueReviews:number; unresolvedStuckPoints:number };
const empty = (): Counts => ({wrongQuestions:0,flashcards:0,dueReviews:0,unresolvedStuckPoints:0});
export function summarizeLearningState(items: readonly LearningItem[], today: string) {
  const totals = empty(), subjects = new Map<string,Counts>();
  const notebooks = new Map(items.filter(i=>i.kind==='notebook').map(i=>[i.id,{id:i.id,name:i.name,counts:empty()}]));
  const unassigned = empty();
  const add = (counts:Counts,item:LearningItem) => {
    if(item.kind==='notebook') return;
    counts[item.kind==='mistake'?'wrongQuestions':'flashcards']++;
    if(item.status!=='mastered' && item.nextReview && item.nextReview<=today) counts.dueReviews++;
    if(item.kind==='mistake' && item.status!=='mastered' && item.stuckPoint) counts.unresolvedStuckPoints++;
  };
  for(const item of items) {
    if(item.kind==='notebook') continue;
    add(totals,item);
    const subject=subjects.get(item.subject)||empty();add(subject,item);subjects.set(item.subject,subject);
    add(notebooks.get(item.notebookId || '')?.counts || unassigned,item);
  }
  return { today,totals,subjects:[...subjects].sort(([a],[b])=>a.localeCompare(b)).map(([subject,counts])=>({subject,...counts})),
    notebooks:[...notebooks.values()].sort((a,b)=>a.id.localeCompare(b.id)),unassigned };
}
export function buildNotebookContext(items: readonly LearningItem[], notebookId: string, today: string) {
  const notebook=items.find(i=>i.kind==='notebook'&&i.id===notebookId);
  if(!notebook || notebook.kind!=='notebook') return null;
  const members=items.filter(i=>i.kind!=='notebook'&&i.notebookId===notebookId);
  return { notebook, ...summarizeLearningState([notebook,...members],today),
    sections:notebook.sections.map(section=>({...section,counts:summarizeLearningState(members.filter(i=>i.kind!=='notebook'&&i.sectionId===section.id),today).totals})),
    recentWrongQuestions:members.filter(i=>i.kind==='mistake').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id)).slice(0,5),
    summaryOnly:true };
}
export function wrongQuestionDetail(row: LearningRecord, timeZone = 'UTC') {
  const summary = projectLearningRecord(row,timeZone);
  if(!summary || summary.kind!=='mistake') return null;
  const p=recordObject(row.payload), problem=questionText(p.problem);
  return { ...summary,problem,hasQuestionText:Boolean(problem),problemTextModified:typeof p.problem==='string' && p.problem.trim()!==problem,chapter:learningText(p.chapter,200),
    chapterDetail:learningText(p.chapterDetail,2000),category:learningText(p.category,200),categoryDetail:learningText(p.categoryDetail,2000),
    takeaway:learningText(p.takeaway,100_000),imagesOmitted:true };
}
