import { flushSync } from "react-dom";
import { view } from "../../ui/session";
import type { Tab } from "../../ui/state";

/** Opens a page of the panel. The focus goes to the Back button, and on the way back to the row that opened the page. */
export function openPage(page: Tab) {
  const before = view.get().tab;
  flushSync(() => view.set({ tab: page }));
  const target = page === "activity" ? `#tab-panel [data-tab="${before}"]` : "#details-back";
  document.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
}
