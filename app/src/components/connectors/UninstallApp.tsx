import type { ReactNode } from "react";
import { openDialog } from "../../ui/overlay-state";
import { SubmitForm } from "../dialogs/form";

export function UninstallApp({ label, submit, children, disabled, note }: {
  label: string;
  submit(): Promise<void>;
  children: ReactNode;
  disabled?: boolean;
  note?: string;
}) {
  const confirm = () => openDialog({
    className: "dialog-small",
    title: `Uninstall ${label}?`,
    body: (
      <SubmitForm confirm="Uninstall" busyLabel="Uninstalling…" danger troubleClass="connector-trouble" submit={submit}>
        <p>{children}</p>
        <p>Skydocked clears Always allow choices. Saved blocks still apply if you reconnect.</p>
        {note && <p>{note}</p>}
      </SubmitForm>
    ),
  });
  return <button className="pill is-quiet" disabled={disabled} onClick={confirm}>Uninstall</button>;
}
