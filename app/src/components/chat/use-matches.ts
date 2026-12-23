import { useLayoutEffect, useRef, useState } from "react";
import type { Item } from "../../core/types";
import { params } from "../../ui/params";
import { useView } from "../../ui/session";
import type { View } from "../../ui/state";
import { highlight, rangeIn, textNodes } from "./highlight";
import { scroller } from "./scrolling";

const SEARCHED = ".bubble, .card-title, .option-label";
const COVERED = { top: 120, bottom: 130 };

/* "İ" is the only letter that an ignore-case search does not match with its small letter. */
const plainI = (text: string) => text.replaceAll("İ", "i");

function search(root: Element, query: string): Range[] {
  if (!query) return [];
  const literal = new RegExp(plainI(query).replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), "giu");
  return textNodes(root).flatMap((node) =>
    node.parentElement?.closest(SEARCHED)
      ? Array.from(plainI(node.data).matchAll(literal), (match) => rangeIn(node, match.index, match[0].length))
      : [],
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
