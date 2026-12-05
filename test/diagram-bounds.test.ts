import test from "node:test";
import assert from "node:assert/strict";
import { validateSpec } from "../shared/diagramSpec.ts";
import { projectDiagramMessage } from "../shared/diagramMessage.ts";
import { buildScene } from "../src/ui/diagramScene.ts";
import { PRESETS } from "./diagram-fixtures.ts";

const base = { schemaVersion: 1, title: "Bounds", alt: "Read the text description." };
const fn = { expr: "x", label: "Line", role: "given" };
const plot = { ...base, type: "plot", x: [0, 1], y: [0, 1], fns: [fn] };

test("single-letter plot variables keep their expression and choose a matching default axis", () => {
  const model = { ...plot, x: [1, 9], y: undefined, fns: [{ expr: "0.05/sqrt(n)", label: "Error", role: "given" }] };
  const result = validateSpec(JSON.stringify(model));
  assert.ok(result.ok && result.spec?.type === "plot", result.errors.join());
  assert.equal(result.spec.fns?.[0].expr, "0.05/sqrt(n)");
  assert.equal(result.spec.axes?.x, "n");
  assert.ok(buildScene(result.spec).curves[0].d.includes(" L"));
  const explicit = validateSpec(JSON.stringify({ ...model, axes: { x: "reading" } }));
  assert.equal(explicit.spec?.type === "plot" && explicit.spec.axes?.x, "reading");
  const mixed = validateSpec(JSON.stringify({ ...model, fns: [...model.fns, { expr: "t", label: "Time", role: "given" }] }));
  assert.equal(mixed.spec?.type === "plot" && mixed.spec.axes?.x, "x");
  const baseline = validateSpec(JSON.stringify({ ...model, fns: [...model.fns, { expr: "0", label: "Zero", role: "given" }] }));
  assert.equal(baseline.spec?.type === "plot" && baseline.spec.axes?.x, "n");
  for (const expr of ["x+n", "n+t", "eval(n)"]) assert.ok(validateSpec(JSON.stringify({ ...model, fns: [{ ...model.fns[0], expr }] })).errors.includes("fns[0].expr:invalid_expression"));
});

test("plot labels clip while exact node ids reject, and original student evidence is kept", () => {
  const expr = "0.05/sqrt(n)", label = "Measured displacement uncertainty from nine readings";
  const model = { ...plot, x: [1, 9], y: undefined, axes: { x: "number of individual measurements", y: "displacement uncertainty measured in metres" }, fns: [{ expr, label, role: "student" }] };
  const result = validateSpec(JSON.stringify(model), { student: expr });
  assert.ok(result.ok && result.spec?.type === "plot", result.errors.join());
  assert.equal(result.spec.fns?.[0].role, "student");
  assert.equal(result.spec.fns?.[0].expr, expr);
  for (const fix of ["axes.x:clipped", "axes.y:clipped", "fns[0].label:clipped"]) assert.ok(result.fixes.includes(fix), fix);
  assert.ok(result.spec.axes?.x?.endsWith("…"));
  assert.equal(validateSpec(JSON.stringify(result.spec), { student: expr }).ok, true);
  const graph = { ...base, type: "graph", nodes: [{ id: "a".repeat(33), label: "First" }, { id: "b", label: "Second" }], edges: [{ from: "b", to: "b" }] };
  const invalid = validateSpec(JSON.stringify(graph));
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.includes("nodes[0].id:length"));
  assert.ok(!invalid.fixes.includes("nodes[0].id:clipped"));
  const answerLabel="This long label hides the answer 42";
  const hidden=validateSpec(JSON.stringify({ ...plot, points: [{ x: .5, y: .5, label: answerLabel, role: "given" }] }), { forbid: ["42"] });
  assert.ok(hidden.ok && hidden.spec?.type === "plot");
  assert.equal(hidden.spec.points?.[0].label, "");
  assert.ok(hidden.fixes.includes("points[0]:answer_label_removed"));
});

