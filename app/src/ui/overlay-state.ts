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
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly sub?: readonly MenuEntry[];
  readonly run?: () => void;
}
export type MenuEntry = "-" | { readonly body: ReactNode } | MenuAction;

export interface MenuOptions {
  readonly className?: string;
  readonly width?: number;
  readonly side?: "below" | "above" | "end" | "right";
  readonly frame?: Element | null;
  /** Distance above the frame. Without it, a menu that opens above sits on its anchor. */
  readonly lift?: number;
  /** Lines the right edges up instead of the left ones. `side: "end"` does this already. */
  readonly alignEnd?: boolean;
  /** Names a menu whose body is a small dialog and not a list of actions. */
  readonly dialogLabel?: string;
  readonly onClose?: () => void;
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
  readonly icon?: IconName;
  readonly label?: string;
  readonly body: ReactNode;
  readonly onClose?: () => void;
  /** Closing this dialog has a lasting effect, so only the user closes it. */
  readonly staysOpen?: boolean;
}

export interface OpenDialog extends DialogOptions {
  readonly id: number;
}

interface Overlays {
  readonly menus: readonly OpenMenu[];
  readonly dialogs: readonly OpenDialog[];
  readonly toast: { readonly id: number; readonly text: string; readonly host: Element; readonly age: number; readonly undo?: (() => void) | undefined } | null;
}

export const overlays = createStore<Overlays>({ menus: [], dialogs: [], toast: null });

let serial = 0;
const nextId = () => ++serial;

const show = (patch: Partial<Overlays>) => flushSync(() => overlays.set(patch));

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

/** A dialog that holds another one waits for work that it cannot stop, such as a move to Skydocked Home. */
export function closeOverlays() {
  closeMenus();
  for (const dialog of document.querySelectorAll<HTMLDialogElement>("#overlays dialog[open]")) {
    if (!dialog.matches("[data-stays-open], dialog dialog") && !dialog.querySelector("dialog[open]")) dialog.close();
  }
}

/** Long enough to read the change and to reach the button. */
const UNDO_SHOWN_MS = 10_000;
let toastTimer = 0;
let toastStart = 0;
export function toast(text: string, undo?: () => void) {
  if (overlays.get().toast?.text !== text) announce(text);
  overlays.set({ toast: { id: nextId(), text, host: host(), age: 0, undo } });
  toastStart = performance.now();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => overlays.set({ toast: null }), undo ? UNDO_SHOWN_MS : 2600);
}

/** A closing dialog takes its notices with it. The age lets the toast go on with its animation in the new place. */
export function keepNotices(closed: Element) {
  const { toast } = overlays.get();
  if (toast?.host === closed) overlays.set({ toast: { ...toast, host: host(), age: performance.now() - toastStart } });
}

declare global {
  interface Document {
    ariaNotify?(text: string): void;
  }
}

/** Chromium drops what is announced before the page is first drawn. */
const drawn = new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

/** Text in a live region goes unheard while a dialog covers it. The timer lets React put the change on the page first. */
export const announce = (text: string) => void drawn.then(() => setTimeout(() => document.ariaNotify?.(text)));
