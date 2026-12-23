import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import type { IconName } from "../lib/icon-paths";
import { createStore } from "../lib/store";

export interface Point {
  readonly x: number;
  readonly y: number;
}
export type Anchor = HTMLElement | Point;

export interface MenuAction {
  readonly label: string;
  readonly icon?: IconName;
  readonly value?: string;
  readonly danger?: boolean;
  /** Present on a choice, whether or not it is the chosen one. */
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly sub?: readonly MenuEntry[];
  readonly run?: () => void;
}
/** `"-"` is a separator. A `body` is any other content, such as a row of reactions. */
export type MenuEntry = "-" | { readonly body: ReactNode } | MenuAction;

export interface MenuOptions {
  readonly className?: string;
  readonly width?: number;
  readonly side?: "below" | "above" | "end" | "right";
  /** The element whose left edge the menu lines up with, when that is not the anchor. */
  readonly frame?: Element | null;
  readonly onClose?: () => void;
  /** Where the focus goes when the menu opens. The default is its first input, or else the menu itself. */
  readonly focus?: "first" | "none";
}

export interface OpenMenu extends MenuOptions {
  readonly id: number;
  readonly anchor: Anchor;
  readonly entries: readonly MenuEntry[];
  readonly host: Element;
  readonly returnTo: Element | null;
}

export interface DialogOptions {
  readonly className?: string;
  readonly title?: string;
  /** The accessible name, when it differs from the visible title. */
  readonly label?: string;
  readonly body: ReactNode;
  readonly onClose?: () => void;
}

export interface OpenDialog extends DialogOptions {
  readonly id: number;
}

interface Overlays {
  /** The open menu and its submenus, outermost first. */
  readonly menus: readonly OpenMenu[];
  readonly dialogs: readonly OpenDialog[];
  readonly toast: { readonly id: number; readonly text: string; readonly host: Element } | null;
  readonly announcement: { readonly id: number; readonly text: string };
}

export const overlays = createStore<Overlays>({ menus: [], dialogs: [], toast: null, announcement: { id: 0, text: "" } });

let serial = 0;
const nextId = () => ++serial;

/** Draws at once, because the caller measures the overlay or moves the focus into it next. */
const show = (patch: Partial<Overlays>) => flushSync(() => overlays.set(patch));

/** Sits beside the app in index.html, so it exists before the first render. */
export function overlayRoot(): HTMLElement {
  const root = document.getElementById("overlays");
  if (!root) throw new Error("index.html has no #overlays element");
  return root;
}

export const topDialog = () => [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);

/** The top layer hides everything outside an open dialog, so menus and toasts have to be drawn inside it. */
const host = () => topDialog() ?? overlayRoot();

export function closeMenusFrom(level: number) {
  const { menus } = overlays.get();
  if (menus.length <= level) return;
  show({ menus: menus.slice(0, level) });
  for (const menu of menus.slice(level)) {
    if (menu.anchor instanceof Element) menu.anchor.removeAttribute("aria-expanded");
    menu.onClose?.();
  }
}

export function closeMenus({ restoreFocus = false } = {}) {
  const first = overlays.get().menus[0];
  closeMenusFrom(0);
  if (restoreFocus && first?.returnTo instanceof HTMLElement) first.returnTo.focus({ preventScroll: true });
}

export const menuOpen = () => overlays.get().menus.length > 0;

function pushMenu(anchor: Anchor, entries: readonly MenuEntry[], options: MenuOptions, level: number) {
  closeMenusFrom(level);
  const onElement = anchor instanceof Element;
  if (onElement) anchor.setAttribute("aria-expanded", "true");
  const returnTo = onElement ? anchor : document.activeElement;
  show({ menus: [...overlays.get().menus, { ...options, id: nextId(), anchor, entries, host: host(), returnTo }] });
}

/** Opens a menu at an element or a point. Asking again for the same element closes it. */
export function openMenu(anchor: Anchor, entries: readonly MenuEntry[], options: MenuOptions = {}) {
  if (overlays.get().menus[0]?.anchor === anchor) closeMenus({ restoreFocus: true });
  else pushMenu(anchor, entries, options, 0);
}

export const openSubmenu = (anchor: HTMLElement, entries: readonly MenuEntry[], level: number, focus?: MenuOptions["focus"]) =>
  pushMenu(anchor, entries, { side: "right", ...(focus && { focus }) }, level);

export function openDialog(options: DialogOptions) {
  closeMenus();
  show({ dialogs: [...overlays.get().dialogs, { ...options, id: nextId() }] });
}

export const removeDialog = (id: number) => overlays.set({ dialogs: overlays.get().dialogs.filter((dialog) => dialog.id !== id) });

export const closeDialog = () => topDialog()?.close();

let toastTimer = 0;
export function toast(text: string) {
  announce(text);
  overlays.set({ toast: { id: nextId(), text, host: host() } });
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => overlays.set({ toast: null }), 2600);
}

export const announce = (text: string) => overlays.set({ announcement: { id: nextId(), text } });
