import { Fragment, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  closeMenus, closeMenusFrom, openSubmenu, overlays, type Anchor, type MenuAction, type MenuEntry, type MenuOptions, type OpenMenu,
} from "../../ui/overlay-state";
import { Icon } from "../Icon";

const EDGE = 8;

const boxOf = (anchor: Anchor) =>
  anchor instanceof Element
    ? anchor.getBoundingClientRect()
    : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };

function place(el: HTMLElement, anchor: Anchor, { side = "below", frame, lift, alignEnd = side === "end" }: Pick<MenuOptions, "side" | "frame" | "lift" | "alignEnd">) {
  const box = boxOf(anchor);
  const frameBox = frame ? frame.getBoundingClientRect() : null;
  const onElement = anchor instanceof Element;
  const picker = el.classList.contains("picker-menu");
  if (picker) {
    const nextMax = Math.max(236, innerWidth - box.left - EDGE) + "px";
    if (el.style.maxWidth !== nextMax) el.style.maxWidth = nextMax;
  }
  const { offsetWidth: width, offsetHeight: height } = el;
  const span = frameBox && !picker ? frameBox : box;
  let left = alignEnd ? span.right - width : span.left;
  let top = box.bottom + (onElement ? 4 : 0);
  if (side === "right") {
    left = box.right + 2;
    top = box.top - 6;
    if (left + width > innerWidth - EDGE) left = box.left - width - 2;
  } else if (side === "above") {
    top = frameBox && lift !== undefined ? frameBox.top - height - lift : box.top - height - 5;
  } else if (top + height > innerHeight - EDGE) {
    top = box.top - height - (side === "end" || onElement ? 4 : 0);
  }
  left = Math.max(EDGE, Math.min(left, innerWidth - width - EDGE));
  top = Math.max(EDGE, Math.min(top, innerHeight - height - EDGE));
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.transformOrigin = `${alignEnd ? "right" : "left"} ${top < box.top ? "bottom" : "top"}`;
  return {
    width,
    height,
    left: box.left,
    right: box.right,
    top: box.top,
    bottom: box.bottom,
    frameLeft: frameBox?.left,
    frameRight: frameBox?.right,
    frameTop: frameBox?.top,
  };
}

const buttonsOf = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];

function focusButton(el: HTMLElement, index: number) {
  const buttons = buttonsOf(el);
  buttons.at(((index % buttons.length) + buttons.length) % buttons.length)?.focus();
}

const isAction = (entry: MenuEntry | undefined): entry is MenuAction =>
  entry !== undefined && entry !== "-" && "label" in entry;

