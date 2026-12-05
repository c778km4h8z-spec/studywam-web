import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

const zh = {
  choicesLabel: "你可以选择",
  chosenLabel: "老师给过的选项",
  chosen: "已选",
} as const;

const en: CopyShape<typeof zh> = {
  choicesLabel: "You can choose",
  chosenLabel: "Options your teacher gave",
  chosen: "Chosen",
};

export const teacherChoicesCopy = pickCopy("teacherChoices", { zh, en });
