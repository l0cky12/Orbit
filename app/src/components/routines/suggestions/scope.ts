import type { Store } from "../../../lib/store";
import type { DesktopStatus } from "../../../native/bridge";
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
    const visible = !document.hidden && document.hasFocus() && !drawer && !pageIsOpen() && team.get().open === null;
    const eligible = bot && !bot.hidden && !bot.shared && !voiceChat && !voiceMuted && !recording;
    suggestions.setBot(connected() && visible && eligible ? bot.id : null);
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
  onPageViewerChanged(sync);
  window.addEventListener("focus", refresh);
  window.addEventListener("blur", () => suggestions.setBot(null));
  window.addEventListener("online", refreshOnConnect);
  window.addEventListener("offline", refreshOnConnect);
  window.addEventListener("visibilitychange", () => {
    if (document.hidden) sync();
    else refresh();
  });
  refreshOnConnect();
}
