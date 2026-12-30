import { defaultRangeExtractor, useVirtualizer, type Range, type Virtualizer } from "@tanstack/react-virtual";
import { memo, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { useStore } from "../../lib/store";
import { overlays } from "../../ui/overlay-state";
import { useView } from "../../ui/session";
import { idOf, type Row } from "./groups";
import { NO_SLOTS, slotsFor, type Slots } from "./slots";

interface Props<T extends Row> {
  items: readonly T[];
  /** How many of `items` the group shows. The rest wait behind "Show all". */
  limit: number;
  /** `hidden`: built ahead behind "Show all", so it must stay out of the tab order. */
  renderRow: (item: T, index: number, hidden: boolean) => ReactNode;
}

/** How many files a group shows until "Show all". */
export const GROUP_SIZE = 6;
const OVERSCAN = 8;
const FILE = "[data-index]:not([data-waiting]) .library-open";

function focusFile(button: HTMLElement) {
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: "nearest" });
}

export function focusLibraryRow(scope: HTMLElement, index: number) {
  const file = scope.querySelector<HTMLElement>(`[data-index="${index}"]:not([data-waiting]) .library-open`);
  if (file) focusFile(file);
}

function moveFile(event: KeyboardEvent<HTMLDivElement>) {
  const { target, key, currentTarget } = event;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
  if (!(target instanceof HTMLElement) || !target.matches(".library-open")) return;
  if (!["Home", "End", "ArrowDown", "ArrowUp"].includes(key)) return;
  event.preventDefault();
  const scope = key === "Home" || key === "End" ? currentTarget : document.getElementById("library-list")!;
  const buttons = [...scope.querySelectorAll<HTMLElement>(FILE)];
  if (key === "Home") return focusFile(buttons[0]!);
  if (key === "End") return focusFile(buttons.at(-1)!);
  const next = buttons[buttons.indexOf(target) + (key === "ArrowDown" ? 1 : -1)];
  if (next) focusFile(next);
  else if (key === "ArrowUp") document.getElementById("library-search")?.focus();
}

/* The ResizeObserver reports a row's height after the browser lays out the frame. Reading it as
   the row mounts would force a layout of the whole pane for every batch of rows. */
function measureRow(row: Element, entry: ResizeObserverEntry | undefined, rows: Virtualizer<HTMLElement, Element>) {
  const box = entry?.borderBoxSize[0];
  if (box) return Math.round(box.blockSize);
  const index = rows.indexFromElement(row);
  return rows.itemSizeCache.get(rows.options.getItemKey(index)) ?? rows.options.estimateSize(index);
}

