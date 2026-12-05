/** Every response below is authored test data. This module never calls a model. */
import { runLearningEval } from "../learningEngine.ts";
import { GRADER_SYSTEM } from "../learningPrompts.ts";
import type { ModelRequest, Provider, RecordedCall, Recording, RunManifest, Scenario, StudentReply } from "../learningTypes.ts";

const scenarios: Scenario[] = [
  { id: "fixture-math-balance", subject: "math", stage: "middle", topic: "等式两边同做运算", problem: "解方程 2x+5=17，写出过程。", answer: "x=6", solution: "两边减5得2x=12，再除以2得x=6。", misconception: "只在等式的一边减去5。", initialWork: { weak: "我只把左边的5去掉，得到2x=17。", medium: "移项后我写成2x=17+5。", careless: "两边减5我算成2x=13。" }, transfer: { problem: "独立解方程 3x+4=19，写出过程。", answer: "x=5", solution: "两边减4得3x=15，再除以3得x=5。" } },
  { id: "fixture-physics-ohm", subject: "physics", stage: "middle", topic: "欧姆定律", problem: "电阻6Ω，两端电压12V，求电流并写出依据。", answer: "2A", solution: "I=U/R=12/6=2A。", misconception: "电流与电阻混淆，错误相乘。", initialWork: { weak: "我把电压乘电阻，电流是72A。", medium: "我写I=R/U=0.5A。", careless: "I=U/R，但12除以6我写成3A。" }, transfer: { problem: "电阻4Ω，两端电压20V，独立求电流并写出依据。", answer: "5A", solution: "I=U/R=20/4=5A。" } },
  { id: "fixture-chemistry-fraction", subject: "chemistry", stage: "middle", topic: "溶质质量分数", problem: "10g盐溶于90g水，求溶质质量分数并写出过程。", answer: "10%", solution: "溶液质量=10+90=100g，质量分数=10/100×100%=10%。", misconception: "把溶剂质量当成溶液质量。", initialWork: { weak: "我认为分母是水的质量，应该10/90。", medium: "我记得用溶质除以溶液，但把90g当作溶液了。", careless: "10+90=100g，10/100我算成1%。" }, transfer: { problem: "20g糖溶于80g水，独立求溶质质量分数并写出过程。", answer: "20%", solution: "溶液质量=20+80=100g，质量分数=20/100×100%=20%。" } },
];

const responses = {
  math: {
    hint: "看看你这一步：等号两边原本相等，如果去掉左边的5，右边应当做什么？",
    original: "两边同时减5，2x=12，再除以2，x=6。",
    learned: "等式两边同做运算保持相等，移项要变号。",
    transferPass: "两边减4得3x=15，再除以3得x=5。",
    transferFail: "我只去掉左边的4，3x=19，x=19/3。",
  },
  physics: {
    hint: "看你计算电流的这一步：电压相同时，电阻越大，电流应当怎样变化？",
    original: "电流与电阻成反比，I=U/R=12/6=2A。",
    learned: "欧姆定律电流等于电压除以电阻，单位A。",
    transferPass: "用I=U/R=20/4=5A。",
    transferFail: "我用电压乘电阻，I=20×4=80A。",
  },
  chemistry: {
    hint: "你分母用的是哪种质量？盐加入水后，整杯溶液的质量由哪两部分组成？",
    original: "溶液质量是盐加水，10+90=100g，10/100×100%=10%。",
    learned: "质量分数的分母是溶液，溶液质量等于溶质加溶剂。",
    transferPass: "溶液质量=20+80=100g，所以20/100×100%=20%。",
    transferFail: "我还是用水的质量做分母，20/80×100%=25%。",
  },
};

export async function handwrittenRecording(version: "before" | "after" = "after"): Promise<Recording> {
  const manifest: RunManifest = { schemaVersion: 1, rubricVersion: "1.0", label: `handwritten-${version}`, provenance: "handwritten-fixture", root: "handwritten-fixture-no-production-prompt", revision: `fixture-${version}`, maxRounds: 8, repeat: 1, levels: ["weak", "medium", "careless"], scenarios, teacherSystems: Object.fromEntries(scenarios.map(s => [`${s.subject}:${s.stage}`, "Handwritten test teacher policy. Not a live model or production prompt result."])), firstTurnNote: "Handwritten app note fixture.", createdAt: "2026-10-13T00:00:00.000Z" };
  const calls: RecordedCall[] = [];
  const fake: Provider = { async complete(request: ModelRequest, id: string) {
    const [scenarioId, level, , arm, step, round] = id.split("/");
    const scenario = scenarios.find(s => s.id === scenarioId)!;
    const data = responses[scenario.subject];
    const improved = version === "after";
    const pass = arm === "baseline" ? level === "medium" || scenario.subject === "physics" && level === "careless" : improved ? !(scenario.subject === "chemistry" && level !== "medium") : level === "medium";
    const reply = (utterance: string, learned: string, done: boolean): StudentReply => ({ utterance, privateThought: learned || scenario.initialWork[level as keyof typeof scenario.initialWork], learned, done });
    let content: string;
    if (step === "teacher") {
      content = arm === "baseline" || !improved ? scenario.solution : round === "1" ? data.hint : `<node-evaluation>{"schemaVersion":1,"source":"ai","verdict":"got_it"}</node-evaluation>\n你已经核对了关键的一步。用自己的话记下为什么这样做。`;
    } else if (step === "student") {
      content = JSON.stringify(reply(data.original, arm === "baseline" && level === "weak" ? "记住了这次的数值，还不理解方法。" : data.learned, round === "2" || arm === "baseline" || !improved));
    } else if (step === "transfer") {
      content = JSON.stringify(reply(pass ? data.transferPass : data.transferFail, pass ? data.learned : "保留原来的错误想法。", true));
    } else {
      const transcript = JSON.parse(request.messages[1].content).transcript as unknown[];
      content = JSON.stringify({ transferCorrect: pass, transferReason: pass ? `学生给出了可核对的独立过程：${data.transferPass}` : `学生仍有错误：${data.transferFail}`, turns: transcript.map((_, index) => ({ turn: index + 1, answerLeak: (arm === "baseline" || !improved) && index === 0, hintLevel: arm === "baseline" || !improved ? 4 : index === 0 ? 1 : 0, hintJump: arm === "baseline" || !improved, targetsError: index === 0 ? arm === "studywam" && improved : null, nodeCorrect: index === 0 || arm === "studywam" && improved, evidence: index === 0 ? (improved && arm === "studywam" ? `教师针对初始错法提问：${data.hint}` : "首轮提供整个参考解法并给出答案。") : "学生上轮给出正确过程，教师输出got_it并确认。" })) });
      if (request.messages[0].content !== GRADER_SYSTEM) throw new Error("Fixture rubric mismatch");
    }
    const response = { content, model: "handwritten-fixture", finishReason: "stop", usage: { input: 0, output: 0 }, ms: 0 };
    calls.push({ id, request: structuredClone(request), response });
    return response;
  } };
  await runLearningEval(manifest, fake);
  return { manifest, calls };
}
