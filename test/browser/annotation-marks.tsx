import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import WorkingLineTranscript from "../../src/ui/WorkingLineTranscript.tsx";
import MathText from "../../src/ui/MathText.tsx";
import "katex/dist/katex.min.css";
import "../../src/paper-solve.css";
import "../../src/ui/workingLineFlat.css";

// D1-3 批改渲染的浏览器验收：真实对话组件 + 合成对话，不登录、不调用 AI。
// ?scene=chem|math  ?theme=day|night  ?stream=1（第一段之后逐段讲出来）
const fence = (marks: unknown[]) => "```study-marks\n" + JSON.stringify({ marks }) + "\n```\n";
const CHEM_STUDENT = "因为 Cu 的电子比较多。Zn²⁺ 是 3d¹⁰，全满了，所以没有颜色。Cu²⁺ 是 3d⁹，d 轨道有空位，电子可以在 d 轨道之间跃迁，吸收红光，所以看到蓝色。";
const CHEM_REPLY = fence([
  { id: 1, kind: "cross", verdict: "wrong", main: true, quote: "Cu 的电子比较多" },
  { id: 2, kind: "circle", verdict: "right", quote: "有空位" },
  { id: 3, kind: "caret", verdict: "missing", quote: "电子可以在", at: "end", insert: "被水分子分开的" },
  { id: 4, kind: "underline", verdict: "right", quote: "吸收红光，所以看到蓝色" },
]) + [
  "[[mark:1]] 开头这句是这次最要紧的：颜色跟电子“多不多”无关，看的是 d 轨道满没满。Zn²⁺ 3d¹⁰ 全满，Cu²⁺ 3d⁹ 没满，你后面其实已经写对了。",
  "[[mark:2]] “有空位”就是关键，抓得准。",
  "[[mark:3]] 这里漏了一步：孤立的 Cu²⁺ 五个 d 轨道能量一样，水分子围上来以后才分成高低两组，电子才有台阶可跳。",
  "[[mark:4]] 吸收红光、看到互补的蓝色，说得对。",
  "把开头那句改一改？",
].join("\n\n");
const MATH_STUDENT = String.raw`先去括号：$3(x-2)$ 变成 $3x-2$，所以 $3x-2=2x+5$，移项得 $3x-2x=5+2$，最后 $x=7$。`;
const MATH_REPLY = fence([
  { id: 1, kind: "circle", verdict: "wrong", main: true, quote: "$3x-2$" },
  { id: 2, kind: "tick", verdict: "right", quote: "移项得" },
  { id: 3, kind: "wavy", verdict: "wrong", chained: true, quote: "最后 $x=7$" },
]) + [
  "[[mark:1]] 去括号错了：3 要乘进括号里的每一项，$-2 \\times 3 = -6$，应该是 $3x-6$。",
  "[[mark:2]] 移项的方法是对的。",
  "[[mark:3]] 前面错了，结果跟着错：应为 $x=11$。",
].join("\n\n");

const params = new URLSearchParams(location.search);
const scene = params.get("scene") === "math" ? "math" : "chem";
const theme = params.get("theme") === "night" ? "night" : "day";
const reply = scene === "math" ? MATH_REPLY : CHEM_REPLY;
const before = scene === "math"
  ? [{ role: "user", id: "msg-1", text: String.raw`解方程 $3(x-2)=2x+5$`, imageUrls: [] }, { role: "assistant", id: "msg-2", text: "先说说你第一步怎么做？", imageUrls: [] }]
  : [{ role: "user", id: "msg-0", text: "为什么 Cu²⁺ 溶液是蓝色？", imageUrls: [] }, { role: "assistant", id: "msg-1", text: "你先用自己的话说说：为什么 Cu²⁺ 溶液是蓝色，Zn²⁺ 溶液却是无色？", imageUrls: [] }];
const student = { role: "user", id: "msg-3", text: scene === "math" ? MATH_STUDENT : CHEM_STUDENT, imageUrls: [] };

function Harness() {
  const stream = params.get("stream") === "1";
  const fenceEnd = reply.indexOf("```\n", 4) + 4;
  const [length, setLength] = useState(stream ? fenceEnd : reply.length);
  useEffect(() => {
    if (!stream || length >= reply.length) { (window as any).__streamDone = length >= reply.length; return; }
    const timer = setTimeout(() => setLength(n => Math.min(reply.length, n + 6)), 30);
    return () => clearTimeout(timer);
  }, [length, stream]);
  const messages = [...before, student, { role: "assistant", id: "msg-4", text: reply.slice(0, length), imageUrls: [] }];
  return <div className="msc-app" data-theme={theme}>
    <div className="msc-main-column"><main className={scene === "math" ? "msc-page paper-solve-page" : "msc-page"}>
      <WorkingLineTranscript messages={messages} sessionId={`d1-${scene}`} mode={scene === "math" ? "solve" : "chat"} MathText={MathText} />
    </main></div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Harness />);
