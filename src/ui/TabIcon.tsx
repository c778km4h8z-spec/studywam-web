import type { SVGProps } from "react";

export type TabIconName = "solve" | "teacher" | "review" | "chat" | "explain" | "mistakes" | "cards" | "mates" | "me";

type TabIconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  name: TabIconName;
};

import HandIcon from "./HandIcon.tsx";
import { TAB_HAND_ICONS } from "./handIconPaths.ts";

export default function TabIcon({ name, ...props }: TabIconProps) {
  return <HandIcon {...props} name={TAB_HAND_ICONS[name]} className={props.className ? `msc-tab-icon ${props.className}` : "msc-tab-icon"} />;
}
