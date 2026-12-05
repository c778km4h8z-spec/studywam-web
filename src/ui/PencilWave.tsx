function wave(width: number, dy: number, phase: number) {
  let d = `M0 ${6 + dy}`;
  for (let x = 0, up = true; x < width; x += 10, up = !up) d += ` Q${x + 5 + phase} ${(up ? 1 : 11) + dy} ${x + 10} ${6 + dy}`;
  return d;
}
export default function PencilWave({ width = 400 }: { width?: number }) {
  return <svg className="paper-pencil-wave" viewBox={`0 0 ${width} 12`} width="100%" height="12" preserveAspectRatio="none" aria-hidden="true" focusable="false">
    <path d={wave(width, 0, 0)} stroke="var(--pencil)" strokeWidth="1.9" strokeOpacity="0.95" fill="none" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
    <path d={wave(width, 0.9, 1.2)} stroke="var(--pencil)" strokeWidth="1.2" strokeOpacity="0.5" fill="none" vectorEffect="non-scaling-stroke" strokeLinecap="round" />
  </svg>;
}
