/**
 * Keep the authenticated app shell inside the visible viewport.
 *
 * WebKit never resizes the layout viewport for the software keyboard: only
 * `visualViewport.height` shrinks, and iOS pans the page to bring the focused
 * field above the keyboard. A fixed shell cannot follow that pan reliably
 * (`offsetTop` arrives late and iOS moves `position: fixed` on its own while
 * the keyboard is up), so the shell does not try to. Two rules instead:
 *
 * 1. The shell is as tall as the visible viewport. The composer is its last
 *    row, so it rests on the keyboard without any extra inset.
 * 2. On iOS the page stays at scroll 0 while a field laid out by the shell has
 *    focus. With rule 1 the field is already visible, so the pan only pushes
 *    the header (or everything) off-screen; it is prevented where possible and
 *    undone wherever it still happens.
 *
 * A field inside a `position: fixed` overlay is the exception: overlays span
 * the layout viewport, so WebKit's pan is what lifts them above the keyboard.
 * The shell then keeps its resting size and the page scroll is left alone.
 *
 * This module publishes CSS variables and the page scroll position only; each
 * conversation scroller owns its own scroll anchor.
 */
import { fieldPlacement, focusedTextField, isIosWebKit, revealFieldInScrollers, touchHasScroller } from "./keyboardField.ts";
import type { FieldPlacement } from "./keyboardField.ts";

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** An iOS home-screen app (black-translucent status bar) that fills the whole screen. Only iOS sets
 * `navigator.standalone`; Android's screen height includes the system navigation bar, so it keeps the measured
 * viewport, as do iPad split view and Stage Manager windows, which are narrower than the screen. */
function fullScreenStandaloneHeight(target: Window): number | null {
  // iOS Safari's own flag; it is not in the standard DOM types.
  const standalone = (target.navigator as Navigator & { standalone?: boolean } | undefined)?.standalone === true;
  const screen = target.screen;
  if (!standalone || !screen) return null;
  const short = Math.min(screen.width, screen.height), long = Math.max(screen.width, screen.height);
  const width = finiteOr(target.innerWidth, 0);
  if (Math.abs(width - short) <= 2) return long;
  if (Math.abs(width - long) <= 2) return short;
  return null;
}

/** Chromium's VirtualKeyboard API; not in the standard DOM types. */
type VirtualKeyboard = Pick<EventTarget, "addEventListener" | "removeEventListener"> & { boundingRect?: { height?: number } };

const VIEWPORT_STYLE_PROPERTIES = [
  "--msc-app-height",
  "--msc-visual-viewport-top",
  "--msc-visual-viewport-bottom",
  "--msc-visual-viewport-page-top",
  "--msc-keyboard-safe-bottom",
] as const;

/** Smaller differences are browser toolbars and accessory bars, not a keyboard. */
const KEYBOARD_HEIGHT_THRESHOLD = 150;

/** The keyboard animates in and out after focus moves; measure again once it has settled. */
const SETTLE_DELAYS = [120, 400, 800];

