export default function PencilDefs() {
  return (<svg aria-hidden="true" width="0" height="0" className="paper-pencil-defs">
  <defs>
    <filter id="pencil-rough" x="-50%" y="-50%" width="200%" height="200%">
      <feTurbulence type="fractalNoise" baseFrequency="1.7" numOctaves="3" seed="2" result="grain"/>
      <feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -3.4 2.35" result="mask"/>
      <feComposite in="SourceGraphic" in2="mask" operator="in" result="g"/>
      <feTurbulence type="turbulence" baseFrequency="0.035" numOctaves="2" seed="7" result="wob"/>
      <feDisplacementMap in="g" in2="wob" scale="2.6" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="pencil-mid" x="-20%" y="-40%" width="140%" height="180%">
      <feTurbulence type="fractalNoise" baseFrequency="1.5" numOctaves="3" seed="5" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.6 2.2" result="m"/>
      <feComposite in="SourceGraphic" in2="m" operator="in" result="g"/>
      <feDisplacementMap in="g" in2="n" scale="1.2" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
    <filter id="pencil-text" x="-10%" y="-40%" width="120%" height="180%">
      <feTurbulence type="fractalNoise" baseFrequency="1.3" numOctaves="2" seed="9" result="n"/>
      <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.0 1.95" result="m"/>
      <feComposite in="SourceGraphic" in2="m" operator="in" result="g"/>
      <feDisplacementMap in="g" in2="n" scale="0.7" xChannelSelector="R" yChannelSelector="G"/>
    </filter>
  </defs>
</svg>);
}
