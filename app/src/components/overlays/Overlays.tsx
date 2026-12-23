import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../../lib/store";
import { closeMenus, menuOpen, overlayRoot, overlays } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { Dialog } from "./Dialog";
import { LiveRegion } from "./LiveRegion";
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

const putOnTop = (notice: HTMLElement | null) => {
  notice?.togglePopover(true);
};

export function Overlays() {
  const { menus, dialogs, toast } = useStore(overlays, (state) => state);
  useMenusCloseOutside();
  return (
    <>
      {createPortal(
        dialogs.map((dialog) => (
          <div style={{ display: "contents" }} key={dialog.id}>
            <Dialog {...dialog} />
          </div>
        )),
        overlayRoot(),
      )}
      {menus.map((menu, level) => <Menu menu={menu} level={level} key={menu.id} />)}
      {toast && <div className="toast" popover="manual" ref={putOnTop} key={toast.id}>{toast.text}</div>}
      <LiveRegion />
    </>
  );
}
