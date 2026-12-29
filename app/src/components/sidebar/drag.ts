import { isPinned, sameEntry, type Entry, type Spot } from "../../core/arrangement";
import { groupsNow, moveTo, nameOf, sectionOf } from "../../ui/arrange";
import { closeMenus } from "../../ui/overlay-state";
import { core } from "../../ui/session";
import { roomsWork } from "../multi-agent/state";
import { openJoinRoom, openMakeRoom } from "../multi-agent/RoomDialogs";

/**
 * The part of a card at its top and at its bottom that means "next to it". The middle means "on it". Of six sizes from 0.15
 * to 0.4, a quarter had the fewest wrong drops for a pointer that misses its aim by 7px.
 */
const EDGE = 0.25;
const START_PX = 5;
const SCROLL_ZONE = 44;
const SCROLL_STEP = 9;

type Target =
  | { readonly kind: "on"; readonly entry: Entry; readonly el: Element }
  | { readonly kind: "between"; readonly spot: Spot; readonly line: number }
  | { readonly kind: "section"; readonly spot: Spot; readonly el: Element };

const CARDS = "#pinned [data-bot], #roster [data-bot], #roster [data-room]";

function entryOf(el: Element): Entry | null {
  if (!(el instanceof HTMLElement)) return null;
  const { bot, room } = el.dataset;
  return bot ? { kind: "bot", id: bot } : room ? { kind: "room", id: room } : null;
}

const inside = ({ left, right, top, bottom }: DOMRect, x: number, y: number) => x >= left && x <= right && y >= top && y <= bottom;

/** What a drop at this point does, or null when it does nothing. */
function targetAt(dragged: Entry, x: number, y: number): Target | null {
  const roster = document.getElementById("roster");
  const scroller = roster?.parentElement;
  if (!roster || !scroller || !inside(scroller.getBoundingClientRect(), x, y)) return null;
  const joins = dragged.kind === "bot" && roomsWork();
  for (const el of document.querySelectorAll("#pinned [data-bot]")) {
    const entry = entryOf(el);
    if (entry && inside(el.getBoundingClientRect(), x, y)) return joins && !sameEntry(entry, dragged) ? { kind: "on", entry, el } : null;
  }

  const bot = dragged.kind === "bot" ? core.snapshot().bots.find(({ id }) => id === dragged.id) : undefined;
  const isFixed = bot?.primary === true;
  const staysPinned = bot !== undefined && isPinned(bot);
  const groups = groupsNow();
  const headOf = (section: string) => roster.querySelector(`[data-section="${CSS.escape(section)}"]`);
  const into = (section: string): Target | null => {
    const el = headOf(section);
    return el && !isFixed && !(staysPinned && sectionOf(dragged) === section) ? { kind: "section", el, spot: { section, before: groups.find(({ name }) => name === section)?.entries[0] ?? null } } : null;
  };
  const between = (spot: Spot, line: number): Target | null => {
    if (isFixed) return null;
    if (staysPinned) return into(spot.section);
    const entries = groups.find(({ name }) => name === spot.section)?.entries ?? [];
    const at = entries.findIndex((each) => sameEntry(each, dragged));
    // Both sides of a card are where it is already.
    if (sameEntry(spot.before, dragged) || (at >= 0 && sameEntry(entries[at + 1] ?? null, spot.before))) return null;
    return { kind: "between", spot, line };
  };

  let section = "";
  let end = roster.getBoundingClientRect().top;
  const gap = Number.parseFloat(getComputedStyle(roster).rowGap) || 0;
  for (const el of roster.children) {
    if (!(el instanceof HTMLElement)) continue;
    const box = el.getBoundingClientRect();
    if (el.dataset.section !== undefined) section = el.dataset.section;
    end = box.bottom;
    if (y > box.bottom + gap / 2) continue;
    if (y < box.top - gap / 2) return null;
    const entry = entryOf(el);
    if (!entry) return into(section);
    if (sameEntry(entry, dragged)) return null;
    const part = (y - box.top) / box.height;
    const edge = joins ? EDGE : 0.5;
    if (joins && part >= edge && part <= 1 - edge) return { kind: "on", entry, el };
    if (part < 0.5) return between({ section, before: entry }, box.top - gap / 2);
    const entries = groups.find(({ name }) => name === section)?.entries ?? [];
    return between({ section, before: entries[entries.findIndex((each) => sameEntry(each, entry)) + 1] ?? null }, box.bottom + gap / 2);
  }
  // Below the last card is the end of the last section. The Archived list is not a place to drop.
  const archived = document.getElementById("archived")?.getBoundingClientRect();
  return archived && inside(archived, x, y) ? null : between({ section, before: null }, end + gap / 2);
}

