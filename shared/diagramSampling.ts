import type { PlotSpec } from "./diagramSpec.ts";

export type PlotBoundsInput = Pick<PlotSpec,"x"|"y"|"gap"> & {series:NonNullable<PlotSpec["series"]>;points:NonNullable<PlotSpec["points"]>};

/** Values on the visible series, including segments whose endpoints are off-axis. */
export function visibleSeriesY(series:NonNullable<PlotSpec["series"]>[number],bounds:[number,number]):number[] {
  const [left,right]=bounds,points=series.points;
  const inside=(x:number)=>x>=left&&x<=right;
  if((!series.smooth||points.length<=2)&&points.every(point=>inside(point[0])))return points.map(point=>point[1]);
  const values=points.filter(point=>inside(point[0])).map(point=>point[1]);
  const cubic=(v:number[],t:number)=>{const u=1-t;return u*u*u*v[0]+3*u*u*t*v[1]+3*u*t*t*v[2]+t*t*t*v[3];};
  const extrema=(v:number[])=>{
    const a=-v[0]+3*v[1]-3*v[2]+v[3],b=2*(v[0]-2*v[1]+v[2]),c=v[1]-v[0];
    const epsilon=Number.EPSILON*16*Math.max(1,Math.abs(a),Math.abs(b),Math.abs(c));
    let roots:number[]=[];
    if(Math.abs(a)<=epsilon){if(Math.abs(b)>epsilon)roots=[-c/b];}
    else {const d=b*b-4*a*c;if(d>=0){const r=Math.sqrt(d);roots=[(-b-r)/(2*a),(-b+r)/(2*a)];}}
    return roots.filter(t=>t>0&&t<1).sort((a,b)=>a-b);
  };
  for(let i=0;i<points.length-1;i++){
    const p1=points[i],p2=points[i+1];
    if(!series.smooth||points.length<=2){
      if(p1[0]===p2[0]){if(inside(p1[0]))values.push(p1[1],p2[1]);continue;}
      for(const x of bounds)if(x>p1[0]&&x<p2[0])values.push(p1[1]+(p2[1]-p1[1])*(x-p1[0])/(p2[0]-p1[0]));
      continue;
    }
    const p0=points[i-1]||p1,p3=points[i+2]||p2;
    const xs=[p1[0],p1[0]+(p2[0]-p0[0])/6,p2[0]-(p3[0]-p1[0])/6,p2[0]];
    const ys=[p1[1],p1[1]+(p2[1]-p0[1])/6,p2[1]-(p3[1]-p1[1])/6,p2[1]];
    const turns=[0,...extrema(xs),1],cuts=[...turns];
    for(let j=0;j<turns.length-1;j++){
      const a=turns[j],b=turns[j+1],xa=cubic(xs,a),xb=cubic(xs,b);
      for(const x of bounds){
        if(x<Math.min(xa,xb)||x>Math.max(xa,xb)||xa===xb)continue;
        let low=a,high=b;
        // A cubic is monotone between its derivative roots; fifty steps bound work.
        for(let k=0;k<50;k++){const middle=(low+high)/2;if((cubic(xs,middle)<x)===(xa<xb))low=middle;else high=middle;}
        cuts.push((low+high)/2);
      }
    }
    cuts.sort((a,b)=>a-b);const peaks=extrema(ys);
    for(let j=0;j<cuts.length-1;j++){
      const a=cuts[j],b=cuts[j+1];if(!inside(cubic(xs,(a+b)/2)))continue;
      values.push(cubic(ys,a),cubic(ys,b));
      peaks.forEach(t=>{if(t>a&&t<b)values.push(cubic(ys,t));});
    }
  }
  return values;
}


/** The existing renderer scale, shared unchanged with the sampling check. */
export function plotYBounds(s:PlotBoundsInput,sampledY:readonly number[]):[number,number] {
  let ys=[...sampledY];
  const seriesY=s.series.flatMap(series=>visibleSeriesY(series,s.x));
  ys.push(...seriesY);
  s.points.forEach((p) => ys.push(p.y));
  if (s.gap) ys.push(s.gap.from, s.gap.to);
  ys.sort((a, b) => a - b);
  let y0, y1;
  if (s.y) [y0, y1] = s.y;
  else {
    y0 = ys[Math.floor(ys.length * 0.02)] ?? 0;
    y1 = ys[Math.ceil(ys.length * 0.98) - 1] ?? 1;
    if (y0 > 0 && y0 < (y1 - y0) * 0.8) y0 = 0;
    if (y1 < 0 && -y1 < (y1 - y0) * 0.8) y1 = 0;
    if (y1 - y0 < 1e-6) { y0 -= 1; y1 += 1; }
    const pad = (y1 - y0) * 0.12;
    y0 = y0 === 0 ? 0 : y0 - pad; y1 += pad;
    // Quantiles tame asymptotes, but may not discard supplied data or marks.
    const required = [...seriesY, ...s.points.map(point=>point.y), ...(s.gap?[s.gap.from,s.gap.to]:[])];
    if(required.length){
      const low=Math.min(y0,...required),high=Math.max(y1,...required),extra=(high-low)*0.12;
      if(low<y0)y0=low-extra;
      if(high>y1)y1=high+extra;
    }
  }
  return [y0,y1];
}

