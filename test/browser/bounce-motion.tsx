import React, { useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import BounceDots from "../../src/ui/BounceDots.tsx";
import type { BounceMotion } from "../../src/ui/bounceMotion.ts";
import "../../src/fonts.css";
import "../../src/theme.css";
import "../../src/msc-theme.css";

const params = new URLSearchParams(location.search);
const fraction = ({ start: 0, third: 1 / 3, twoThirds: 2 / 3 } as Record<string, number>)[params.get("frame") || "start"] ?? 0;
const motions: BounceMotion[] = ["read", "orbit", "open", "think", "draw", "swap", "gather"];
function Grid() {
  useLayoutEffect(() => {
    if (params.get("live") !== "1") for (const element of document.querySelectorAll<HTMLElement | SVGElement>(".msc-bounce-ball,.msc-bounce-ball > i,.msc-bounce-trace path")) {
      const style = getComputedStyle(element);
      if (style.animationName === "none") continue;
      element.style.animationDelay = `${parseFloat(style.animationDelay) - parseFloat(style.animationDuration) * fraction}s`;
      element.style.animationPlayState = "paused";
    }
    const output = document.querySelector("output")!;
    output.textContent = JSON.stringify({ frame: fraction, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      balls: document.querySelectorAll(".msc-bounce-ball").length,
      running: [...document.querySelectorAll(".msc-bounce-ball")].some(element => getComputedStyle(element).animationName !== "none" && getComputedStyle(element).animationPlayState === "running") });
  }, []);
  return <main className="msc-app" data-theme={params.get("theme") === "night" ? "night" : "day"} style={{ padding: 24, height: "auto", minHeight: "100vh", boxSizing: "border-box", fontFamily: "var(--ui)", color: "var(--ink)" }}>
    <h1 style={{ fontSize: 24 }}>StudyWAM · seven real progress motions</h1>
    <p>sm / md × 1.3 · frame {fraction.toFixed(3)}</p>
    {motions.map(motion => <section key={motion} style={{ display: "grid", gridTemplateColumns: "100px 70px 70px", alignItems: "center", minHeight: 86, borderTop: "1px solid var(--rule)" }}>
      <span>{motion}</span><BounceDots motion={motion}/><BounceDots motion={motion} size="md"/>
    </section>)}
    <output style={{ fontSize: 12, overflowWrap: "anywhere" }}/>
  </main>;
}
createRoot(document.getElementById("root")!).render(<Grid/>);
