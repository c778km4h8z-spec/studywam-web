/**
 * History rules for the teammates / home list and its panes (AGENTS.md: every screen you tap into must be backable).
 *
 * On a phone the list and one pane take turns. Tapping from the list into a pane pushes a history entry marked with
 * `{ matesPane: true }`, so the hardware back key / browser back lands on the unmarked entry, which shows the list again.
 * Moving between panes that are already open (a wide screen, or one pane jumping to another) replaces the entry.
 * The primary navigation stamps its entries with `{ primaryNav: <number> }` so the page gets a new `location.key`
 * even when the address does not change.
 */

/**
 * Single-column widths: the list and one pane take turns. CSS must match these literals:
 * - `@media (max-width: 1023px)` / tablet blocks in desktop-shell.css + phoneSlim.css `768px–1023px` (home back arrow)
 * - `@media (max-width: 767px)` in teammatesPage.css (/mates)
 * - 章节注释见 phoneSlim.css（HOME）与 desktop-shell.css § tablet workspace
 * Home is single-column up to 1023px; standalone /mates up to 767px.
 */
export const HOME_SINGLE_COLUMN_QUERY = "(max-width: 1023px)";
export const PAGE_SINGLE_COLUMN_QUERY = "(max-width: 767px)";

export const MATES_PANE_KEY = "matesPane";
export const PRIMARY_NAV_KEY = "primaryNav";

function field(state: unknown, key: string): unknown {
  return state && typeof state === "object" ? (state as Record<string, unknown>)[key] : undefined;
}

/** True for an entry that was pushed by opening a pane from the list. */
export function isMatesPaneState(state: unknown): boolean {
  return field(state, MATES_PANE_KEY) === true;
}

/** True for an entry written by a click on the primary navigation. */
export function isPrimaryNavState(state: unknown): boolean {
  return typeof field(state, PRIMARY_NAV_KEY) === "number";
}

/** Options for a primary navigation click: drop the query and stamp the entry so a repeat click is still a new location. */
export function primaryNavOptions(now: number = Date.now()): { search: string; state: { primaryNav: number } } {
  return { search: "", state: { primaryNav: now } };
}

function stateWithoutPrimaryNav(state: unknown): unknown {
  if (!state || typeof state !== "object" || !Object.prototype.hasOwnProperty.call(state, PRIMARY_NAV_KEY)) return state;
  const next = { ...(state as Record<string, unknown>) };
  delete next[PRIMARY_NAV_KEY];
  return Object.keys(next).length === 0 ? null : next;
}

/** Pushing happens only when a pane opens out of the phone list; every other switch replaces the current entry. */
export function openNavigation(input: { narrow: boolean; listOpen: boolean; opensPane: boolean; state: unknown }): { replace: boolean; state: unknown } {
  const push = input.narrow && input.listOpen && input.opensPane && !isMatesPaneState(input.state);
  return push
    ? { replace: false, state: { [MATES_PANE_KEY]: true } }
    : { replace: true, state: stateWithoutPrimaryNav(input.state) };
}

/** The in-page back button: step back through history when the pane was pushed, otherwise just show the list. */
export function backAction(state: unknown): "history" | "list" {
  return isMatesPaneState(state) ? "history" : "list";
}

export type LocationReaction =
  /** Nothing for this page to do (an app-initiated change handled elsewhere). */
  | { kind: "none" }
  /** Primary navigation re-selected this page: back to the default view. */
  | { kind: "reset"; list: boolean | undefined; teacher: boolean }
  /** Back / forward: show whatever the address names. `list` is undefined when the list state is left alone. */
  | { kind: "restore"; list: boolean | undefined };

/** What a new `location.key` means for the page. `navType` is React Router's navigation type. */
export function locationReaction(input: { navType: "POP" | "PUSH" | "REPLACE"; state: unknown; home: boolean; narrow: boolean }): LocationReaction {
  if (input.navType === "POP") {
    if (isMatesPaneState(input.state)) return { kind: "restore", list: false };
    return { kind: "restore", list: input.narrow ? true : undefined };
  }
  if (isPrimaryNavState(input.state)) return { kind: "reset", list: input.narrow ? true : undefined, teacher: input.home };
  return { kind: "none" };
}
