import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { diagramEnabled } from "../shared/runtimeFlags.ts";
import { diagramPromptSuffix } from "../shared/copy/diagram.ts";
import { getStudySystemPrompt, getStudyQuestionExtractionPrompt } from "../cloudflare/compat/_lib/study-prompts.js";
import { validateSpec } from "../shared/diagramSpec.ts";
import { diagramMetrics } from "../scripts/prompt-eval/diagramMetrics.ts";
import { SCENARIOS } from "../scripts/prompt-eval/scenarios.ts";
import { PRESETS } from "./diagram-fixtures.ts";
import { createDiagramStreamFilter } from "../shared/diagramMessage.ts";
import { teammatePrompt } from "../cloudflare/api/teammates/prompt.ts";

test("diagram prompt defaults off and only explicit true enables it", () => {
  for (const value of [undefined, false, true, "false", "1", "TRUE", ""]) assert.equal(diagramEnabled({ DIAGRAM_ENABLED: value }), false);
  assert.equal(diagramEnabled({ DIAGRAM_ENABLED: "true" }), true);
  assert.equal(getStudySystemPrompt("math", "solve")?.includes("## 示意图"), false);
});
test("diagram suffix follows locale and leaves JSON-only modes unchanged", () => {
  for (const mode of ["solve", "explain", "chat"]) {
    const zh = diagramPromptSuffix("general", mode, { diagramsEnabled: true, locale: "zh" });
    const en = diagramPromptSuffix("general", mode, { diagramsEnabled: true, locale: "en" });
    assert.ok(zh.includes("主动画")); assert.ok(en.includes("proactively")); assert.ok(!/[\u3400-\u9fff]/.test(en));
  }
  for (const subject of ["general", "math", "chemistry", "physics", "biology"]) {
    assert.equal(getStudySystemPrompt(subject, "batch_check", null, { diagramsEnabled: true }), getStudySystemPrompt(subject, "batch_check"));
    assert.ok(!getStudyQuestionExtractionPrompt(subject)?.includes("## 示意图"));
  }
});
test("diagram instructions cover plot variables, labels, singularities and only claiming a drawn block",()=>{
  const zh=diagramPromptSuffix("math","solve",{diagramsEnabled:true,locale:"zh"});
  const en=diagramPromptSuffix("math","solve",{diagramsEnabled:true,locale:"en"});
  for(const rule of [/单字母自变量/,/n 或 t/,/fns.*series.*points/,/markers:true.*smooth:false/,/奇点/,/没有实际输出 <diagram> 块/])assert.match(zh,rule);
  for(const rule of [/single-letter variable/,/n or t/,/fns.*series.*points/,/markers:true.*smooth:false/,/singularities/,/actually output a <diagram> block/])assert.match(en,rule);
  const profiles=[{version:1,id:"teacher"},{version:1,id:"mate-00000001"}];
  for(const profile of profiles){const prompt=teammatePrompt(profile as Parameters<typeof teammatePrompt>[0],{diagrams:true});for(const rule of [/single-letter expression variable/,/fns with domain/,/series points with markers:true and smooth:false/,/singularities or undefined intervals/,/actual <diagram> block/])assert.match(prompt,rule);}
});
test("中文提示词逐字照 DIAGRAM_PLAN §7 原文和 §7.1 示例，示例图能通过校验", async () => {
  const plan = await readFile(new URL("../docs/DIAGRAM_PLAN.md", import.meta.url), "utf8");
  const section = plan.slice(plan.indexOf("## 7. 提示词"), plan.indexOf("## 8. 测评"));
  const [original, example] = [...section.matchAll(/```\n([\s\S]*?)\n```/g)].map(match => match[1]);
  const zhPrompt = diagramPromptSuffix("math", "solve", { diagramsEnabled: true, locale: "zh" });
  assert.ok(zhPrompt.includes(original), "§7 原文必须逐字保留");
  assert.ok(zhPrompt.includes(example), "§7.1 示例必须逐字保留");
  for (const locale of ["zh", "en"] as const) {
    const prompt = diagramPromptSuffix("chemistry", "solve", { diagramsEnabled: true, locale });
    const examples = [...prompt.matchAll(/<diagram>(\{"schemaVersion".*?\})<\/diagram>/g)].map(match => match[1]);
    assert.equal(examples.length, 1);
    for (const json of examples) assert.ok(validateSpec(json).ok, json);
    assert.ok(diagramPromptSuffix("chemistry", "explain", { locale }).includes(String.raw`$\ce{`));
    assert.equal(diagramPromptSuffix("math", "solve", { locale }), "");
  }
});
test("six offline metrics retain denominators, count invalid markers and original answer labels", () => {
  const scenario = SCENARIOS.find(s => s.id === "dg-plot-square")!;
  const never = SCENARIOS.find(s => s.id === "dg-nl-never")!;
  const empty = diagramMetrics([]);
  assert.equal(empty.formatValid.rate, null);
  const good = PRESETS.find(p => p.key === "plot")!, leak = PRESETS.find(p => p.key === "leak")!;
  const result = diagramMetrics([
    { scenario, turns: [{ student: good.student, raw: good.reply }] },
    { scenario: { ...scenario, id: "leak" }, turns: [{ student: leak.student, raw: leak.reply }] },
    { scenario: never, turns: [{ student: never.turns[0], raw: '<diagram>{"alt":"bad"}</diagram>' }] },
  ]);
  assert.equal(result.markerAppearance.rate, 1); assert.equal(result.formatValid.rate, 2/3);
  assert.equal(result.typeAndAutomaticRoleCorrect.rate, 1); assert.equal(result.mistakenDrawing.rate, 1);
  assert.equal(result.answerLabelLeakage.rate, 1/3); assert.equal(result.proactiveDrawing.rate, 1);
});
test("handoff has exactly sixteen diagram scenarios with manual attribution surfaced", () => {
  assert.equal(SCENARIOS.filter(s => s.diagram).length, 16);
  const scenario = SCENARIOS.find(s => s.id === "dg-force-incline")!;
  const fixture = PRESETS.find(p => p.key === "incline")!;
  assert.deepEqual(diagramMetrics([{ scenario, turns: [{ student: fixture.student, raw: fixture.reply }] }]).manualRoleReview, [scenario.id]);
});
test("diagram validation preserves escaped explain feedback JSON through every chunk boundary", () => {
  const fixture = PRESETS.find(p => p.key === "plot")!;
  for (const source of [fixture.reply, 'Before<diagram>{"schemaVersion":9,"alt":"Text alternative"}</diagram>After', `<diagram>${JSON.stringify({schemaVersion:1,alt:"Text alternative",padding:"x".repeat(33_000)})}</diagram>`]) {
    const raw = JSON.stringify({ feedback: source, annotations: [] });
    for (let size=1;size<30;size++) {
      const filter=createDiagramStreamFilter({student:fixture.student});let output="";
      for(let i=0;i<raw.length;i+=size)output+=filter.push(raw.slice(i,i+size));
      output+=filter.finish();
      const restored=JSON.parse(output);
      assert.ok(restored.feedback.includes("<diagram>"));assert.deepEqual(restored.annotations,[]);
      assert.ok(!restored.feedback.includes('\\"'));
    }
  }
});
