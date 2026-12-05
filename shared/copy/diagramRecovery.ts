import { defineCopy, type CopyShape, type Locale } from "../i18n.ts";
const zh = { title: "受力示意（不按比例）", ball: "球", gravity: "重力", drag: "空气阻力", qualitative: "仅示方向，不示大小", upward: "向上运动" } as const;
const en: CopyShape<typeof zh> = { title: "Forces (not to scale)", ball: "Ball", gravity: "G", drag: "Drag", qualitative: "Direction only", upward: "Upward" };
/** Explicit vocabulary shared by conversion and validation. */
export const diagramCardinalAngles: Record<string, number> = { right: 0, up: 90, left: 180, down: -90, upward: 90, downward: -90, "向上": 90, "向下": -90, "向左": 180, "向右": 0 };
export const diagramRecoveryCopy = defineCopy("diagram-recovery", { zh, en });
/** Whole-statement allowlist. No substring extraction, negations, qualifications or added forces. */
export function upwardBallDescriptionLocale(value: string): Locale | null {
  if (/^(?:足球|小球|球体)(?:竖直)?向上运动[，,]重力和空气阻力(?:都|均)竖直向下[。.]?$/.test(value)) return "zh";
  if (/^(?:A|The) (?:soccer )?ball (?:is moving|moves) upward(?:s)?, (?:and )?(?:only )?gravity and air (?:resistance|drag) (?:both )?(?:act|point) vertically downward(?:s)?\.$/i.test(value)) return "en";
  return null;
}
