import { useLayoutEffect, useRef, useState } from "react";
import type { Item } from "../../core/types";
import { params } from "../../ui/params";
import { useView } from "../../ui/session";
import type { View } from "../../ui/state";
import { highlight, rangeIn, textNodes } from "./highlight";
import { scroller } from "./scrolling";

const SEARCHED_CLASSES = ["bubble", "card-title", "option-label"];
const SEARCHED = SEARCHED_CLASSES.map((name) => `.${name}`).join(", ");
const COVERED = { top: 120, bottom: 130 };

/* "İ" is the only letter that an ignore-case search does not match with its small letter. */
const plainI = (text: string) => text.replaceAll("İ", "i");

function search(root: Element, query: string): Range[] {
  const literal = new RegExp(plainI(query).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu");
  return textNodes(root).flatMap((node) =>
    node.parentElement?.closest(SEARCHED)
      ? Array.from(plainI(node.data).matchAll(literal), (match) => rangeIn(node, match.index, match[0].length))
      : [],
  );
}

function changesSearch({ type, target, oldValue, addedNodes, removedNodes }: MutationRecord) {
  if (type === "attributes" && target instanceof Element) {
    const hadSearchClass = (oldValue ?? "").split(/[ \t\n\f\r]+/).some((name) => SEARCHED_CLASSES.includes(name));
    return target.matches(SEARCHED) !== hadSearchClass;
  }

  const element = target instanceof Element ? target : target.parentElement;
  if (element?.closest(SEARCHED)) return true;
  return type === "childList" && [...addedNodes, ...removedNodes].some(
    (node) => node instanceof Element && (node.matches(SEARCHED) || node.querySelector(SEARCHED) !== null),
  );
}

function reveal(range: Range, el: Element) {
  const box = range.getBoundingClientRect();
  if (box.top >= COVERED.top && box.bottom <= el.clientHeight - COVERED.bottom) return;
  el.scrollBy({ top: box.top - el.clientHeight / 2, behavior: params.frozen ? "instant" : "smooth" });
}

export interface Matches {
  current: number;
  total: number;
}

const NO_MATCHES: Matches = { current: 0, total: 0 };

export function useMatches(items: readonly Item[]): Matches {
  const find = useView((v) => v.find);
  const query = find?.query;
  const [matches, setMatches] = useState(NO_MATCHES);
  const select = useRef<((find: View["find"]) => void) | null>(null);

  useLayoutEffect(() => {
    const el = scroller();
    if (!query || !el) {
      setMatches(NO_MATCHES);
      return;
    }

    let ranges = search(el, query);
    let selected: View["find"] = null;
    let revealed: View["find"] = null;
    highlight("find", ranges);

    const update = (invalidated: boolean) => {
      if (invalidated) {
        ranges = search(el, query);
        highlight("find", ranges);
      }
      const total = ranges.length;
      const at = selected && total ? ((selected.index % total) + total) % total : 0;
      const range = ranges[at];
      const current = range ? at + 1 : 0;
      highlight("find-current", range ? [range] : []);
      setMatches((old) => old.current === current && old.total === total ? old : { current, total });
      if (range && selected?.moved && revealed !== selected) {
        revealed = selected;
        reveal(range, el);
      }
    };

    const observer = new MutationObserver((records) => {
      if (records.some(changesSearch)) update(true);
    });
    observer.observe(el, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ["class"],
      attributeOldValue: true,
    });
    select.current = (next) => {
      selected = next;
      // An item commit can change the transcript before the observer runs.
      update(observer.takeRecords().some(changesSearch));
    };

    return () => {
      observer.disconnect();
      select.current = null;
      highlight("find", []);
      highlight("find-current", []);
    };
  }, [query]);

  useLayoutEffect(() => {
    select.current?.(find);
  }, [find, items]);

  return matches;
}
