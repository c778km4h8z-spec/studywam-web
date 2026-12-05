import { useEffect, useRef, useState, type FormEvent } from "react";
import { notionCopy } from "../copy/notion.ts";
import { intlLocale } from "../i18n/locale.ts";
import { NOTION_IMPORT_LIMITS } from "../../shared/notion.ts";
import { notionImportSkipTotal, type NotionImportCandidate, type NotionImportSearchHit } from "../../shared/notionImport.ts";
import {
  assertNotionRequestCurrent, applyNotionImport, previewNotionImport, searchNotionPages,
  type NotionImportPreview, type NotionImportResult, type NotionRequestOptions,
} from "./notionApi.ts";
import { allCandidateIds, selectedCandidates, skipDetail, toggleCandidate, togglePage } from "./notionLogic.ts";
import "./notion.css";

const copy = notionCopy.import;

type Step = "search" | "preview" | "done";

function formatEdited(value: string | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return copy.lastEdited(new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium" }).format(date));
}

function CandidateBody({ candidate }: { candidate: NotionImportCandidate }) {
  return (
    <div className="notion-candidate-body">
      {candidate.type === "memory" && <p className="notion-candidate-text">{candidate.content}</p>}
      {candidate.type === "exam" && <>
        <p className="notion-candidate-text">{candidate.title}</p>
        <p className="notion-meta">{copy.examDate(candidate.examDate)}</p>
        {candidate.scope && <p className="notion-meta">{copy.scope(candidate.scope)}</p>}
      </>}
      {candidate.type === "task" && <>
        <p className="notion-candidate-text">{candidate.title}</p>
        <p className="notion-meta">{copy.dueDate(candidate.dueDate)}</p>
      </>}
      {candidate.subject && <p className="notion-meta">{copy.subject(candidate.subject)}</p>}
    </div>
  );
}

/** 卡片内的内联导入面板：搜索 → 勾选页面 → 预览（完整显示每条）→ 确认导入。不是新路由，也不是整页弹层。 */
export default function NotionImportPanel({ getOptions }: { getOptions: () => NotionRequestOptions }) {
  const [step, setStep] = useState<Step>("search");
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<NotionImportSearchHit[] | null>(null);
  const [pages, setPages] = useState<string[]>([]);
  const [preview, setPreview] = useState<NotionImportPreview | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [result, setResult] = useState<NotionImportResult | null>(null);
  const [busy, setBusy] = useState<"" | "search" | "preview" | "apply">("");
  const [error, setError] = useState("");

  const lifetimeRef = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetimeRef.current = controller;
    return () => { controller.abort(); if (lifetimeRef.current === controller) lifetimeRef.current = null; };
  }, []);

  const guard = async <T,>(kind: "search" | "preview" | "apply", task: (options: NotionRequestOptions) => Promise<T>, apply: (value: T) => void) => {
    const controller = lifetimeRef.current;
    if (!controller) return;
    let options: NotionRequestOptions;
    try {
      const parent = getOptions();
      options = { ...parent, signal: parent.signal ? AbortSignal.any([parent.signal, controller.signal]) : controller.signal,
        isCurrent: () => lifetimeRef.current === controller && !controller.signal.aborted && parent.isCurrent() };
      assertNotionRequestCurrent(options);
    } catch { return; }
    setBusy(kind); setError("");
    try {
      const value = await task(options);
      assertNotionRequestCurrent(options);
      apply(value);
    } catch (cause) {
      if (options.isCurrent() && !options.signal?.aborted && (cause as { name?: unknown })?.name !== "AbortError") {
        setError(cause instanceof Error && cause.message ? cause.message : notionCopy.actionFailed);
      }
    } finally { if (options.isCurrent() && !options.signal?.aborted) setBusy(""); }
  };

  const search = (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (!text || busy) return;
    void guard("search", options => searchNotionPages(text, options), setHits);
  };
  const runPreview = () => {
    if (!pages.length || busy) return;
    void guard("preview", options => previewNotionImport(pages, options), next => {
      setPreview(next); setChosen(allCandidateIds(next.candidates)); setStep("preview");
    });
  };
  const runApply = () => {
    if (!preview || !chosen.length || busy) return;
    void guard("apply", options => applyNotionImport(preview.previewToken, selectedCandidates(preview.candidates, chosen), options), next => {
      setResult(next); setStep("done");
    });
  };
  const restart = () => { setStep("search"); setPreview(null); setChosen([]); setResult(null); setPages([]); setHits(null); setQuery(""); setError(""); };

  return (
    <section className="notion-import" aria-labelledby="notion-import-title">
      <h3 id="notion-import-title">{copy.heading}</h3>

      {step === "search" && <>
        <form className="notion-search" onSubmit={search}>
          <input className="msc-input notion-search-input" type="search" value={query} maxLength={200} disabled={busy !== ""}
            aria-label={copy.searchLabel} placeholder={copy.searchPlaceholder} onChange={(event) => setQuery(event.target.value)} />
          <button type="submit" className="msc-btn msc-btn-secondary" disabled={busy !== "" || !query.trim()}>
            {busy === "search" ? copy.searching : copy.search}
          </button>
        </form>
        {hits && hits.length === 0 && <p className="notion-meta" role="status">{copy.noResults}</p>}
        {hits && hits.length > 0 && <>
          <p className="notion-meta">{copy.pickHint(NOTION_IMPORT_LIMITS.maxPages)}</p>
          <ul className="notion-list">
            {hits.map((hit) => {
              const title = hit.title || copy.untitled;
              const checked = pages.includes(hit.id);
              return (
                <li key={hit.id} className="notion-row">
                  <label>
                    <input type="checkbox" checked={checked} aria-label={copy.pageCheckbox(title)}
                      disabled={!checked && pages.length >= NOTION_IMPORT_LIMITS.maxPages}
                      onChange={() => setPages((current) => togglePage(current, hit.id))} />
                    <span className="notion-row-title">{title}</span>
                    {formatEdited(hit.lastEdited) && <span className="notion-meta">{formatEdited(hit.lastEdited)}</span>}
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="notion-actions">
            <span className="notion-meta">{copy.pickedCount(pages.length, NOTION_IMPORT_LIMITS.maxPages)}</span>
            <button type="button" className="msc-btn msc-btn-primary" disabled={busy !== "" || pages.length === 0} onClick={runPreview}>
              {busy === "preview" ? copy.previewing : copy.preview}
            </button>
          </div>
        </>}
      </>}

      {step === "preview" && preview && <>
        <p className="notion-meta">{copy.previewHeading}</p>
        <p className="notion-meta">{copy.previewNote}</p>
        {preview.truncated && <p className="notion-meta" role="status">{copy.truncatedNote}</p>}
        {preview.featuresOff && <p className="notion-meta">{copy.featuresOff}</p>}
        {preview.candidates.length === 0 ? <p className="notion-meta" role="status">{copy.emptyCandidates}</p> : <>
          <div className="notion-actions">
            <span className="notion-meta" role="status">{copy.selectedCount(chosen.length, preview.candidates.length)}</span>
            <span className="notion-actions-inline">
              <button type="button" className="msc-btn msc-btn-text" onClick={() => setChosen(allCandidateIds(preview.candidates))}>{copy.selectAll}</button>
              <button type="button" className="msc-btn msc-btn-text" onClick={() => setChosen([])}>{copy.selectNone}</button>
            </span>
          </div>
          <ul className="notion-list">
            {preview.candidates.map((candidate) => {
              const label = copy.typeLabels[candidate.type];
              return (
                <li key={candidate.id} className="notion-row notion-candidate" data-type={candidate.type}>
                  <label>
                    <input type="checkbox" checked={chosen.includes(candidate.id)} aria-label={copy.candidateCheckbox(label)}
                      onChange={() => setChosen((current) => toggleCandidate(current, candidate.id))} />
                    <span className="notion-tag">{label}</span>
                    <CandidateBody candidate={candidate} />
                  </label>
                </li>
              );
            })}
          </ul>
        </>}
        <div className="notion-actions">
          <button type="button" className="msc-btn msc-btn-text" disabled={busy !== ""} onClick={() => { setStep("search"); setPreview(null); setError(""); }}>{copy.back}</button>
          <button type="button" className="msc-btn msc-btn-primary" disabled={busy !== "" || chosen.length === 0} onClick={runApply}>
            {busy === "apply" ? copy.applying : copy.apply(chosen.length)}
          </button>
        </div>
      </>}

      {step === "done" && result && <>
        <p role="status">{copy.done(result.imported.memories, result.imported.exams, result.imported.tasks)}</p>
        {notionImportSkipTotal(result.skipped) > 0 && <p className="notion-meta">{copy.skipped(notionImportSkipTotal(result.skipped), skipDetail(result.skipped))}</p>}
        <div className="notion-actions">
          <button type="button" className="msc-btn msc-btn-secondary" onClick={restart}>{copy.again}</button>
        </div>
      </>}

      {error && <p className="notion-error" role="alert">{error}</p>}
    </section>
  );
}
