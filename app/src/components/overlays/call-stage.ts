import { useLayoutEffect, type RefObject } from "react";
import { useStore } from "../../lib/store";
import { selectBot } from "../../ui/actions";
import { closeOverlays, overlays } from "../../ui/overlay-state";
import { useLayout, useView, view } from "../../ui/session";
import { team, useTeam } from "../multi-agent/state";
import { closePage, useViewer } from "../pages/state";

/** Whether this window shows the chat of the Bot, with nothing over it. */
function useInView(botId: string | undefined) {
  const selected = useView((v) => v.selected);
  const inRoom = useTeam((team) => team.open !== null);
  const { id: page } = useViewer();
  const { narrow, detailsOpen, sidebarOpen } = useLayout();
  return selected === botId && !inRoom && page === null && !(narrow && detailsOpen) && !sidebarOpen;
}

/** The call of a Bot fills its chat while the call is open. Anywhere else, and under a dialog, it is the pill. */
export function useCallPlace() {
  const botId = useView((v) => v.voiceChat?.botId);
  const isOpen = useView((v) => v.callOpen && v.find === null);
  const covered = useStore(overlays, ({ dialogs }) => dialogs.length > 0);
  const inView = useInView(botId);
  return { inView, isStage: botId !== undefined && isOpen && inView && !covered };
}

export function openCall(botId: string) {
  closeOverlays();
  closePage();
  if (view.get().selected !== botId || team.get().open !== null) selectBot(botId);
  view.set({ callOpen: true, drawer: null, find: null });
}

export const foldCall = () => view.set({ callOpen: false });

/** The layer of the call lies over the chat, down to what stands above the message field, or over the page that covers it. */
export function useChatFrame(layer: RefObject<HTMLElement | null>, inDialog: boolean) {
  const room = useTeam((team) => team.open);
  const selected = useView((v) => v.selected);
  const { id: page } = useViewer();
  useLayoutEffect(() => {
    const at = layer.current;
    const chat = document.getElementById("page-panel") ?? document.getElementById("chat");
    if (!at || !chat || inDialog) return;
    const place = () => {
      const box = chat.getBoundingClientRect();
      const floor = document.getElementById("dock")?.getBoundingClientRect().top ?? box.bottom;
      Object.assign(at.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${Math.max(0, floor - box.top)}px` });
    };
    const watch = new ResizeObserver(place);
    watch.observe(chat);
    const dock = document.getElementById("dock");
    if (dock) watch.observe(dock);
    addEventListener("resize", place);
    place();
    return () => {
      watch.disconnect();
      removeEventListener("resize", place);
    };
  }, [layer, room, selected, page, inDialog]);
}
