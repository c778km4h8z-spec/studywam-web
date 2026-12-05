import { useEffect, useState } from "react";
import { parsePageInput } from "./paging.ts";
import { uiCopy } from "../copy/ui.ts";

/**
 * 上一页 / 下一页 + 直接输入页码。
 *
 * 只有一页时不渲染，列表短的时候界面保持原样。页码输入框是“草稿态”：
 * 输入过程中不跳页，回车或失焦才生效，并夹到 1…pageCount，避免边打字
 * 边翻页。
 */
export default function Pagination({
  page,
  pageCount,
  onChange,
  label,
  idPrefix,
}: {
  page: number;
  pageCount: number;
  onChange: (page: number) => void;
  label: string;
  idPrefix: string;
}) {
  const [draft, setDraft] = useState(String(page));

  useEffect(() => {
    setDraft(String(page));
  }, [page]);

  if (pageCount <= 1) return null;

  const commit = () => {
    const next = parsePageInput(draft, pageCount);
    if (next === null) {
      setDraft(String(page));
      return;
    }
    setDraft(String(next));
    if (next !== page) onChange(next);
  };

  return (
    <nav className="msc-pagination msc-pagination-tabular" aria-label={uiCopy.pagination(label)}>
      <button
        type="button"
        className="msc-btn msc-btn-ghost msc-btn-sm"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        {uiCopy.previousPage}
      </button>

      <span className="msc-pagination-jump">
        {uiCopy.pageBefore}
        <input
          id={`${idPrefix}-page-input`}
          className="msc-input msc-pagination-input"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={draft}
          aria-label={uiCopy.pageInput(label, pageCount)}
          onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ""))}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          }}
        />
        {uiCopy.pageAfter(pageCount)}
      </span>

      <button
        type="button"
        className="msc-btn msc-btn-ghost msc-btn-sm"
        disabled={page >= pageCount}
        onClick={() => onChange(page + 1)}
      >
        {uiCopy.nextPage}
      </button>
    </nav>
  );
}
