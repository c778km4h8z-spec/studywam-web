/** Geometry adapted from DS-Bot v0.2.4 frame-layout.js (Apache-2.0).
 * StudyWAM keeps its existing drawer and phone pane navigation; preferences live only in React state. */
export const WORKSPACE_MIN_CHAT = 420;
export const WORKSPACE_SIDEBAR_MIN = 220;
export const WORKSPACE_SIDEBAR_MAX = 420;
export const WORKSPACE_WIDE = 1024;
export function workspaceLayout(viewport: number, preferred: number, home = false) {
  const available = Math.max(0, viewport - (home ? 64 : 0));
  const max = Math.max(WORKSPACE_SIDEBAR_MIN, Math.min(WORKSPACE_SIDEBAR_MAX, available - WORKSPACE_MIN_CHAT));
  const width = Math.round(Math.max(WORKSPACE_SIDEBAR_MIN, Math.min(Number.isFinite(preferred) ? preferred : 280, max)));
  const docked = viewport >= WORKSPACE_WIDE && available >= width + WORKSPACE_MIN_CHAT;
  const chat = Math.max(0, available - (docked ? width : 0));
  return { width, max, docked, chat, auxiliary: docked && chat >= WORKSPACE_MIN_CHAT + 344 };
}
export function workspaceKeyboardWidth(key: string, width: number, max: number, shift = false): number | null {
  if (key === "Home") return WORKSPACE_SIDEBAR_MIN;
  if (key === "End") return max;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  return Math.max(WORKSPACE_SIDEBAR_MIN, Math.min(max, width + (key === "ArrowLeft" ? -1 : 1) * (shift ? 40 : 10)));
}
