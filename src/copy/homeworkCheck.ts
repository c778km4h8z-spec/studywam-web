import type { CopyShape } from "../../shared/i18n.ts";
import { pickCopy } from "../i18n/copy.ts";

/** The teacher's homework check under a reply (F20 H5b): the status line while it works. The failure line and the list are the existing ones. */
const zh = {
  running: "正在检查作业…",
  /** The check is still on the server but this page cannot follow it for now (timed out, needs reconciling, or the status request failed). */
  stalled: "暂时查不到检查进度。网络恢复或回到这个页面时会自动再查，也可以现在手动查一次。",
  retry: "再查一次",
} as const;

const en: CopyShape<typeof zh> = {
  running: "Checking your homework…",
  stalled: "Can't reach the check right now. It will look again when you're back online or return to this page, or you can try now.",
  retry: "Check again",
};

export const homeworkCheckCopy = pickCopy("homeworkCheck", { zh, en });