test("finite number-line points and endpoints outside the axis fail without moving their values", () => {
  for (const addition of [
    { points: [{ at: 10_000_000, open: false, role: "given" }] },
    { intervals: [{ from: -1, to: 1, fromOpen: false, toOpen: true, role: "student" }] },
    { intervals: [{ from: 0, to: 2, fromOpen: true, toOpen: false, role: "given" }] },
  ]) {
    const source = JSON.stringify({ ...base, type: "number_line", range: [0, 1], ...addition });
    const result = validateSpec(source);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some(error => error.includes("outside_range")));
    assert.equal(result.alt, base.alt);
    assert.deepEqual(projectDiagramMessage(`<diagram>${source}</diagram>`).diagrams, [{ at: 0, rejected: true, alt: base.alt }]);
  }
});

test("infinite number-line intervals and actual boundary points retain exact values and roles", () => {
  const result = validateSpec(JSON.stringify({ ...base, type: "number_line", range: [0, 1],
    intervals: [{ from: "-inf", to: 1, fromOpen: true, toOpen: false, role: "student" }],
    points: [{ at: 0, open: true, role: "given" }],
  }));
  assert.ok(result.ok && result.spec?.type === "number_line");
  assert.equal(result.spec.intervals?.[0].from, "-inf");
  assert.equal(result.spec.intervals?.[0].to, 1);
  assert.equal(result.spec.intervals?.[0].role, "student");
  assert.equal(result.spec.points?.[0].at, 0);
  const scene = buildScene(result.spec);
  assert.ok(scene.strokes.some(path => path.dash === "7 5"));
});

test("plot points, difference brackets and guide lines must fit explicit axes", () => {
  for (const addition of [
    { points: [{ x: 10_000_000, y: 0, role: "given" }] },
    { points: [{ x: 0, y: 10_000_000, role: "student" }] },
    { vlines: [{ x: -1 }] },
    { gap: { x: 2, from: 0, to: 1, text: "Gap" } },
    { gap: { x: 0.5, from: -1, to: 1, text: "Gap" } },
    { gap: { x: 0.5, from: 0, to: 2, text: "Gap" } },
  ]) {
    const result = validateSpec(JSON.stringify({ ...plot, ...addition }));
    assert.equal(result.ok, false);
    assert.equal(result.alt, base.alt);
    assert.ok(result.errors.some(error => error.includes("outside_range")));
  }
});