export function Menu({ menu, level }: { menu: OpenMenu; level: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { anchor, entries, host, className, width, focus, dialogLabel } = menu;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    /* A running entrance transform makes a dialog the containing block of its fixed menus, and moves the anchor. */
    if (anchor instanceof Element) {
      for (const animation of anchor.closest(".dialog, .menu")?.getAnimations() ?? []) animation.finish();
    }
    const placed = place(el, anchor, menu);
    let last = placed;
    if (focus === "first") focusButton(el, 0);
    else if (focus !== "none") (el.querySelector("input") ?? el).focus({ preventScroll: true });
    /* A small dialog can load its content after it opens. */
    if ((className !== "picker-menu" && !dialogLabel) || !(anchor instanceof HTMLElement)) return;
    const reposition = () => {
      last = place(el, anchor, menu);
    };
    const observer = new ResizeObserver(() => {
      const box = anchor.getBoundingClientRect();
      const frameBox = menu.frame?.getBoundingClientRect();
      if (
        el.offsetWidth === last.width &&
        el.offsetHeight === last.height &&
        box.left === last.left &&
        box.right === last.right &&
        box.top === last.top &&
        box.bottom === last.bottom &&
        frameBox?.left === last.frameLeft &&
        frameBox?.right === last.frameRight &&
        frameBox?.top === last.frameTop
      ) return;
      reposition();
    });
    observer.observe(anchor);
    observer.observe(el);
    if (menu.frame) observer.observe(menu.frame);
    window.addEventListener("resize", reposition);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", reposition);
    };
  }, [menu, anchor, focus, className, dialogLabel]);

  const actionAt = (target: EventTarget) => {
    const button = target instanceof Element ? target.closest<HTMLButtonElement>(".menu-item") : null;
    const entry = button ? entries[Number(button.dataset.index)] : undefined;
    return button && isAction(entry) ? { button, action: entry } : null;
  };

  const activate = (button: HTMLButtonElement, { sub, run }: MenuAction, childFocus?: "first") => {
    if (sub) return openSubmenu(button, sub, level + 1, childFocus);
    closeMenus({ restoreFocus: true });
    run?.();
  };

  const onPointerOver = ({ target }: PointerEvent) => {
    const hit = actionAt(target);
    if (!hit || hit.button === document.activeElement) return;
    hit.button.focus({ preventScroll: true });
    if (overlays.get().menus[level + 1]?.anchor === hit.button) return;
    if (hit.action.sub && !hit.action.disabled) activate(hit.button, hit.action);
    else closeMenusFrom(level + 1);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const { key, target } = event;
    const buttons = buttonsOf(el);
    const at = buttons.findIndex((button) => button === document.activeElement);
    const typing = target instanceof HTMLInputElement;
    if (typing && key !== "ArrowDown" && key !== "ArrowUp" && key !== "Escape") return event.stopPropagation();
    if (dialogLabel && key !== "Escape") return;

    const hit = actionAt(target);
    if (key === "ArrowDown") focusButton(el, at + 1);
    else if (key === "ArrowUp") focusButton(el, at < 0 ? -1 : at - 1);
    else if (key === "Home") focusButton(el, 0);
    else if (key === "End") focusButton(el, -1);
    else if (key === "ArrowRight" && hit?.action.sub) activate(hit.button, hit.action, "first");
    else if (key === "ArrowLeft" && level > 0) {
      closeMenusFrom(level);
      if (anchor instanceof HTMLElement) anchor.focus();
    } else if (key === "Escape" || key === "Tab") closeMenus({ restoreFocus: true });
    else if (key.length === 1 && key !== " " && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const letter = key.toLowerCase();
      [...buttons.slice(at + 1), ...buttons].find((b) => b.textContent.trim().toLowerCase().startsWith(letter))?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return createPortal(
    <div
      ref={ref}
      className={`menu ${className ?? ""}`}
      role={dialogLabel ? "dialog" : "menu"}
      aria-label={dialogLabel}
      tabIndex={-1}
      style={width ? { width } : undefined}
      onClick={({ target }) => {
        const hit = actionAt(target);
        if (hit) activate(hit.button, hit.action);
      }}
      onPointerOver={onPointerOver}
      onKeyDown={onKeyDown}
    >
      {entries.map((entry, index) => {
        if (entry === "-") return <hr role="separator" key={index} />;
        if (!isAction(entry)) return <Fragment key={index}>{entry.body}</Fragment>;
        return <Item entry={entry} index={index} key={index} />;
      })}
    </div>,
    host,
  );
}

function Item({ entry, index }: { entry: MenuAction; index: number }) {
  const { label, icon, value, danger, checked, disabled, sub } = entry;
  return (
    <button
      className={`menu-item${danger ? " is-danger" : ""}`}
      role={checked === undefined ? "menuitem" : "menuitemradio"}
      tabIndex={-1}
      data-index={index}
      aria-checked={checked}
      aria-haspopup={sub && "menu"}
      disabled={disabled}
    >
      {icon && <Icon name={icon} size={18} />}
      <span>{label}</span>
      {value && <small>{value}</small>}
      {sub ? <Icon name="chevronRight" size={13} /> : checked && <Icon name="check" size={14} />}
    </button>
  );
}
