export default function PencilFrame({ inset = 7 }: { inset?: number }) {
  return (<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"
     className="paper-pencil-frame" style={{ inset, width: `calc(100% - ${inset * 2}px)`, height: `calc(100% - ${inset * 2}px)` }}>
  <path d="M-1.9 -0.1 Q50 0.7 101.7 0.5 M100.1 -1.4 Q100.1 50 99.9 101.6 M101.7 99.5 Q50 99.8 -1.9 100.1 M-0.8 101.6 Q0.1 50 -0.6 -1.4"
        fill="none" stroke="var(--pencil)" strokeWidth="1.8" strokeOpacity="0.9" vectorEffect="non-scaling-stroke" strokeLinecap="round"/>
  <path d="M-1.3 -0.1 Q50 -0.5 101.7 -1.7 M100.6 -1.6 Q100.9 50 100.2 101.2 M101.7 101.2 Q50 100.1 -1.3 99.8 M0.1 101.2 Q-1.6 50 0.3 -1.6"
        fill="none" stroke="var(--pencil)" strokeWidth="1.3" strokeOpacity="0.55" vectorEffect="non-scaling-stroke" strokeLinecap="round"/>
</svg>);
}