test("automatic vertical bounds keep required point and gap decorations visible", () => {
  const result = validateSpec(JSON.stringify({ ...plot, y: undefined,
    points: [{ x: 0.5, y: 10_000_000, role: "given" }],
    gap: { x: 0.5, from: -10_000_000, to: 10_000_000, text: "Gap" },
  }));
  assert.ok(result.ok && result.spec);
  const scene = buildScene(result.spec);
  assert.ok(scene.dots.length > 0);
  for (const dot of scene.dots) assert.ok(+dot.cy >= scene.clip.y && +dot.cy <= scene.clip.y + scene.clip.h);
  const gap = scene.plain.at(-1)!;
  const ys = [...gap.d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(match => Number(match[2]));
  assert.equal(ys.length, 2);
  for (const y of ys) assert.ok(y >= scene.clip.y && y <= scene.clip.y + scene.clip.h);
});

test("series markers outside explicit axes are omitted while the curve keeps its coordinates", () => {
  const result = validateSpec(JSON.stringify({ ...plot, fns: [], series: [{
    label: "Measured", role: "given", smooth: false, markers: true,
    points: [[-1, 0.5], [0.5, 0.5], [10_000_000, 10_000_000]],
  }] }));
  assert.ok(result.ok && result.spec);
  const scene = buildScene(result.spec);
  assert.equal(scene.dots.length, 1);
  assert.equal(scene.dots[0].cx, "242");
  assert.ok(scene.curves[0].d.includes("3920000046"), "the clipped curve retains the supplied far point instead of clamping its value");
});

test("wholly off-axis series data does not flatten the visible function or markers", () => {
  const scene=(points:number[][])=>{
    const result=validateSpec(JSON.stringify({...plot,y:undefined,series:[{label:"Measured",role:"given",smooth:false,markers:true,points}]}));
    assert.ok(result.ok&&result.spec);return buildScene(result.spec);
  };
  const baseline=scene([[0,0],[1,1]]),outside=scene([[0,0],[1,1],[10_000_000,10_000_000]]);
  assert.deepEqual(outside.curves[0],baseline.curves[0]);
  assert.deepEqual(outside.texts,baseline.texts);
  assert.deepEqual(outside.dots,baseline.dots);
});

test("automatic vertical bounds include line segments crossing both horizontal boundaries", () => {
  const result=validateSpec(JSON.stringify({...plot,y:undefined,series:[{
    label:"Measured",role:"given",smooth:false,markers:true,points:[[-1,100],[2,100]],
  }]}));
  assert.ok(result.ok&&result.spec);const scene=buildScene(result.spec);
  assert.equal(scene.dots.length,0);
  const ys=[...scene.curves[1].d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(match=>Number(match[2]));
  assert.equal(ys.length,2);
  ys.forEach(y=>assert.ok(y>=scene.clip.y&&y<=scene.clip.y+scene.clip.h));
  assert.ok(scene.texts.some(text=>Number(text.t.replace("−","-"))>=100));
});

test("automatic vertical bounds include the visible portion of smooth crossing segments", () => {
  const result=validateSpec(JSON.stringify({...plot,y:undefined,series:[{
    label:"Measured",role:"given",smooth:true,markers:true,points:[[-2,100],[-1,100],[2,100],[3,100]],
  }]}));
  assert.ok(result.ok&&result.spec);const scene=buildScene(result.spec);
  assert.equal(scene.dots.length,0);
  assert.ok(scene.curves[1].d.includes(" C"));
  const ys=[...scene.curves[1].d.matchAll(/(?:[MC]| )(-?[\d.]+) (-?[\d.]+)/g)].map(match=>Number(match[2]));
  assert.ok(ys.length>4);
  ys.forEach(y=>assert.ok(y>=scene.clip.y&&y<=scene.clip.y+scene.clip.h));
});

test("automatic vertical bounds include smooth extrema even when every point is on-axis", () => {
  const result=validateSpec(JSON.stringify({...plot,x:[0,3],y:undefined,fns:[],series:[{
    label:"Measured",role:"given",smooth:true,markers:true,points:[[0,0],[1,1],[2,1],[3,0]],
  }]}));
  assert.ok(result.ok&&result.spec);const scene=buildScene(result.spec);
  const middle=scene.curves[0].d.match(/ C(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/g)![1];
  const numbers=middle.slice(2).split(" ").map(Number);
  // The middle cubic reaches y=1.125 at t=.5, above both supplied y=1 points.
  const startY=Number(scene.dots[1].cy),peakY=(startY+3*numbers[1]+3*numbers[3]+numbers[5])/8;
  assert.ok(peakY>=20,"the actual curve peak fits inside the stated plot area");
  assert.ok(peakY<startY,"smoothing preserves its real peak instead of flattening data");
});

test("function validation uses the renderer's supported magnitude and visible domain", () => {
  assert.equal(validateSpec(JSON.stringify({ ...plot, y: undefined, fns: [{ ...fn, expr: "100000000" }] })).ok, false);
  const supported = validateSpec(JSON.stringify({ ...plot, y: undefined, fns: [{ ...fn, expr: "10000000" }] }));
  assert.ok(supported.ok && supported.spec);
  assert.ok(buildScene(supported.spec).curves[0].d.includes("M"));
  assert.equal(validateSpec(JSON.stringify({ ...plot, fns: [{ ...fn, domain: [2, 3] }] })).ok, false);
  assert.equal(validateSpec(JSON.stringify({ ...plot, fns: [{ ...fn, expr: "sqrt(x-2)", domain: [0, 4] }] })).ok, false);
});

test("function validation rejects sampling-grid poles instead of accepting an invisible curve", () => {
  for(const expr of ["1/sin(400*pi*x)","100/(1-cos(400*pi*x))","1/sin(399*pi*x)"]){
    const source=JSON.stringify({...plot,y:undefined,fns:[{...fn,expr}]});
    const result=validateSpec(source);
    assert.equal(result.ok,false,expr);
    assert.equal(result.alt,base.alt);
    assert.deepEqual(projectDiagramMessage(`<diagram>${source}</diagram>`).diagrams,[{at:0,rejected:true,alt:base.alt}]);
  }
  const supported=validateSpec(JSON.stringify({...plot,y:undefined,fns:[{...fn,expr:"sin(2*pi*x)"}]}));
  assert.ok(supported.ok&&supported.spec);
  assert.ok(buildScene(supported.spec).curves[0].d.includes(" L"));
});

test("dense visible oscillations refuse an unreliable sampled drawing with its text alternative", () => {
  for(const expr of ["sin(400*pi*x)","sin(800*pi*x)","sin(1600*pi*x)","cos(400*pi*x)","sin(400*pi*x+pi/4)","abs(sin(400*pi*x))","x+sin(400*pi*x)","tan(400*pi*x)","sin(319200*pi*x)"]){
    const source=JSON.stringify({...plot,y:undefined,fns:[{...fn,expr}]});
    const result=validateSpec(source);
    assert.equal(result.ok,false,expr);
    assert.ok(result.errors.some(error=>error.endsWith(":undersampled")),expr);
    assert.deepEqual(projectDiagramMessage(`<diagram>${source}</diagram>`).diagrams,[{at:0,rejected:true,alt:base.alt}]);
  }
});

test("sampling reliability uses actual axes for small-amplitude aliases", () => {
  const result=validateSpec(JSON.stringify({...plot,y:[-.001,.001],fns:[{...fn,expr:"0.001*sin(400*pi*x)"}]}));
  assert.equal(result.ok,false);
  assert.ok(result.errors.some(error=>error.endsWith(":undersampled")));
  const belowResolution=validateSpec(JSON.stringify({...plot,y:[0,1.2],fns:[{...fn,expr:"x+0.001*sin(400*pi*x)"}]}));
  assert.ok(belowResolution.ok&&belowResolution.spec);
});

test("resolved waves, corners, domain edges and ordinary asymptotes remain drawable", () => {
  for(const item of [
    {expr:"sin(314*x)",x:[0,1]}, {expr:"sin(30*x)",x:[0,10]},
    {expr:"sin(400*pi*x)",x:[0,1],domain:[0,.01]},
    {expr:"1/x",x:[-2,2],y:[-10,10]}, {expr:"1/(x-.001)",x:[-1,1]},
    {expr:"sqrt(x)",x:[0,1]}, {expr:"sqrt(x)",x:[-1,4]},
    {expr:"ln(x)",x:[0,2]}, {expr:"tan(x)",x:[-4,4]},
    {expr:"abs(x-.501)",x:[0,1]}, {expr:"abs(x)/x",x:[-1,1]},
    {expr:"x^3-2*x",x:[-2,2]},
  ]){
    const result=validateSpec(JSON.stringify({...plot,x:item.x,y:item.y,fns:[{...fn,expr:item.expr,...(item.domain?{domain:item.domain}:{})}]}));
    assert.ok(result.ok&&result.spec,`${item.expr}: ${result.errors}`);
    const scene=buildScene(result.spec);
    assert.ok(scene.curves[0].d.includes(" L"),item.expr);
    assert.ok(!/NaN|Infinity/.test(JSON.stringify(scene)));
  }
});

test("large nearly constant values do not create numerical sampling failures", () => {
  for(const expr of ["9999999+0.000001*x","9999999+0.000000001*x"]){
    const result=validateSpec(JSON.stringify({...plot,y:[9999998.9999,9999999.0001],fns:[{...fn,expr}]}));
    assert.ok(result.ok&&result.spec,`${expr}: ${result.errors}`);
    assert.ok(buildScene(result.spec).curves[0].d.includes(" L"));
  }
});

test("visible shifted poles and step discontinuities break unsafe connecting segments", () => {
  for(const pole of [.501,.333,.749])for(const [expr,y] of [[`1/(x-${pole})`,[-1000,1000]],[`abs(x-${pole})/(x-${pole})`,[-2,2]]] as const){
    const result=validateSpec(JSON.stringify({...plot,y,fns:[{...fn,expr}]}));
    assert.ok(result.ok&&result.spec,`${expr}: ${result.errors}`);
    const curve=buildScene(result.spec).curves[0].d,poleX=46+392*pole;
    let previousX:number|undefined;
    for(const match of curve.matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)){
      const x=Number(match[2]);
      assert.ok(!(match[1]==="L"&&previousX!==undefined&&previousX<poleX&&x>poleX),`${expr} bridges its discontinuity`);
      previousX=x;
    }
    assert.ok(curve.includes(" L"),"the resolved branches still draw");
  }
});

test("narrow responsive scenes keep ordinary curves and break shifted discontinuities", () => {
  for(const width of [220,320,460])for(const expr of ["sin(30*x)","1/(x-.501)","abs(x-.501)/(x-.501)"]){
    const source=JSON.stringify({...plot,y:expr.startsWith("1/")?[-1000,1000]:[-2,2],fns:[{...fn,expr}]});
    const result=validateSpec(source);assert.ok(result.ok&&result.spec,`${width}: ${expr}: ${result.errors}`);
    const scene=buildScene(result.spec,{width});
    assert.equal(scene.w,width);
    assert.ok(scene.texts.every(text=>text.size>=15),"responsive labels retain their accepted sizes");
    assert.ok(scene.curves[0].d.includes(" L"));
    if(expr.startsWith("sin"))continue;
    const poleX=46+(width-68)*.501;let previousX:number|undefined;
    for(const match of scene.curves[0].d.matchAll(/([ML])(-?[\d.]+) (-?[\d.]+)/g)){
      const x=Number(match[2]);
      assert.ok(!(match[1]==="L"&&previousX!==undefined&&previousX<poleX&&x>poleX),`${width}: ${expr} bridges its discontinuity`);
      previousX=x;
    }
  }
});

test("mixed plots identify the unresolved function and retain practice-answer protections", () => {
  const mixed=JSON.stringify({...plot,y:undefined,fns:[fn,{...fn,expr:"sin(400*pi*x)"}]});
  const rejected=validateSpec(mixed);
  assert.equal(rejected.ok,false);
  assert.ok(rejected.errors.includes("fns[1].expr:undersampled"));
  assert.equal(rejected.errors.some(error=>error.startsWith("fns[0].expr:")),false);
  const source=JSON.stringify({...plot,y:undefined,fns:[{...fn,expr:"x^2-2*x+3"},{...fn,expr:"2*x+1",role:"student"}],
    points:[{x:.5,y:2.25,label:"Vertex (1, 2)",role:"given"}],
    vlines:[{x:.5,label:"x=1"}],
  });
  const result=validateSpec(source,{student:"I wrote 2*x+1.",forbid:["(1, 2)","x=1"]});
  assert.ok(result.ok&&result.spec?.type==="plot");
  assert.equal(result.spec.points?.[0].label,"");assert.equal(result.spec.vlines?.[0].label,"");
  assert.equal(result.spec.fns?.[1].role,"student");
  for(const width of [220,320,460]){
    const scene=buildScene(result.spec,{width});
    assert.equal(scene.curves.length,2);assert.ok(scene.curves.every(curve=>curve.d.includes(" L")));
    assert.equal(scene.curves[1].dash,"7 5");
    assert.ok(!/NaN|Infinity/.test(JSON.stringify(scene)));
  }
});

test("existing eight accepted scenes preserve bounded coordinates and manual interval/force roles", () => {
  for (const preset of PRESETS.filter(item => !["stream", "bad"].includes(item.key))) {
    const projected = projectDiagramMessage(preset.reply, { student: preset.student, forbid: preset.forbid.split("\n") });
    assert.ok(projected.diagrams?.[0].spec, preset.key);
    assert.ok(!/NaN|Infinity/.test(JSON.stringify(buildScene(projected.diagrams[0].spec))), preset.key);
  }
});
