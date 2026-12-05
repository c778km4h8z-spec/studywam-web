import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  title: "长相",
  hint: "挑一个喜欢的样子，之后随时可以改。",
  face: "脸型", hair: "发型", eyes: "眼睛", mouth: "嘴", extra: "配饰",
  previous: (part: string) => `上一个${part}`,
  next: (part: string) => `下一个${part}`,
  random: "随机",
  randomLabel: "随机换一个长相",
  preview: (name: string) => `${name}的长相预览`,
} as const;

const en: CopyShape<typeof zh> = {
  title: "Look",
  hint: "Pick a look you like; you can change it any time.",
  face: "Face", hair: "Hair", eyes: "Eyes", mouth: "Mouth", extra: "Accessory",
  previous: part => `Previous ${part.toLowerCase()}`,
  next: part => `Next ${part.toLowerCase()}`,
  random: "Random",
  randomLabel: "Pick a random look",
  preview: name => `Preview of ${name}'s look`,
};

export const mateLookCopy = pickCopy("mateLook", { zh, en });