export function installKeyboardViewportSync(target: Window = window): () => void {
  const viewport = target.visualViewport;
  const document = target.document;
  const root = document?.documentElement;
  if (!viewport || !root) return () => {};

  const ios = isIosWebKit(target);
  const virtualKeyboard = (target.navigator as Navigator & { virtualKeyboard?: VirtualKeyboard } | undefined)?.virtualKeyboard;

  let frameId: number | null = null;
  let disposed = false;
  // The shell height with no field focused, and the window width it was measured at.
  let restHeight = 0;
  let restWidth = 0;
  let placement: { element: HTMLElement; value: FieldPlacement } | null = null;
  let revealPending: HTMLElement | null = null;

  const shellMounted = () =>
    typeof root.getAttribute === "function" && /(^|\s)msc-app(\s|$)/.test(root.getAttribute("data-root-shell") ?? "");

  // A zoomed visual viewport is not a keyboard resize, and its offset belongs to the user.
  const zoomed = () => Math.abs(finiteOr(viewport.scale, 1) - 1) > 0.01;

  /** The focused text field and, on iOS, how the shell relates to it. Elsewhere the browser reveals fields itself. */
  const focusedField = () => {
    const element = focusedTextField(document);
    if (!element) return null;
    if (!ios) return { element, inShell: true, pinned: false };
    if (placement?.element !== element) placement = { element, value: fieldPlacement(element, target) };
    return { element, ...placement.value };
  };

  const apply = () => {
    frameId = null;
    if (disposed) return;

    // Reflowing the shell to a zoomed viewport's reduced CSS height can amplify Safari focus zoom into a
    // collapsed conversation. Keep the last unzoomed layout until scale returns to 1.
    if (zoomed()) return;

    const field = focusedField();
    // Focus inside a fixed overlay: the shell behaves as if nothing were focused.
    const focused = field !== null && field.inShell;
    const overlayFocused = field !== null && !field.inShell;

    // iOS home-screen apps can report a visual viewport shorter than the screen while no keyboard is up (after the
    // keyboard closes, or from launch), which left the composer floating a third of the way up. With no text field
    // focused there is no keyboard, so a full-screen app simply takes the whole screen.
    const fullScreen = focused ? null : fullScreenStandaloneHeight(target);
    const layoutHeight = Math.max(0, finiteOr(target.innerHeight, 0));
    const visualHeight = Math.max(0, finiteOr(viewport.height, layoutHeight));
    // `interactive-widget=overlays-content` (Chromium) resizes neither viewport; the keyboard reports its own box.
    const overlap = Math.max(0, finiteOr(virtualKeyboard?.boundingRect?.height, 0));
    const visibleHeight = overlap > 0 && layoutHeight > overlap ? Math.min(visualHeight, layoutHeight - overlap) : visualHeight;
    const width = finiteOr(target.innerWidth, 0);
    const rest = restWidth === width ? restHeight : 0;
    const height = fullScreen ?? (overlayFocused && rest > 0 ? rest : visibleHeight);
    if (field === null) { restHeight = height; restWidth = width; }

    // While a field has focus the shell stays at top 0: the page is held at scroll 0 instead (see `holdPageAtTop`),
    // and writing a late `offsetTop` here is the jump after send, when the textarea shrinks.
    const measuredOffsetTop = Math.max(0, finiteOr(viewport.offsetTop, 0));
    const offsetTop = fullScreen === null && field === null ? measuredOffsetTop : 0;
    const pageTop = Math.max(0, finiteOr(viewport.pageTop, measuredOffsetTop + finiteOr(target.scrollY, 0)));

    root.style.setProperty("--msc-app-height", `${height}px`);
    root.style.setProperty("--msc-visual-viewport-top", `${offsetTop}px`);
    root.style.setProperty("--msc-visual-viewport-bottom", `${offsetTop + visualHeight}px`);
    root.style.setProperty("--msc-visual-viewport-page-top", `${pageTop}px`);
    // The home indicator belongs below the keyboard when it is open.
    const keyboardOpen = focused && Math.max(layoutHeight, rest) - height > KEYBOARD_HEIGHT_THRESHOLD;
    root.style.setProperty("--msc-keyboard-safe-bottom", keyboardOpen ? "0px" : "env(safe-area-inset-bottom, 0px)");

    if (keyboardOpen) {
      revealFocusedField();
      revealPending = null;
    }
  };

  const schedule = () => {
    if (disposed || frameId !== null) return;
    if (typeof target.requestAnimationFrame === "function") {
      frameId = target.requestAnimationFrame(apply);
      return;
    }
    apply();
  };

  /** Once the shell has made room for the keyboard, bring a field that sits in a scrolling page back into view.
   * Done once per focus, so the page stays where the user scrolls it afterwards. */
  const revealFocusedField = () => {
    if (revealPending && focusedTextField(document) === revealPending) revealFieldInScrollers(revealPending, target);
  };

  const resetDocumentScroll = () => {
    if (typeof target.scrollTo === "function") target.scrollTo(0, 0);
    const body = document.body as { scrollTop?: number } | null;
    if (root.scrollTop) root.scrollTop = 0;
    if (body?.scrollTop) body.scrollTop = 0;
  };

  /** iOS: undo the pan WebKit applies to reveal a focused field. The app shell never scrolls the page itself. */
  const holdPageAtTop = () => {
    if (!ios || disposed || zoomed() || !shellMounted()) return;
    const field = focusedField();
    if (field && !field.inShell) return;
    const pan = Math.max(
      finiteOr(target.scrollY, 0),
      finiteOr(viewport.offsetTop, 0),
      finiteOr(root.scrollTop, 0),
      finiteOr(document.body?.scrollTop, 0),
    );
    if (pan > 0) resetDocumentScroll();
  };

  const sync = () => {
    holdPageAtTop();
    schedule();
  };

  /**
   * iOS pans towards the field's rectangle as it stood when focus arrived. Reported far above the page there is
   * nowhere to pan to, so a composer pinned to the bottom of the shell keeps the page still. Fields inside a
   * scrolling page are left out: the same rectangle would scroll that page to its top.
   */
  let hiddenFromPan: { element: HTMLElement; restore: () => void } | null = null;
  const hideFromFocusPan = (element: HTMLElement) => {
    if (hiddenFromPan?.element === element) return;
    hiddenFromPan?.restore();
    const previous = element.style.transform;
    element.style.transform = "translateY(-2000px)";
    const restore = () => {
      if (hiddenFromPan?.element !== element) return;
      hiddenFromPan = null;
      element.style.transform = previous;
    };
    hiddenFromPan = { element, restore };
    setTimeout(restore, 0);
  };

  /**
   * iOS: with the keyboard up the page can be dragged by the keyboard's height even though nothing overflows.
   * While a shell field has focus, a drag that starts outside every scroller is dropped. The listeners are only
   * attached for that time; a non-passive `touchmove` on the document slows scrolling otherwise.
   */
  let guardingDrag = false;
  let touchScrolls = true;
  const onTouchStart = (event: Event) => { touchScrolls = touchHasScroller(event.target, target); };
  const onTouchMove = (event: Event) => {
    if (touchScrolls || !event.cancelable || (event as TouchEvent).touches?.length !== 1) return;
    event.preventDefault();
  };
  const guardPageDrag = (on: boolean) => {
    if (on === guardingDrag || typeof document.addEventListener !== "function") return;
    guardingDrag = on;
    touchScrolls = true;
    if (on) {
      document.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
      document.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
    } else {
      document.removeEventListener("touchstart", onTouchStart, { capture: true });
      document.removeEventListener("touchmove", onTouchMove, { capture: true });
    }
  };

  /** Track the field that now has focus; `arrived` is true only for the event that moved focus onto it. */
  const followFocus = (arrived: boolean) => {
    placement = null;
    const field = focusedField();
    const shellField = ios && field !== null && field.inShell && shellMounted();
    guardPageDrag(shellField);
    if (!shellField) revealPending = null;
    else if (arrived) {
      if (field.pinned) hideFromFocusPan(field.element);
      revealPending = field.element;
    }
    sync();
  };

  const settleTimers = new Set<ReturnType<typeof setTimeout>>();
  const onFocusChange = (arrived: boolean) => {
    followFocus(arrived);
    for (const timer of settleTimers) clearTimeout(timer);
    settleTimers.clear();
    SETTLE_DELAYS.forEach((delay, index) => {
      const timer = setTimeout(() => {
        settleTimers.delete(timer);
        followFocus(false);
        // No software keyboard so far (hardware keyboard, or a slow one): reveal a field focused outside the
        // visible part anyway. It stays pending, so a keyboard that still arrives reveals it again.
        if (index === SETTLE_DELAYS.length - 1) revealFocusedField();
      }, delay);
      settleTimers.add(timer);
    });
  };
  const onFocusIn = () => onFocusChange(true);
  const onFocusOut = () => onFocusChange(false);

  apply();
  target.addEventListener("focusin", onFocusIn);
  target.addEventListener("focusout", onFocusOut);
  viewport.addEventListener("resize", sync);
  viewport.addEventListener("scroll", sync);
  // Safari browser chrome/orientation and bfcache restoration can update the
  // layout viewport independently of the visual viewport event delivery.
  target.addEventListener("resize", schedule);
  target.addEventListener("pageshow", schedule);
  // WebKit does not always report its pan through the visual viewport.
  if (ios) target.addEventListener("scroll", sync);
  virtualKeyboard?.addEventListener?.("geometrychange", schedule);

  return () => {
    disposed = true;
    if (frameId !== null && typeof target.cancelAnimationFrame === "function") {
      target.cancelAnimationFrame(frameId);
    }
    frameId = null;
    for (const timer of settleTimers) clearTimeout(timer);
    settleTimers.clear();
    hiddenFromPan?.restore();
    guardPageDrag(false);
    target.removeEventListener("focusin", onFocusIn);
    target.removeEventListener("focusout", onFocusOut);
    viewport.removeEventListener("resize", sync);
    viewport.removeEventListener("scroll", sync);
    target.removeEventListener("resize", schedule);
    target.removeEventListener("pageshow", schedule);
    if (ios) target.removeEventListener("scroll", sync);
    virtualKeyboard?.removeEventListener?.("geometrychange", schedule);
    for (const property of VIEWPORT_STYLE_PROPERTIES) root.style.removeProperty(property);
  };
}
