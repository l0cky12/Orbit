import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../../lib/store";
import { cycle } from "../../ui/cycle";
import { useWorld } from "../../ui/session";
import { closeMenus, menuOpen, overlayRoot, overlays } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { CallIsland } from "./CallIsland";
import { Dialog } from "./Dialog";
import { Menu } from "./Menu";

function useMenusCloseOutside() {
  useEffect(() => {
    const leave = new AbortController();
    const { signal } = leave;
    document.addEventListener("pointerdown", ({ target }) => {
      if (!menuOpen() || !(target instanceof Node)) return;
      if (target instanceof Element && target.closest(".menu")) return;
      const anchor = overlays.get().menus[0]?.anchor;
      if (anchor instanceof Node && anchor.contains(target)) return;
      closeMenus();
    }, { capture: true, signal });
    addEventListener("resize", () => closeMenus(), { signal });
    if (!params.frozen) addEventListener("blur", () => closeMenus(), { signal });
    return () => leave.abort();
  }, []);
}

function SwitchPreview() {
  const target = useStore(cycle, (state) => state.target);
  const name = useWorld((world) => target && world.bots.find((bot) => bot.id === target)?.name);
  return name ? <div className="toast" role="status">{name}</div> : null;
}

export function Overlays() {
  const { menus, dialogs, toast } = useStore(overlays, (state) => state);
  useMenusCloseOutside();
  return (
    <>
      {!dialogs.length && <CallIsland />}
      {createPortal(
        dialogs.map((dialog) => (
          <div style={{ display: "contents" }} key={dialog.id}>
            <Dialog {...dialog}>{dialog === dialogs.at(-1) && <CallIsland inDialog />}</Dialog>
          </div>
        )),
        overlayRoot(),
      )}
      {menus.map((menu, level) => <Menu menu={menu} level={level} key={menu.id} />)}
      <SwitchPreview />
      {toast && createPortal(
        <div className="toast" style={{ animationDelay: `${-toast.age}ms` }}>{toast.text}{toast.undo && <button data-action="undo-change" onClick={() => { toast.undo?.(); overlays.set({ toast: null }); }}>Undo</button>}</div>,
        toast.host,
        String(toast.id),
      )}
    </>
  );
}
