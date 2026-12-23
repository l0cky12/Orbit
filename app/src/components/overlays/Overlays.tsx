import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../../lib/store";
import { closeMenus, menuOpen, overlayRoot, overlays } from "../../ui/overlay-state";
import { params } from "../../ui/params";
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

/** Everything that floats above the app. The calls that open it are in `ui/overlay-state`. */
export function Overlays() {
  const { menus, dialogs, toast, announcement } = useStore(overlays, (state) => state);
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
      {toast && createPortal(<div className="toast">{toast.text}</div>, toast.host, String(toast.id))}
      <div id="live" className="visually-hidden" role="status" aria-live="polite">
        <span key={announcement.id}>{announcement.text}</span>
      </div>
    </>
  );
}
