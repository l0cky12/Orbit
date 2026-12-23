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
  readonly label?: string;
  readonly body: ReactNode;
  readonly onClose?: () => void;
}

export interface OpenDialog extends DialogOptions {
  readonly id: number;
}

interface Overlays {
  readonly menus: readonly OpenMenu[];
  readonly dialogs: readonly OpenDialog[];
  readonly toast: { readonly id: number; readonly text: string; readonly host: Element; readonly age: number } | null;
  readonly announcements: readonly { readonly id: number; readonly text: string; readonly host: string }[];
}

export const overlays = createStore<Overlays>({ menus: [], dialogs: [], toast: null, announcements: [] });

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
  moveAnnouncements();
}

export const removeDialog = (id: number) => overlays.set({ dialogs: overlays.get().dialogs.filter((dialog) => dialog.id !== id) });

export const closeDialog = () => topDialog()?.close();

let toastTimer = 0;
let toastStart = 0;
export function toast(text: string) {
  announce(text);
  overlays.set({ toast: { id: nextId(), text, host: host(), age: 0 } });
  toastStart = performance.now();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => overlays.set({ toast: null }), 2600);
}

/** A closing dialog takes its notices with it. The age lets the toast go on with its animation in the new place. */
export function keepNotices(closed: Element) {
  const { toast } = overlays.get();
  if (toast?.host === closed) overlays.set({ toast: { ...toast, host: host(), age: performance.now() - toastStart } });
  moveAnnouncements();
}

/** A browser reports new text to a screen reader a moment after it draws it. No event tells the page when. */
const REPORTING_MS = 100;
let reported = 0;
let settling = 0;
let waiting: string[] = [];

export function announce(text: string) {
  waiting.push(text);
  if (!settling) fillRegion();
}

/** Text that was not reported yet stays beside the new text, because replacing it would silence it. */
function fillRegion() {
  settling = 0;
  const added = waiting.map((text) => ({ id: nextId(), text, host: host().id }));
  waiting = [];
  overlays.set({ announcements: [...overlays.get().announcements.filter(({ id }) => id > reported), ...added] });
  const newest = serial;
  requestAnimationFrame(() => setTimeout(() => { reported = newest; }, REPORTING_MS));
}

/**
 * Another region is on top now, and it needs a moment before a browser reports what is put in it.
 * Text left in a covered region is announced again when the dialog above it closes, so only text that was not reported goes along.
 */
function moveAnnouncements() {
  const { announcements } = overlays.get();
  const top = host().id;
  waiting.unshift(...announcements.filter(({ id, host }) => host !== top && id > reported).map(({ text }) => text));
  overlays.set({ announcements: announcements.filter(({ host }) => host === top) });
  clearTimeout(settling);
  settling = window.setTimeout(fillRegion, REPORTING_MS);
}
