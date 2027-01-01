import { useLayoutEffect, useRef, useState, type PropsWithChildren } from "react";
import { closeDialog, keepNotices, removeDialog, type OpenDialog } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { Icon } from "../Icon";

const CLOSING_MS = 160;

export function Dialog({ id, className, title, icon, label, body, onClose, staysOpen, children }: PropsWithChildren<OpenDialog>) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressed = useRef<EventTarget | null>(null);
  const [closing, setClosing] = useState(false);

  useLayoutEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`dialog ${className ?? ""}${closing ? " is-closing" : ""}`}
      aria-label={label ?? title}
      inert={closing}
      aria-hidden={closing || undefined}
      data-stays-open={staysOpen || undefined}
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
      {title && (
        <header className="dialog-head">
          {icon && <Icon name={icon} size={20} />}
          <h2>{title}</h2>
        </header>
      )}
      {body}
      <button className="dialog-close" data-action="close-dialog" aria-label="Close" onClick={closeDialog}>
        <Icon name="close" size={18} />
      </button>
      {children}
    </dialog>
  );
}
