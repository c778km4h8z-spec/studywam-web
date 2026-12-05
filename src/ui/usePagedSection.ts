import { useEffect, useState } from "react";
import { clampPage, pageCountFor, sliceForPage } from "./paging.ts";

/**
 * 一段列表的分页状态。错题本和学习卡片都按“每段各自分页”来分，
 * 所以同一页里会有好几个互不影响的实例。
 *
 * resetKey 变化（换科目、改搜索词）时回到第一页；列表变短时自动收到最后一页，
 * 不会停在一个已经不存在的页码上显示空列表。
 */
export default function usePagedSection<T>(items: T[], pageSize: number, resetKey: unknown) {
  const [page, setPage] = useState(1);
  const pageCount = pageCountFor(items.length, pageSize);

  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  useEffect(() => {
    setPage((current) => Math.min(current, pageCount));
  }, [pageCount]);

  const safePage = clampPage(page, pageCount);
  return {
    page: safePage,
    pageCount,
    setPage,
    items: sliceForPage(items, safePage, pageSize),
  };
}
