import { flushSync } from "react-dom";
import { selectBot } from "../../ui/actions";
import { core, view } from "../../ui/session";
import { team } from "../multi-agent/state";
import { jumpToMessage, searchTarget } from "./palette-jump";

const JUMP_TIMEOUT_MS = 10_000;
let stopWaiting: (() => void) | undefined;

/** Shows the chat of a Bot at one message. */
export function openMessage(botId: string, itemId: string) {
  stopWaiting?.();
  /* The new chat scrolls to its end as it renders, so it must render before the jump. */
  flushSync(() => selectBot(botId));
  const jump = () => jumpToMessage(searchTarget(core.snapshot().conversations[botId], itemId));
  if (jump()) return;
  /* agentd can find a message before its event reaches this window. */
  let frame: number | undefined;
  function stop() {
    if (stopWaiting !== stop) return;
    stopWaiting = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    unsubscribe();
    unwatchView();
    unwatchTeam();
  }
  function checkNavigation() {
    if (view.get().selected !== botId || team.get().open !== null) stop();
  }
  function retry() {
    if (frame !== undefined || core.snapshot().conversations[botId]?.phase !== "ready") return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (stopWaiting === stop && jump()) stop();
    });
  }
  const unsubscribe = core.subscribe(retry);
  const unwatchView = view.subscribe(checkNavigation);
  const unwatchTeam = team.subscribe(checkNavigation);
  const timer = setTimeout(stop, JUMP_TIMEOUT_MS);
  stopWaiting = stop;
  retry();
}
