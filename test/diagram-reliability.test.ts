import test from "node:test";
import assert from "node:assert/strict";
import { isDiagramSample, validateSpec, type PlotSpec } from "../shared/diagramSpec.ts";
import { buildScene } from "../src/ui/diagramScene.ts";
import { assessPlotSampling, samplePlotFunction, sampleRenderedFunction, MAX_PLOT_FUNCTION_EVALUATIONS, MAX_PLOT_EVALUATIONS, type PlotSamplingCandidate } from "../shared/diagramSampling.ts";

const plot:PlotSpec={schemaVersion:1,type:"plot",title:"Budget",alt:"A bounded sampling check.",x:[0,1],fns:[{expr:"x",label:"Line",role:"given"}]};

test("sparse sqrt domains narrow once, stay inside explicit bounds and revalidate",()=>{
  const source={...plot,x:[-99,1.01] as [number,number],fns:[{expr:"sqrt(x-1)",label:"Root",role:"given" as const}]};
  for(const item of [source,{...source,fns:[{...source.fns[0],domain:[-50,1.01] as [number,number]}]}]){
    const result=validateSpec(JSON.stringify(item));
    assert.ok(result.ok&&result.spec?.type==="plot",result.errors.join());
    assert.ok(result.fixes.includes("fns[0].domain:narrowed"));
    const domain=result.spec.fns?.[0].domain;
    const requestedDomain="domain" in item.fns[0] ? item.fns[0].domain : undefined;
    assert.ok(domain&&domain[0]>=Math.max(item.x[0],requestedDomain?.[0]??item.x[0])&&domain[1]<=1.01);
    assert.ok(domain[0]>=1&&domain[1]-domain[0]>=.0001);
    assert.ok(buildScene(result.spec).curves[0].d.includes(" L"));
    assert.deepEqual(validateSpec(JSON.stringify(result.spec)).spec,result.spec);
  }
  const tooNarrow=validateSpec(JSON.stringify({...source,x:[-99,1.00001]}));
  assert.equal(tooNarrow.ok,false);
  assert.ok(tooNarrow.errors.some(error=>error.includes("insufficient_")));
  const noFinite=validateSpec(JSON.stringify({...source,x:[-99,0]}));
  assert.equal(noFinite.ok,false);
  assert.ok(!noFinite.fixes.includes("fns[0].domain:narrowed"));
  const island=(expr:string)=>validateSpec(JSON.stringify({...plot,x:[-1,1],fns:[{expr,label:"Island",role:"given"}]}));
  const interior=island("sqrt(0.0001-x^2)");
  assert.ok(interior.ok&&interior.spec?.type==="plot",interior.errors.join());
  assert.ok(interior.fixes.includes("fns[0].domain:narrowed"));
  assert.ok(interior.spec.fns?.[0].domain?.[0]!<0&&interior.spec.fns?.[0].domain?.[1]!>0);
  assert.equal(island("sqrt(0.0000000001-x^2)").ok,false,"a finite point without sufficient width stays rejected");
});

test("validator sampling includes all grids and auto-y within its hard evaluation ceiling",()=>{
  let evaluations=0;
  const evaluate=(x:number)=>{evaluations++;return x*x;};
  const samples=samplePlotFunction(evaluate,plot.x,isDiagramSample);
  assert.equal(evaluations,801);
  const result=assessPlotSampling(plot,[{evaluate,samples}],isDiagramSample);
  assert.equal(evaluations,2001);
  assert.equal(evaluations,MAX_PLOT_FUNCTION_EVALUATIONS);
  assert.equal(result[0].probeEvaluations,1200);
  assert.equal(result[0].unsafeCells.length,400);
  assert.equal(result[0].reliable,true);
});

test("four functions share the existing axis calculation within the plot ceiling",()=>{
  let evaluations=0;
  const candidates:PlotSamplingCandidate[]=Array.from({length:4},(_,i)=>{
    const evaluate=(x:number)=>{evaluations++;return x+i;};
    return{evaluate,samples:samplePlotFunction(evaluate,plot.x,isDiagramSample)};
  });
  const results=assessPlotSampling(plot,candidates,isDiagramSample);
  assert.equal(evaluations,8004);
  assert.equal(evaluations,MAX_PLOT_EVALUATIONS);
  assert.ok(results.every(result=>result.reliable));
});

test("renderer reuses its 401 positions for auto-y, probes and line generation",()=>{
  let evaluations=0;
  const evaluate=(x:number)=>{evaluations++;return x;};
  const values=sampleRenderedFunction(evaluate,plot.x);
  assert.equal(evaluations,401);
  assessPlotSampling(plot,[{evaluate,samples:{domain:plot.x,values,legacyFinite:0,renderFinite:0,adjacent:false}}],isDiagramSample);
  assert.equal(evaluations,1601);
});

test("repeated validation and a four-function scene have separate finite budgets",()=>{
  let evaluations=0;
  const evaluators=Array.from({length:4},(_,i)=>(x:number)=>{evaluations++;return x*x+i;});
  const passes:number[]=[];
  for(let pass=0;pass<2;pass++){
    const before=evaluations;
    const candidates=evaluators.map(evaluate=>({evaluate,samples:samplePlotFunction(evaluate,plot.x,isDiagramSample)}));
    assert.ok(assessPlotSampling(plot,candidates,isDiagramSample).every(result=>result.reliable));
    passes.push(evaluations-before);
  }
  const beforeScene=evaluations;
  const candidates=evaluators.map(evaluate=>({evaluate,samples:{domain:plot.x,values:sampleRenderedFunction(evaluate,plot.x),legacyFinite:0,renderFinite:0,adjacent:false}}));
  assert.ok(assessPlotSampling(plot,candidates,isDiagramSample).every(result=>result.reliable));
  passes.push(evaluations-beforeScene);
  assert.deepEqual(passes,[8004,8004,6404]);
  assert.equal(evaluations,22412);
});

test("screen clipping happens after interpolation for steep straight lines",()=>{
  const evaluate=(x:number)=>100*x-50;
  const samples=samplePlotFunction(evaluate,plot.x,isDiagramSample);
  const [result]=assessPlotSampling({...plot,y:[-.1,.1]},[{evaluate,samples}],isDiagramSample);
  assert.equal(result.unresolvedCells,0);
  assert.equal(result.reliable,true);
});
