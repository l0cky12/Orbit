import { useLayoutEffect, useRef, useState } from "react";
import type { Item } from "../../core/types";
import { params } from "../../ui/params";
import { useView } from "../../ui/session";
import type { View } from "../../ui/state";
import { highlight, rangeIn, textNodes } from "./highlight";
import { scroller } from "./scrolling";

const SEARCHED = ".bubble, .card-title, .option-label";
/** What the head and the dock cover. */
const COVERED = { top: 120, bottom: 130 };

function search(root: Element, query: string): Range[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  return textNodes(root).flatMap((node) => {
    if (!node.parentElement?.closest(SEARCHED)) return [];
    const hay = node.data.toLowerCase();
    const found: Range[] = [];
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      /* A few letters change length in lower case, which would push a range past the end of its text. */
      if (at + needle.length <= node.length) found.push(rangeIn(node, at, needle.length));
    }
    return found;
  });
}

function reveal(range: Range, el: Element) {
  const box = range.getBoundingClientRect();
  if (box.top >= COVERED.top && box.bottom <= el.clientHeight - COVERED.bottom) return;
  el.scrollBy({ top: box.top - el.clientHeight / 2, behavior: params.frozen ? "instant" : "smooth" });
}

export interface Matches {
  /** Counted from one. */
  current: number;
  total: number;
}

/** Marks what the find bar looks for, and scrolls to the current match after the user moves to it. */
export function useMatches(items: readonly Item[]): Matches {
  const find = useView((v) => v.find);
  const [matches, setMatches] = useState<Matches>({ current: 0, total: 0 });
  const revealed = useRef<View["find"]>(null);

  useLayoutEffect(() => {
    const el = scroller();
    const ranges = find && el ? search(el, find.query) : [];
    const total = ranges.length;
    const at = find && total ? ((find.index % total) + total) % total : 0;
    const range = ranges[at];
    highlight("find", ranges);
    highlight("find-current", range ? [range] : []);
    setMatches((old) => {
      const current = range ? at + 1 : 0;
      return old.current === current && old.total === total ? old : { current, total };
    });
    if (el && range && find?.moved && revealed.current !== find) {
      revealed.current = find;
      reveal(range, el);
    }
  }, [find, items]);

  return matches;
}
