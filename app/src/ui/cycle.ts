import { createStore } from "../lib/store";
import { selectBot } from "./actions";
import { topDialog } from "./overlay-state";
import { core, currentBot } from "./session";

export const cycle = createStore<{ target: string | null }>({ target: null });

/** Preview only. Opening every intermediate chat would mark unseen messages read. */
export function cycleBots(ids: string[], by: -1 | 1) {
  const { target } = cycle.get();
  const current = currentBot()?.id;
  const next = ids.at((ids.indexOf(target ?? current ?? "") + by) % ids.length);
  if (!next) return;
  cycle.set({ target: next });
  if (target) return;

  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  const cancel = () => {
    controller.abort();
    cycle.set({ target: null });
  };
  window.addEventListener("blur", cancel, { signal: controller.signal });
  window.addEventListener("pointerdown", cancel, options);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Tab" || event.key === "Shift" || event.key === "Control") return;
    if (event.key === "Escape") event.preventDefault();
    cancel();
  }, options);
  window.addEventListener("keyup", (event) => {
    if (event.key !== "Control") return;
    const id = cycle.get().target;
    cancel();
    if (!id || id === current || currentBot()?.id !== current || topDialog()) return;
    if (core.snapshot().bots.some((bot) => bot.id === id)) selectBot(id);
  }, options);
}
