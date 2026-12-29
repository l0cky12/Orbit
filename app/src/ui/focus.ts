/** Every item is a button, so Enter and Space press it without help. */
const LISTS = [
  { list: "#sidebar", item: ":is([data-bot], [data-room], [data-section] > button)" },
  { list: ".settings-nav", item: "[data-page]" },
  { list: '[role="tablist"]', item: '[role="tab"]' },
  { list: ".memories", item: "[data-memory] button" },
] as const;

const STEPS: Readonly<Record<string, (at: number, last: number) => number>> = {
  ArrowDown: (at) => at + 1,
  ArrowRight: (at) => at + 1,
  ArrowUp: (at) => at - 1,
  ArrowLeft: (at) => at - 1,
  Home: () => 0,
  End: (_, last) => last,
};

const held = ({ altKey, ctrlKey, metaKey }: KeyboardEvent) => altKey || ctrlKey || metaKey;

const visible = (scope: ParentNode, selector: string) => [...scope.querySelectorAll<HTMLElement>(selector)].filter((each) => each.checkVisibility({ visibilityProperty: true }));

/** Returns whether the key belongs to the list that has the focus. At either end the focus stays put. */
export function moveInList(event: KeyboardEvent) {
  const { key, target, shiftKey } = event;
  const step = STEPS[key];
  if (!step || held(event) || shiftKey || !(target instanceof HTMLElement)) return false;
  const found = LISTS.find(({ list, item }) => target.matches(`${list} ${item}`));
  const scope = found && target.closest(found.list);
  if (!found || !scope) return false;
  const items = visible(scope, found.item);
  const last = items.length - 1;
  items[Math.min(Math.max(step(items.indexOf(target), last), 0), last)]?.focus();
  return true;
}

const REGIONS = [
  { region: "#sidebar", starts: ["[data-bot][aria-current]", "[data-bot]"] },
  { region: "#chat", starts: ["#composer-input"] },
  { region: "#details", starts: ['[role="tab"][aria-selected="true"]'] },
] as const;

const FOCUSABLE = 'button:not(:disabled), input, textarea, [href], [tabindex]:not([tabindex="-1"])';

/** F6 and Shift F6 move the focus to the next or previous open pane. Returns whether the key was one of them. */
export function stepRegion(event: KeyboardEvent) {
  if (event.key !== "F6" || held(event)) return false;
  const open = REGIONS.flatMap(({ region, starts }) => {
    const pane = document.querySelector<HTMLElement>(region);
    return pane && !pane.inert && pane.checkVisibility() ? [{ pane, starts }] : [];
  });
  const by = event.shiftKey ? -1 : 1;
  const here = open.findIndex(({ pane }) => pane.contains(document.activeElement));
  const next = open.at(here === -1 && by === -1 ? -1 : (here + by) % open.length);
  if (next) [...next.starts, FOCUSABLE].map((start) => visible(next.pane, start)[0]).find(Boolean)?.focus();
  return true;
}
