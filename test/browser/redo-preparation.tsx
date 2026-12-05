import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import RedoPreparation from "../../src/solve/RedoPreparation.tsx";
import MathText from "../../src/ui/MathText.tsx";

const problem = String.raw`第 3 题：3. The matrix $X=\begin{pmatrix}2&0&0\\-1&0&-1\\1&0&1\end{pmatrix}$. Try to guess a formula for $X^n$ ($n\in\mathbb N$).

[我的作答] $X^2=\begin{pmatrix}4&0&0\\-3&0&-1\\3&0&1\end{pmatrix}$，$X^3=\begin{pmatrix}8&0&0\\-7&0&-1\\7&0&1\end{pmatrix}$。猜测 $X^n=\begin{pmatrix}2^n&0&0\\-(2^n-1)&0&-1\\2^n-1&0&1\end{pmatrix}$。

备注：输入 a/b 时应显示为上下分式；也可以直接使用 < > { } [ ]。这是一段较长的题面，用来验证编辑状态在手机和桌面窗口里都能完整滚动到下方操作区。`;

function Harness() {
  return (
    <RedoPreparation
      problemText={problem}
      problemImages={[]}
      redoTag="未分类 · 第 2 次重做"
      redoRecall=""
      editingProblem
      MathText={MathText}
      onChangeProblem={() => {}}
      onChangeRecall={() => {}}
      onToggleEdit={() => {}}
      onStart={() => {}}
      onBack={() => {}}
      onSwitch={() => {}}
    />
  );
}

const mount = document.querySelector(".msc-welcome-copy");
if (!mount) throw new Error("缺少重做准备态挂载点");
createRoot(mount).render(<Harness />);

const scroll = document.querySelector(".msc-welcome-scroll");
if (scroll) {
  (window as unknown as { __redoScrollMetrics?: unknown }).__redoScrollMetrics = () => ({
    clientHeight: scroll.clientHeight,
    scrollHeight: scroll.scrollHeight,
    canScroll: scroll.scrollHeight > scroll.clientHeight,
    startButtonVisible: Boolean(document.querySelector(".msc-redo-start")),
    hasRawTextarea: Boolean(document.querySelector(".msc-visual-math-formula-editor textarea")),
  });
}
