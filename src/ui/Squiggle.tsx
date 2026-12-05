/** 墨水笔选中线，assets 5.3 的确定性路径。 */
export default function Squiggle({ width = 80, strokeWidth = 2 }: { width?: number; strokeWidth?: number }) {
  const d = `M2 5 C${Math.round(width * .15)} 1 ${Math.round(width * .3)} 8 ${Math.round(width * .5)} 4 C${Math.round(width * .7)} 1 ${Math.round(width * .85)} 7 ${width - 2} 3`;
  return <svg className="paper-squiggle" width={width} height="9" viewBox={`0 0 ${width} 9`} aria-hidden="true" focusable="false" display="block">
    <path d={d} fill="none" stroke="var(--ink)" strokeWidth={strokeWidth} strokeLinecap="round" />
  </svg>;
}
