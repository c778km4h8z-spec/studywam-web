import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";
const zh = {
  kicker:"图", fallbackTitle:"示意图", enlarge:"放大", save:"存进书本", drawing:"正在画图…",
  failed:"这张图暂时无法可靠画出", failedWithAlt:"这张图暂时无法可靠画出，先看文字版：", redraw:"重新画",
  redrawRequest:"请重新画刚才没画出来的示意图，保留文字解释。", close:"关闭图卡预览",
  roles:{given:"正确的",student:"你写的",highlight:"要注意的"},
  forceRoles:{given:"题目里的力",student:"你画的",highlight:"要注意的"},
} as const;
const en:CopyShape<typeof zh> = {
  kicker:"Diagram", fallbackTitle:"Sketch", enlarge:"Enlarge", save:"Save to book", drawing:"Drawing…",
  failed:"This diagram cannot be drawn reliably yet", failedWithAlt:"This diagram cannot be drawn reliably yet. Here's the text version:", redraw:"Redraw",
  redrawRequest:"Please redraw the diagram that did not come out, keeping the text explanation.", close:"Close diagram preview",
  roles:{given:"Given",student:"Your work",highlight:"Take a closer look"},
  forceRoles:{given:"Given forces",student:"Your forces",highlight:"Take a closer look"},
};
export const diagramCopy = pickCopy("diagram",{zh,en});