function drop(dragged: Entry, target: Target) {
  if (target.kind !== "on") return moveTo(dragged, target.spot);
  if (target.entry.kind === "bot") openMakeRoom(dragged.id, target.entry.id);
  else openJoinRoom(dragged.id, target.entry.id);
}

/** The face and the name of the card, small enough to leave the card under the pointer readable. */
function ghostOf(card: HTMLElement, dragged: Entry) {
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  ghost.setAttribute("aria-hidden", "true");
  const face = card.querySelector(".row-face, .pin-face .avatar")?.cloneNode(true);
  const name = document.createElement("span");
  name.textContent = nameOf(dragged);
  ghost.append(...(face ? [face] : []), name);
  return ghost;
}

function showTarget(line: HTMLElement, target: Target | null) {
  for (const el of document.querySelectorAll("[data-drop]")) el.removeAttribute("data-drop");
  if (target && target.kind !== "between") target.el.setAttribute("data-drop", "");
  line.hidden = target?.kind !== "between";
  const roster = document.getElementById("roster");
  if (target?.kind !== "between" || !roster) return;
  const { left, right } = roster.getBoundingClientRect();
  const style = getComputedStyle(roster);
  const [start, end] = [left + Number.parseFloat(style.paddingLeft), right - Number.parseFloat(style.paddingRight)];
  Object.assign(line.style, { left: `${start}px`, width: `${end - start}px`, top: `${target.line}px` });
}

/** Follows one press on a card. It becomes a drag once the pointer has moved, and until then it is a click. */
export function startDrag(down: PointerEvent) {
  if (down.button !== 0 || down.pointerType === "touch" || !(down.target instanceof Element)) return;
  const card = down.target.closest<HTMLElement>(CARDS);
  const dragged = card && entryOf(card);
  if (!card || !dragged) return;
  const scroller = card.closest(".sidebar-scroll");
  const over = new AbortController();
  const { signal } = over;
  let at = { x: down.clientX, y: down.clientY };
  let shown: { ghost: HTMLElement; line: HTMLElement } | null = null;
  let target: Target | null = null;
  let frame = 0;

  const update = () => {
    if (!shown) return;
    target = targetAt(dragged, at.x, at.y);
    shown.ghost.style.translate = `${at.x + 14}px ${at.y + 10}px`;
    showTarget(shown.line, target);
  };
  const scroll = () => {
    frame = requestAnimationFrame(scroll);
    if (!scroller) return;
    const { top, bottom, left, right } = scroller.getBoundingClientRect();
    if (at.x < left || at.x > right) return;
    const by = at.y < top + SCROLL_ZONE ? -SCROLL_STEP : at.y > bottom - SCROLL_ZONE ? SCROLL_STEP : 0;
    const before = scroller.scrollTop;
    if (by) scroller.scrollTop += by;
    if (scroller.scrollTop !== before) update();
  };
  const end = () => {
    over.abort();
    cancelAnimationFrame(frame);
    if (!shown) return;
    showTarget(shown.line, null);
    shown.ghost.remove();
    shown.line.remove();
    card.removeAttribute("data-dragged");
    document.documentElement.removeAttribute("data-dragging");
    // The release of a drag over its own card is not a click on it.
    const swallow = (event: Event) => event.stopPropagation();
    addEventListener("click", swallow, { capture: true });
    setTimeout(() => removeEventListener("click", swallow, { capture: true }));
  };
  const begin = () => {
    closeMenus();
    const line = document.createElement("div");
    line.className = "drop-line";
    shown = { ghost: ghostOf(card, dragged), line };
    document.body.append(shown.ghost, line);
    card.setAttribute("data-dragged", "");
    document.documentElement.setAttribute("data-dragging", "");
    frame = requestAnimationFrame(scroll);
  };

  addEventListener("pointermove", (event) => {
    if (event.pointerId !== down.pointerId) return;
    at = { x: event.clientX, y: event.clientY };
    if (!shown && Math.hypot(at.x - down.clientX, at.y - down.clientY) >= START_PX) begin();
    update();
  }, { signal });
  addEventListener("pointerup", (event) => {
    if (event.pointerId !== down.pointerId) return;
    const last = shown && targetAt(dragged, event.clientX, event.clientY);
    end();
    if (last) drop(dragged, last);
  }, { signal });
  addEventListener("pointercancel", end, { signal });
  addEventListener("blur", end, { signal });
  addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !shown) return;
    event.preventDefault();
    event.stopPropagation();
    end();
  }, { signal, capture: true });
}
