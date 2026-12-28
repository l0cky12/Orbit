import type { Store } from "../../../lib/store";
import type { DesktopStatus } from "../../../native/bridge";
import { overlays, topDialog } from "../../../ui/overlay-state";
import { core, currentBot, routineSuggestions, view } from "../../../ui/session";
import { team } from "../../multi-agent/state";
import { onPageViewerChanged, pageIsOpen } from "../../pages/state";

export function runRoutineSuggestions(desktop: Pick<Store<{ status: DesktopStatus | null }>, "get" | "subscribe">) {
  const suggestions = routineSuggestions;
  if (!suggestions) return;
  const connected = () => desktop.get().status?.agentd.state === "connected" && navigator.onLine !== false;
  const sync = () => {
    const bot = currentBot();
    const { voiceChat, voiceMuted, recording, drawer } = view.get();
    // A closed dialog stays in the store until its exit animation finishes.
    const covered = overlays.get().dialogs.length > 0 && !!topDialog();
    // Speaking covers the chat for a moment. It must not discard an offer that Skydocked makes only once.
    const speaking = voiceChat || voiceMuted || recording;
    const visible = !speaking && !drawer && !pageIsOpen() && team.get().open === null && !covered;
    const eligible = bot && !bot.hidden && !bot.shared;
    suggestions.setBot(connected() && eligible ? bot.id : null, visible);
  };
  const refresh = () => {
    if (connected()) void suggestions.refresh();
    sync();
  };
  let online = false;
  function refreshOnConnect() {
    const before = online;
    online = connected();
    if (online && !before) refresh();
    else sync();
  }
  desktop.subscribe(refreshOnConnect);
  core.subscribe(sync);
  view.subscribe(sync);
  team.subscribe(sync);
  overlays.subscribe(() => queueMicrotask(sync));
  onPageViewerChanged(sync);
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refreshOnConnect);
  window.addEventListener("offline", refreshOnConnect);
  window.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  refreshOnConnect();
}
