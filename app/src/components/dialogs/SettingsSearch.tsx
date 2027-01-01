import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { firstCleanup } from "../../core/voice/cleanup";
import type { IconName } from "../../lib/icon-paths";
import { createStore, useStore } from "../../lib/store";
import { useDesktopStatus } from "../../native/desktop";
import { build } from "../../ui/build";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { closeDialog } from "../../ui/overlay-state";
import { showsSample } from "../../ui/params";
import { mode, routineSuggestions, useView } from "../../ui/session";
import { Icon } from "../Icon";
import { readPermissions } from "./permissions";
import type { SettingsPage } from "./settings";
import { findSettings, markedParts, placesIn, reasonFor, type Facts, type Place, type Target } from "./settings-search";
import { staged } from "./updates";

const noSuggestions = createStore({ settings: null });

function useFacts(): Facts {
  const status = useDesktopStatus();
  const access = useHomeCapabilities();
  const suggestions = useStore<{ readonly settings: unknown }, boolean>(routineSuggestions?.store ?? noSuggestions, ({ settings }) => settings !== null);
  const cleanup = useView((v) => (v.prefs.cleanup ?? firstCleanup).on);
  const [permissions, setPermissions] = useState({ cloudNetwork: false, reviewer: false });
  useEffect(() => {
    let active = true;
    void readPermissions().then(({ cloud, mode: review }) => {
      if (active) setPermissions({ cloudNetwork: Boolean(cloud), reviewer: review === "auto" });
    }, () => {});
    return () => { active = false; };
  }, []);
  return {
    desktop: build.desktopSettings,
    home: mode.kind === "home",
    homeClouds: access.kind === "home" && (access.boxes || access.byoBoxes),
    sample: showsSample && !build.desktopSettings,
    hyprland: Boolean(status?.hyprland),
    suggestions, staged, cleanup, ...permissions,
  };
}

const Marked = ({ text, query }: { text: string; query: string }) =>
  markedParts(text, query).map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : part));

const countOf = (count: number) => (count === 1 ? "1 result" : `${count} results`);

interface SearchProps {
  readonly pages: readonly { readonly id: SettingsPage; readonly label: string; readonly icon: IconName }[];
  readonly onPick: (target: Target) => void;
  /** What shows while nothing is typed. */
  readonly children: ReactNode;
}

export function SettingsSearch({ pages, onPick, children }: SearchProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("");
  const facts = useFacts();
  const places = placesIn(pages, facts);
  const found = findSettings(query, places);
  const searching = query.trim() !== "";
  const index = Math.max(0, found.findIndex(({ key }) => key === active));
  const type = (text: string) => {
    setQuery(text);
    setActive("");
  };
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [query, index]);
  const pick = ({ target }: Place) => {
    type("");
    onPick(target);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      // WebKit consumes Escape even when a search field is empty.
      event.preventDefault();
      if (query) type("");
      else if (!event.repeat) closeDialog();
    } else if (found.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActive(found.at((index + (event.key === "ArrowDown" ? 1 : -1)) % found.length)!.key);
    } else if (found.length && event.key === "Enter" && !event.repeat) {
      event.preventDefault();
      pick(found[index]!);
    }
  };
  return (
    <div className="settings-side" data-searching={searching || undefined}>
      <label className="library-search settings-search">
        <Icon name="search" size={15} />
        <input
          ref={input} type="search" role="combobox" placeholder="Search settings" aria-label="Search settings" autoComplete="off" spellCheck={false}
          aria-autocomplete="list" aria-expanded={found.length > 0} aria-controls={found.length ? id : undefined}
          aria-activedescendant={found.length ? `${id}${index}` : undefined}
          value={query} onChange={({ target }) => type(target.value)} onKeyDown={onKeyDown}
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={() => { type(""); input.current?.focus(); }}><Icon name="close" size={14} /></button>
        )}
      </label>
      <p className="settings-count" role="status">{searching && (found.length ? countOf(found.length) : "No settings found")}</p>
      {!searching ? children : found.length ? (
        <div ref={list} className="settings-results scrolls" id={id} role="listbox" aria-label="Settings found" onMouseDown={(event) => event.preventDefault()}>
          {found.map((each, at) => {
            const reason = reasonFor(each, query);
            return (
              <div
                key={each.key} role="option" id={`${id}${at}`} aria-selected={at === index}
                onMouseMove={({ movementX, movementY }) => { if (movementX || movementY) setActive(each.key); }} onClick={() => pick(each)}
              >
                <Icon name={pages.find((page) => page.id === each.target.page)!.icon} size={17} />
                <span>
                  <b><Marked text={each.label} query={query} /></b>
                  <small>{each.path.length ? <Marked text={each.path.join(" › ")} query={query} /> : "Settings page"}</small>
                  {reason && <small className="settings-reason"><Marked text={reason} query={query} /></small>}
                </span>
              </div>
            );
          })}
        </div>
      ) : <p className="settings-none">Try another word, or a page name such as Voice.</p>}
    </div>
  );
}