function whenIdle(run: () => void) {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(run, { timeout: 1000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(run, 200);
  return () => clearTimeout(id);
}

/** Rows built per idle callback: what WebKit lays out in a few milliseconds, so input never waits long. */
const CHUNK = 8;

/**
 * Builds the rows a step is likely to need while the Library is idle, a few at a time, so the step
 * only shows or scrolls to rows that are already laid out: building rows is most of a step's cost in
 * WebKit. Returns how many of the `wanted` rows, in order, may exist. Other files start it again, so
 * typing a search builds only what the search shows.
 */
function useIdleRows(items: readonly Row[], wanted: number) {
  const [state, setState] = useState({ items, built: 0 });
  const built = state.items === items ? state.built : 0;
  useEffect(() => {
    if (built >= wanted) return;
    return whenIdle(() => startTransition(() => setState({ items, built: Math.min(wanted, built + CHUNK) })));
  }, [items, built, wanted]);
  return built;
}

interface RowProps<T extends Row> {
  item: T;
  index: number;
  top: number;
  /** Behind "Show all", built ahead. The list clips it, and it's hidden from screen readers and the
      tab order by attributes alone: hiding it with `inert` or `visibility` would restyle every element
      in the row to show it, which costs WebKit 8 ms for a screenful. */
  waiting: boolean;
  size: number;
  measure: ((node: HTMLDivElement | null) => void) | undefined;
  renderRow: Props<T>["renderRow"];
}

/* Memoized, so a scroll that leaves a row in place doesn't render it again. */
const PlacedRow = memo(function PlacedRow<T extends Row>({ item, index, top, waiting, size, measure, renderRow }: RowProps<T>) {
  return (
    <div
      ref={measure}
      role="listitem"
      data-waiting={waiting || undefined}
      aria-hidden={waiting || undefined}
      aria-posinset={index + 1}
      aria-setsize={size}
      data-index={index}
      style={{ position: "absolute", top, left: 0, right: 0, overflowAnchor: "none" }}
    >
      {renderRow(item, index, waiting)}
    </div>
  );
}) as <T extends Row>(props: RowProps<T>) => ReactElement;

/** The rows from `start` to `end` that exist in a group of `count`. */
function span(start: number, end: number, count: number) {
  const first = Math.max(0, start);
  return Array.from({ length: Math.max(0, Math.min(count, end) - first) }, (_, i) => first + i);
}

function WindowedRows<T extends Row>({ items, limit, renderRow, rowHeight }: Props<T> & { rowHeight: number }) {
  const list = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [screen, setScreen] = useState(0);
  const [focused, setFocused] = useState<string>();
  const anchor = useStore(overlays, (state) => state.menus[0]?.anchor);
  const menu = anchor instanceof HTMLElement ? anchor.dataset.name : undefined;
  const all = limit === items.length;
  const getItemKey = useCallback((index: number) => idOf(items[index]!), [items]);

  /* The group keeps a screenful of rows at its top, at its bottom, and where it was last shown in
     between. Show all, Home, End and dragging the scrollbar to an end show rows that exist, and a jump
     anywhere else gives the rows in between new files instead of building new rows. Until Show all, it
     builds only the first screenful: showing more rows at once would restyle more. */
  const reach = screen + 1 + OVERSCAN;
  const spread = reach + OVERSCAN;
  const between = useRef<{ items: readonly T[]; first: number }>(undefined);
  const count = items.length;
  const from = between.current?.items === items ? between.current.first : Math.floor((count - spread) / 2);
  /* In build order. Showing all files keeps what is built, so the list before it is where the list
     after it starts: the first screenful, then the last file, which End needs. */
  const ends = useMemo(() => [...span(0, reach, count), ...(all ? span(count - reach, count, count).reverse() : [count - 1])], [all, count, reach]);
  const middle = useMemo(() => all ? span(from, from + spread, count) : [], [all, count, from, spread]);
  const built = useIdleRows(items, ends.length + middle.length);
  const warm = useMemo(() => ends.slice(0, built), [ends, built]);
  const spare = useMemo(() => middle.slice(0, Math.max(0, built - ends.length)), [middle, built, ends]);

  const rangeExtractor = useMemo(() => {
    const keep = [0, limit - 1, ...(all ? warm : span(0, limit, limit))];
    const active = focused ? items.findIndex((item) => idOf(item) === focused) : -1;
    const anchorIndex = menu ? items.findIndex((item) => idOf(item) === menu) : -1;
    if (anchorIndex >= 0 && anchorIndex < limit) keep.push(anchorIndex);
    if (active >= 0 && active < limit) {
      keep.push(active);
      if (active > 0) keep.push(active - 1);
      if (active + 1 < limit) keep.push(active + 1);
    }
    return (range: Range) => {
      const shown = defaultRangeExtractor(range);
      const inBetween = shown[0]! >= reach && shown.at(-1)! < limit - reach;
      return [...new Set([...shown, ...keep, ...(all && !inBetween ? spare : [])])].sort((a, b) => a - b);
    };
  }, [all, focused, items, limit, menu, reach, spare, warm]);

  const rows = useVirtualizer({
    count: limit,
    getScrollElement: () => document.getElementById("details-scroll"),
    getItemKey,
    estimateSize: () => rowHeight,
    measureElement: measureRow,
    scrollMargin,
    overscan: OVERSCAN,
    rangeExtractor,
  });

  /* Files behind "Show all" wait below the list, where they will appear. */
  const height = rows.getTotalSize();
  const placed = [
    ...rows.getVirtualItems().map(({ index, start }) => ({ index, top: start - scrollMargin, waiting: false })),
    ...(all ? [] : warm.filter((index) => index >= limit)).map((index) => ({ index, top: height + (index - limit) * rowHeight, waiting: true })),
  ];
  /* One callback per row index, so React measures a row again only when it shows another file. */
  const measures = useMemo(() => new Map<number, (node: HTMLDivElement | null) => void>(), [items]);
  const measure = (index: number) => {
    let callback = measures.get(index);
    if (!callback) measures.set(index, (callback = (node) => rows.measureElement(node)));
    return callback;
  };
  const committed = useRef<Slots>(NO_SLOTS);
  const slots = slotsFor(committed.current, placed.map(({ index }) => idOf(items[index]!)));
  useLayoutEffect(() => {
    committed.current = slots;
    const range = rows.range;
    if (all && range && range.startIndex - OVERSCAN >= reach && range.endIndex + OVERSCAN < limit - reach) {
      between.current = { items, first: range.startIndex - OVERSCAN };
    }
  });

  useLayoutEffect(() => {
    const node = list.current!;
    const pane = document.getElementById("details-scroll")!;
    const update = () => {
      setScrollMargin(node.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop);
      setScreen(Math.ceil(pane.clientHeight / rowHeight));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node.closest(".library")!);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [items, rowHeight]);

  return (
    <div
      ref={list}
      role="list"
      className="library-rows"
      style={{ position: "relative", height, overflow: "clip" }}
      onKeyDown={moveFile}
      onFocus={({ target }) => setFocused(target.dataset.name)}
    >
      {placed.map(({ index, top, waiting }, i) => (
        <PlacedRow
          key={slots.slots[i]}
          item={items[index]!}
          index={index}
          top={top}
          waiting={waiting}
          size={limit}
          measure={waiting ? undefined : measure(index)}
          renderRow={renderRow}
        />
      ))}
    </div>
  );
}

export function LibraryRows<T extends Row>(props: Props<T>) {
  const rowHeight = useView((v) => v.prefs.density === "compact" ? 54 : 62);
  /* A group with more files than it first shows is windowed from the start, so the files "Show all"
     reveals can be built ahead and the rows on screen stay. */
  if (props.items.length > GROUP_SIZE) return <WindowedRows key={rowHeight} rowHeight={rowHeight} {...props} />;
  return (
    <div className="library-rows" role="list" onKeyDown={moveFile}>
      {props.items.slice(0, props.limit).map((item, index) => (
        <div key={idOf(item)} role="listitem" data-index={index}>
          {props.renderRow(item, index, false)}
        </div>
      ))}
    </div>
  );
}
