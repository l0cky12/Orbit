import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { firstCleanup } from "../../core/voice/cleanup";
import type { IconName } from "../../lib/icon-paths";
import { createStore, useStore } from "../../lib/store";
import { useDesktopStatus } from "../../native/desktop";
import { build } from "../../ui/build";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { closeDialog } from "../../ui/overlay-state";
import { showsSample } from "../../ui/params";
import { mode, preferences, routineSuggestions, useView } from "../../ui/session";
import { Icon } from "../Icon";
import { vault } from "../vault/state";
import { readPermissions } from "./permissions";
import type { SettingsPage } from "./settings";
import { findSettings, markedParts, placesIn, reasonFor, type Facts, type Place, type Target } from "./settings-search";
import { staged } from "./updates";

const noSuggestions = createStore({ settings: null });

type SearchPages = readonly { readonly id: SettingsPage; readonly label: string }[];

/** What a search can find in this window. It asks for the permissions and the Vault lock only once somebody searches. */
export function usePlaces(pages: SearchPages, searching: boolean) {
  const hyprland = Boolean(useDesktopStatus()?.hyprland);
  const access = useHomeCapabilities();
  const homeClouds = access.kind === "home" && (access.boxes || access.byoBoxes);
  const suggestions = useStore<{ readonly settings: unknown }, boolean>(routineSuggestions?.store ?? noSuggestions, ({ settings }) => settings !== null);
  const cleanup = useView((v) => (v.prefs.cleanup ?? firstCleanup).on);
  const synced = useStore(preferences.status, ({ account }) => account !== null);
  const [permissions, setPermissions] = useState({ cloudNetwork: false, reviewer: false });
  const [vaultLocked, setVaultLocked] = useState<boolean | null>(null);
  useEffect(() => {
    if (!searching) return;
    let active = true;
    // Without an answer, search leaves out the settings that depend on it.
    readPermissions().then(({ cloud, mode: review }) => {
      if (active) setPermissions({ cloudNetwork: Boolean(cloud), reviewer: review === "auto" });
    }).catch(() => {});
    if (mode.kind !== "home") {
      vault.overview().then(({ locked }) => {
        if (active) setVaultLocked(locked === true);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [searching]);
  return useMemo(() => {
    const facts: Facts = {
      desktop: build.desktopSettings,
      home: mode.kind === "home",
      sample: showsSample && !build.desktopSettings,
      homeClouds, hyprland, suggestions, staged, cleanup, synced, vaultLocked, ...permissions,
    };
    return placesIn(pages, facts);
  }, [pages, homeClouds, hyprland, suggestions, cleanup, synced, vaultLocked, permissions]);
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
  const searching = query.trim() !== "";
  const places = usePlaces(pages, searching);
  const found = findSettings(query, places);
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
  const clear = () => {
    type("");
    input.current?.focus();
  };
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || (!query && event.target !== input.current)) return;
    // WebKit consumes Escape even when a search field is empty.
    event.preventDefault();
    if (query) clear();
    else if (!event.repeat) closeDialog();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (found.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setActive(found.at((index + (event.key === "ArrowDown" ? 1 : -1)) % found.length)!.key);
    } else if (found.length && event.key === "Enter" && !event.repeat) {
      event.preventDefault();
      pick(found[index]!);
    }
  };
  return (
    <div className="settings-side" data-searching={searching || undefined} onKeyDown={onEscape}>
      <label className="library-search settings-search">
        <Icon name="search" size={15} />
        <input
          ref={input} type="search" role="combobox" placeholder="Search settings" aria-label="Search settings" autoComplete="off" spellCheck={false}
          aria-autocomplete="list" aria-expanded={found.length > 0} aria-controls={found.length ? id : undefined}
          aria-activedescendant={found.length ? `${id}${index}` : undefined}
          value={query} onChange={({ target }) => type(target.value)} onKeyDown={onKeyDown}
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={clear}><Icon name="close" size={14} /></button>
        )}
      </label>
      <p className="settings-count" role="status">{searching && (found.length ? countOf(found.length) : "No settings found")}</p>
      {!searching ? children : found.length ? (
        <div ref={list} className="settings-results scrolls" id={id} role="listbox" tabIndex={-1} aria-label="Settings found" onMouseDown={(event) => event.preventDefault()}>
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
/** How long a page that has just opened may take the focus for itself. Later, the focus moves only because somebody moved it. */
const SETTLE_MS = 500;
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
  box.scrollIntoView({ block: row ? "center" : "start" });
  (control ?? box).focus({ preventScroll: true });
  box.dataset.found = "";
  return box;
}

function isInView(box: HTMLElement, page: HTMLElement) {
  const { top, bottom } = box.getBoundingClientRect();
  const view = page.getBoundingClientRect();
  return top < view.bottom && bottom > view.top;
}

const INPUTS = ["click", "keydown", "pointerdown", "wheel", "touchstart"] as const;

/**
 * Goes to the setting, or to its section until the page shows the setting.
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
    let isBest = false;
    let found = 0;
    let end = performance.now() + WAIT_MS;
    const hold = (element: HTMLElement) => {
      const { activeElement } = document;
      const hasFocus = box?.contains(activeElement) || (activeElement !== document.body && performance.now() > found + SETTLE_MS);
      if (box?.isConnected && box.contains(element) && hasFocus && isInView(box, root)) return;
      delete box?.dataset.found;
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
      if (performance.now() > end) {
        if (!box) root.focus({ preventScroll: true });
        return stop();
      }
      const wanted = lookFor(root, best);
      const element = wanted ?? others.map((other) => lookFor(root, other)).find(Boolean);
      if (!element) return;
      if (!box || (wanted && !isBest)) found = performance.now();
      if (wanted && !isBest) end = found + HOLD_MS;
      isBest ||= Boolean(wanted);
      hold(element);
    };
    const timer = setInterval(check, CHECK_MS);
    for (const name of INPUTS) document.addEventListener(name, onInput, { capture: true, passive: false });
    check();
    return stop;
  }, [page, target]);
}