const WAIT_MS = 3000;
const HOLD_MS = 2000;
const CHECK_MS = 50;
const HEADINGS = "h2, h3, summary";
const ROW_LABELS = ".setting-row b";
const CONTROLS = "summary, button, input, select, textarea, a[href], [tabindex='0']";

const textOf = (element: Element) => element.textContent.trim();

function lookFor(page: HTMLElement, { text, at, under }: Target["seek"][number]): HTMLElement | undefined {
  if (at) return page.querySelector<HTMLElement>(at) ?? undefined;
  const named = (selector: string, name: string) => [...page.querySelectorAll<HTMLElement>(selector)].filter((element) => textOf(element) === name);
  const section = under && named(HEADINGS, under)[0]?.closest("section");
  const rows = named(ROW_LABELS, text);
  return under === undefined && !rows.length ? named(HEADINGS, text)[0] : (rows.find((row) => section && section.contains(row)) ?? rows[0]);
}

function goTo(element: HTMLElement): HTMLElement {
  for (let details = element.closest("details"); details; details = details.parentElement?.closest("details") ?? null) details.open = true;
  const row = element.closest<HTMLElement>(".setting-row");
  const box = row ?? (element.matches(":disabled") ? element.parentElement! : element);
  const control = box.matches(CONTROLS) ? box : row?.querySelector<HTMLElement>(`:is(${CONTROLS}):not(:disabled, [tabindex="-1"])`);
  if (!control) box.tabIndex = -1;
  box.scrollIntoView({ block: row ? "center" : "nearest" });
  (control ?? box).focus({ preventScroll: true });
  box.dataset.found = "";
  return box;
}

function isInView(box: HTMLElement, page: HTMLElement) {
  const { top, bottom } = box.getBoundingClientRect();
  const view = page.getBoundingClientRect();
  return top < view.bottom && bottom > view.top;
}

const INPUTS = ["keydown", "pointerdown", "wheel", "touchstart"] as const;

/**
 * Goes to the setting when the page shows it, and takes the section if the setting never comes.
 * A page that still loads can move or replace the setting, or take the focus, so this holds it for a moment or until the user does something.
 */
export function useReveal(page: RefObject<HTMLDivElement | null>, target: Target | undefined) {
  useEffect(() => {
    const root = page.current;
    if (!root || !target) return;
    const [best, ...others] = target.seek;
    if (!best) {
      root.scrollTop = 0;
      root.focus({ preventScroll: true });
      return;
    }
    let box: HTMLElement | undefined;
    let end = performance.now() + WAIT_MS;
    const hold = (element: HTMLElement | undefined) => {
      if (!element || (box?.contains(element) && box.contains(document.activeElement) && isInView(box, root))) return;
      if (!box) end = performance.now() + HOLD_MS;
      else delete box.dataset.found;
      box = goTo(element);
    };
    const stop = () => {
      clearInterval(timer);
      for (const name of INPUTS) document.removeEventListener(name, onInput, true);
      delete box?.dataset.found;
    };
    const onInput = (event: Event) => {
      // The Enter that chose the result must not press the control it leads to.
      if (event instanceof KeyboardEvent && event.repeat) event.preventDefault();
      else stop();
    };
    const check = () => {
      const isLate = performance.now() > end;
      if (!isLate) return hold(lookFor(root, best) ?? (box && others.map((other) => lookFor(root, other)).find(Boolean)));
      if (box) return stop();
      hold(others.map((other) => lookFor(root, other)).find(Boolean) ?? root);
    };
    const timer = setInterval(check, CHECK_MS);
    for (const name of INPUTS) document.addEventListener(name, onInput, { capture: true, passive: false });
    check();
    return stop;
  }, [page, target]);
}
