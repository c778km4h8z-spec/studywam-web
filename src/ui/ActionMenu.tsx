import Presence, { MotionLayer } from "./Presence.tsx";
import { MoreHorizontal } from "lucide-react";
import { createPortal } from "react-dom";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { notebooksCopy } from "../copy/notebooks.ts";
import useModalFocus from "./useModalFocus.ts";

export type ActionMenuItem = {
  id: string;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  onSelect: () => void;
};

type ActionMenuProps = {
  triggerAriaLabel: string;
  menuAriaLabel: string;
  title?: ReactNode;
  items: readonly ActionMenuItem[];
  status?: ReactNode;
  triggerClassName?: string;
  /** Replaces the "…" icon, e.g. a labelled chip. */
  trigger?: ReactNode;
  /** Which trigger edge the desktop menu lines up with: "end" (default, menus at the right) or "start" (a trigger at the left). */
  align?: "start" | "end";
  children?: (close: () => void) => ReactNode;
};

function enabledMenuItems(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
}

export default function ActionMenu({
  triggerAriaLabel,
  menuAriaLabel,
  title,
  items,
  status,
  triggerClassName = "",
  trigger,
  align = "end",
  children,
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = `action-menu-${useId().replace(/:/g, "")}`;
  const close = () => setOpen(false);
  const menuRef = useModalFocus<HTMLDivElement>(open, close, {
    returnFocus: triggerRef,
    preventScroll: true,
  });
  const regularItems = items.filter((item) => !item.danger);
  const dangerItems = items.filter((item) => item.danger);
  const portalTarget = typeof document === "undefined" ? null : document.body;

  useLayoutEffect(() => {
    if (!open) return undefined;
    const placeMenu = () => {
      if ((window.matchMedia?.("(max-width: 640px)")?.matches ?? window.innerWidth <= 640)) {
        setPosition({});
        return;
      }
      const trigger = triggerRef.current?.getBoundingClientRect();
      if (!trigger) return;
      const width = Math.min(224, window.innerWidth - 24);
      const menuHeight = menuRef.current?.getBoundingClientRect().height || 0;
      const left = Math.max(12, Math.min(window.innerWidth - width - 12, align === "start" ? trigger.left : trigger.right - width));
      const below = trigger.bottom + 8;
      const top = below + menuHeight <= window.innerHeight - 12
        ? below
        : Math.max(12, trigger.top - menuHeight - 8);
      setPosition({
        top,
        left,
      });
    };
    placeMenu();
    window.addEventListener("resize", placeMenu);
    window.addEventListener("scroll", placeMenu, true);
    return () => {
      window.removeEventListener("resize", placeMenu);
      window.removeEventListener("scroll", placeMenu, true);
    };
  }, [open]);

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const enabled = enabledMenuItems(event.currentTarget);
    if (!enabled.length) return;
    event.preventDefault();
    const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? enabled[0]
      : event.key === "End" ? enabled.at(-1)!
        : event.key === "ArrowDown" ? enabled[(current + 1 + enabled.length) % enabled.length]
          : enabled[(current - 1 + enabled.length) % enabled.length];
    next.focus({ preventScroll: true });
  };

  const renderItems = (menuItems: readonly ActionMenuItem[], danger = false) => menuItems.map((item) => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      className={`msc-action-menu-item${danger ? " is-danger" : ""}`}
      disabled={item.disabled}
      onClick={() => {
        close();
        item.onSelect();
      }}
    >
      {item.icon}<span>{item.label}</span>
    </button>
  ));

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`msc-btn msc-btn-icon msc-action-menu-trigger${triggerClassName ? ` ${triggerClassName}` : ""}`}
        aria-label={triggerAriaLabel}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        {trigger ?? <MoreHorizontal size={18} aria-hidden="true" />}
      </button>
      <Presence>{open && portalTarget ? createPortal(
        <MotionLayer className="msc-action-menu-layer" onClick={(event) => event.stopPropagation()}>
          <button type="button" className="msc-action-menu-backdrop" aria-label={notebooksCopy.actionMenu.closeMenu} onClick={close} />
          <div
            ref={menuRef}
            id={menuId}
            className="msc-action-menu"
            role="menu"
            aria-label={menuAriaLabel}
            tabIndex={-1}
            style={position}
            onKeyDown={onMenuKeyDown}
          >
            {title ? <p className="msc-action-menu-title">{title}</p> : null}
            {renderItems(regularItems)}
            {status ? <div className="msc-action-menu-status" role="status">{status}</div> : null}
            {children ? <div className="msc-action-menu-extra">{children(close)}</div> : null}
            {dangerItems.length ? <div className="msc-action-menu-danger">{renderItems(dangerItems, true)}</div> : null}
            <button type="button" className="msc-action-menu-cancel" onClick={close}>{notebooksCopy.actionMenu.cancel}</button>
          </div>
        </MotionLayer>,
        document.body,
      ) : null}</Presence>
    </>
  );
}
