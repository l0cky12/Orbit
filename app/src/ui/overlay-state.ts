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

/** The host is the id of the element whose region holds the texts. It is null while a new region gets ready. */
interface Announcements {
  readonly host: string | null;
  readonly texts: readonly { readonly id: number; readonly text: string; readonly since: number }[];
}

interface Overlays {
  readonly menus: readonly OpenMenu[];
  readonly dialogs: readonly OpenDialog[];
  readonly toast: { readonly id: number; readonly text: string; readonly host: Element; readonly age: number } | null;
  readonly announcements: Announcements;
}

export const overlays = createStore<Overlays>({ menus: [], dialogs: [], toast: null, announcements: { host: null, texts: [] } });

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
  const covered = performance.now();
  show({ dialogs: [...overlays.get().dialogs, { ...options, id: nextId() }] });
  moveAnnouncements(covered);
}

export const removeDialog = (id: number) => overlays.set({ dialogs: overlays.get().dialogs.filter((dialog) => dialog.id !== id) });

export const closeDialog = () => topDialog()?.close();

let toastTimer = 0;
let toastStart = 0;
export function toast(text: string) {
  if (overlays.get().toast?.text !== text) announce(text);
  overlays.set({ toast: { id: nextId(), text, host: host(), age: 0 } });
  toastStart = performance.now();
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => overlays.set({ toast: null }), 2600);
}

/** A closing dialog takes its notices with it. The age lets the toast go on with its animation in the new place. */
export function keepNotices(closed: Element) {
  const { toast } = overlays.get();
  if (toast?.host === closed) overlays.set({ toast: { ...toast, host: host(), age: performance.now() - toastStart } });
  moveAnnouncements(performance.now());
}

const KEPT_TEXTS = 20;

/** Each text stays in the region, because a browser reports it a moment later and skips a text that has gone by then. */
export function announce(text: string) {
  const { announcements } = overlays.get();
  const texts = [...announcements.texts, { id: nextId(), text, since: performance.now() }].slice(-KEPT_TEXTS);
  overlays.set({ announcements: { ...announcements, texts } });
}

/** No event tells the page that a text has been reported. The slowest report measured in Chromium took 167 ms. */
const REPORTED_MS = 250;
const REGION_READY_MS = 100;
let regionTimer = window.setTimeout(fillRegion, REGION_READY_MS);
let emptiedAt = 0;

/**
 * Text left in a covered region is announced again when the dialog above it closes, so the covered region is emptied.
 * Text that may not have been reported yet moves to the region that is now on top.
 * The browser reports nothing while a dialog is being drawn, so that time must not count.
 */
function moveAnnouncements(now: number) {
  const { host: from, texts } = overlays.get().announcements;
  if (from === host().id) return;
  if (from !== null) {
    emptiedAt = now;
    overlays.set({ announcements: { host: null, texts: texts.filter(({ since }) => emptiedAt - since < REPORTED_MS) } });
  }
  clearTimeout(regionTimer);
  regionTimer = window.setTimeout(fillRegion, REGION_READY_MS);
}

/** The time that a text stood in earlier regions counts. Otherwise quick dialog changes would repeat it again and again. */
function fillRegion() {
  const now = performance.now();
  const texts = overlays.get().announcements.texts.map((entry) => ({ ...entry, since: now - Math.max(0, emptiedAt - entry.since) }));
  overlays.set({ announcements: { host: host().id, texts } });
}
