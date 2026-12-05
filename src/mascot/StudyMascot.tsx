import { useEffect, useRef } from "react";
import { mascotCopy } from "../copy/mascot.ts";
import { startMascotAnimation } from "./animation.ts";
import "./mascot.css";

export default function StudyMascot() {
  const body = useRef<SVGGElement>(null);
  const face = useRef<SVGGElement>(null);

  useEffect(() => {
    if (typeof window.matchMedia !== "function" || typeof window.requestAnimationFrame !== "function") return;
    return startMascotAnimation({
      requestFrame: callback => window.requestAnimationFrame(callback),
      cancelFrame: handle => window.cancelAnimationFrame(handle),
      motion: window.matchMedia("(prefers-reduced-motion: reduce)"),
      visibility: document,
    }, state => {
      body.current?.setAttribute("transform", `translate(0 ${state.lift.position}) rotate(${state.tilt.position} 40 42)`);
      face.current?.setAttribute("transform", `translate(${state.gaze.position} 0)`);
    });
  }, []);

  return <svg className="study-mascot" width="64" height="64" viewBox="0 0 80 80" role="img" aria-label={mascotCopy.label} focusable="false">
    <g ref={body} transform="translate(0 0) rotate(0 40 42)">
      <path className="study-mascot__paper" d="M19 12 C29 10 43 12 53 11 C57 11 59 14 62 17 L67 23 C67 35 65 47 66 58 C66 63 63 66 58 66 C44 65 32 69 19 66 C15 65 13 62 14 57 L12 23 C12 17 14 13 19 12 Z" />
      <path className="study-mascot__crease" d="M53 11 C56 15 55 19 55 23 C59 24 63 23 67 23" />
      <path className="study-mascot__pencil" d="M20 21 Q30 19.5 39 21 M22 57 Q31 58 38 57" />
      <g ref={face} transform="translate(0 0)" className="study-mascot__face">
        <path d="M28 34 Q26.5 38 28 40 M47 34 Q48.5 37 47 40" />
        <path className="study-mascot__smile" d="M34 47 Q38 50 42 46" />
      </g>
    </g>
  </svg>;
}
