import { useLayoutEffect, useRef, useState } from "react";
import { closeDialog, keepNotices, removeDialog, type OpenDialog } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { Icon } from "../Icon";
import { LiveRegion } from "./LiveRegion";

const CLOSING_MS = 160;

export function Dialog({ id, className, title, label, body, onClose }: OpenDialog) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressed = useRef<EventTarget | null>(null);
  const [closing, setClosing] = useState(false);
  const elementId = `dialog-${id}`;

  useLayoutEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      id={elementId}
      className={`dialog ${className ?? ""}${closing ? " is-closing" : ""}`}
      aria-label={label ?? title}
      onPointerDown={({ target }) => {
        pressed.current = target;
      }}
      onClick={({ target, currentTarget }) => {
        /* The backdrop belongs to the dialog element. A drag that began inside, such as selecting text, must not close it. */
        if (target === currentTarget && pressed.current === currentTarget) currentTarget.close();
      }}
      onClose={({ currentTarget }) => {
        onClose?.();
        keepNotices(currentTarget);
        if (params.frozen) return removeDialog(id);
        setClosing(true);
        setTimeout(removeDialog, CLOSING_MS, id);
      }}
    >
      {!closing && <LiveRegion host={elementId} />}
      {title && (
        <header className="dialog-head">
          <h2>{title}</h2>
        </header>
      )}
      {body}
      <button className="dialog-close" data-action="close-dialog" aria-label="Close" onClick={closeDialog}>
        <Icon name="close" size={18} />
      </button>
    </dialog>
  );
}
