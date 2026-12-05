// 分页的纯计算部分。
//
// 单独抽出来是因为组件本身在这个仓库里跑不了渲染测试（node_modules 里的
// vite/rolldown 是原生二进制），而“翻页翻到空页”“输入 0 或 999 页”这类
// 边界恰恰是最容易出错、也最该被测到的地方。

/** 总是至少 1 页：空列表也要有第 1 页，否则页码会算成 0。 */
export function pageCountFor(total: number, pageSize: number): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/** 把任意页码夹进 1…pageCount，非法输入退回第 1 页。 */
export function clampPage(page: number, pageCount: number): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(Math.trunc(page), 1), Math.max(1, pageCount));
}

export function sliceForPage<T>(items: T[], page: number, pageSize: number): T[] {
  const safe = clampPage(page, pageCountFor(items.length, pageSize));
  const start = (safe - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

/** 页码输入框：解析不出数字就返回 null（调用方保持原页码不动）。 */
export function parsePageInput(value: unknown, pageCount: number): number | null {
  const parsed = Number.parseInt(String(value ?? "").trim(), 10);
  if (!Number.isFinite(parsed)) return null;
  return clampPage(parsed, pageCount);
}
