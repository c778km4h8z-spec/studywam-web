import type { SVGProps } from "react";
import { HAND_ICON_PATHS } from "./handIconPaths.ts";
export type HandIconName = keyof typeof HAND_ICON_PATHS;
export default function HandIcon({ name, ...props }: SVGProps<SVGSVGElement> & { name: HandIconName }) {
  return <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...props}>
    {HAND_ICON_PATHS[name].map((d) => <path key={d} d={d} />)}
  </svg>;
}
