/** 富文本块的增量 DOM 更新（MathText 用）。 */

function parseBlock(html: string): Element | null {
  const template = document.createElement("template");
  template.innerHTML = html;
  return template.content.childElementCount === 1 && template.content.childNodes.length === 1
    ? template.content.firstElementChild
    : null;
}

/**
 * 把容器里的块从 `previous` 更新成 `next`：只替换文本变了的块，
 * 没变的块（已经排好的段落和公式）保持原 DOM，浏览器不用重算它们的样式和布局。
 * 容器结构和预期不符（被外部改过、块不是单个元素）时退回整段重写。
 */
export function syncRichTextBlocks(container: HTMLElement, previous: readonly string[], next: readonly string[]): void {
  const rewrite = () => { container.innerHTML = next.join(""); };
  if (container.children.length !== previous.length || container.childNodes.length !== previous.length) return rewrite();
  const shared = Math.min(previous.length, next.length);
  for (let i = 0; i < shared; i += 1) {
    if (previous[i] === next[i]) continue;
    const node = parseBlock(next[i]);
    if (!node) return rewrite();
    container.replaceChild(node, container.children[i]);
  }
  while (container.children.length > next.length) container.lastElementChild?.remove();
  for (let i = shared; i < next.length; i += 1) {
    const node = parseBlock(next[i]);
    if (!node) return rewrite();
    container.appendChild(node);
  }
}