export const PLOT_RENDER_STEPS=400;
export const MAX_PLOT_FUNCTION_EVALUATIONS=2001;
export const MAX_PLOT_EVALUATIONS=8004;
const PROBE_OFFSETS=[0.5,(3-Math.sqrt(5))/2,Math.SQRT1_2] as const;
const PLOT_PIXEL_HEIGHT=208;
// Calibrated to retain the existing ~8-points/cycle waves, not an accuracy promise.
const PIXEL_TOLERANCE=8;
type SupportedSample=(value:number)=>boolean;
export type PlotFunctionSamples={domain:[number,number];values:number[];legacyFinite:number;renderFinite:number;adjacent:boolean};
export type PlotSamplingCandidate={samples:PlotFunctionSamples;evaluate:(x:number)=>number};
export type PlotSamplingResult={reliable:boolean;informativeCells:number;unresolvedCells:number;longestUnresolvedRun:number;probeEvaluations:number;unsafeCells:boolean[]};

/** The actual renderer grid, without the legacy validation-only grid. */
export function sampleRenderedFunction(evaluate:(x:number)=>number,domain:[number,number]):number[] {
  const [a,b]=domain,values:number[]=[];
  for(let k=0;k<=PLOT_RENDER_STEPS;k++)values.push(evaluate(a+(b-a)*k/PLOT_RENDER_STEPS));
  return values;
}

/** Exactly the retained 400 validation positions and 401 renderer positions. */
export function samplePlotFunction(evaluate:(x:number)=>number,domain:[number,number],supported:SupportedSample):PlotFunctionSamples {
  const [a,b]=domain;let legacyFinite=0,renderFinite=0,adjacent=false,previous=false;
  for(let k=0;k<400;k++)if(supported(evaluate(a+(b-a)*k/399)))legacyFinite++;
  const values=sampleRenderedFunction(evaluate,domain);
  for(let k=0;k<=PLOT_RENDER_STEPS;k++){
    const finite=supported(values[k]);
    if(finite)renderFinite++;
    if(finite&&previous)adjacent=true;
    previous=finite;
  }
  return{domain,values,legacyFinite,renderFinite,adjacent};
}

/**
 * Refuse dense unresolved variation; this finite probe set does not prove accuracy.
 * Isolated unsafe cells break the rendered polyline; dense failures refuse the plot.
 * Narrow features missed by these probes and subpixel variation remain possible.
 * Three probes in each of 400 cells cap work at 1200 extra evaluations per function.
 */
export function assessPlotSampling(plot:PlotSpec,candidates:readonly PlotSamplingCandidate[],supported:SupportedSample,bounds?:[number,number]):PlotSamplingResult[] {
  if(!candidates.length)return [];
  // Even renderer indices equal the existing 201 auto-y positions; no extra calls.
  const scaleY=candidates.flatMap(({samples})=>samples.values.filter((value,k)=>k%2===0&&supported(value)));
  const [low,high]=bounds??plotYBounds({...plot,series:plot.series??[],points:plot.points??[]},scaleY);
  const span=high-low,limit=span*1.5;
  const visible=(value:number)=>value>=low&&value<=high;
  const pixel=(value:number)=>PLOT_PIXEL_HEIGHT*(Math.max(low,Math.min(high,value))-low)/span;
  return candidates.map(({samples,evaluate})=>{
    const [a,b]=samples.domain;let informativeCells=0,unresolvedCells=0,run=0,longestUnresolvedRun=0,probeEvaluations=0;const unsafeCells:boolean[]=[];
    for(let k=0;k<PLOT_RENDER_STEPS;k++){
      const from=samples.values[k],to=samples.values[k+1];
      const drawable=supported(from)&&supported(to)&&from>=low-limit&&from<=high+limit&&to>=low-limit&&to<=high+limit&&Math.abs(to-from)<=limit;
      let informative=false,unresolved=false;
      for(const offset of PROBE_OFFSETS){
        const actual=evaluate(a+(b-a)*(k+offset)/PLOT_RENDER_STEPS);probeEvaluations++;
        const finite=supported(actual),expected=from+(to-from)*offset;
        if(drawable){
          // Interpolate before clamping: steep straight lines must remain straight.
          const precision=Number.EPSILON*32*Math.max(1,Math.abs(from),Math.abs(to),Math.abs(actual));
          const discrepancy=finite&&Math.abs(actual-expected)>precision?Math.abs(pixel(actual)-pixel(expected)):0;
          if(visible(expected)||(finite&&visible(actual))||discrepancy>PIXEL_TOLERANCE){
            informative=true;
            if(!finite||discrepancy>PIXEL_TOLERANCE)unresolved=true;
          }
        }else if(finite&&visible(actual)){informative=true;unresolved=true;}
      }
      if(informative)informativeCells++;
      unsafeCells.push(unresolved);
      if(unresolved){unresolvedCells++;run++;longestUnresolvedRun=Math.max(longestUnresolvedRun,run);}else run=0;
    }
    const widespread=unresolvedCells>=Math.max(32,Math.ceil(informativeCells*0.15));
    return{reliable:!widespread&&longestUnresolvedRun<12,informativeCells,unresolvedCells,longestUnresolvedRun,probeEvaluations,unsafeCells};
  });
}
