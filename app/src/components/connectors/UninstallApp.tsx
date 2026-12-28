import type { ReactNode } from "react";
import { openDialog } from "../../ui/overlay-state";
import { SubmitForm } from "../dialogs/form";

export function UninstallApp({ label, submit, children, disabled }: {
  label: string;
  submit(): Promise<void>;
  children: ReactNode;
  disabled?: boolean;
}) {
  const confirm = () => openDialog({
    className: "dialog-small",
    title: `Uninstall ${label}?`,
    body: (
      <SubmitForm confirm="Uninstall" busyLabel="Uninstalling…" danger troubleClass="connector-trouble" submit={submit}>
        <p>{children}</p>
      </SubmitForm>
    ),
  });
  return <button className="pill is-quiet" disabled={disabled} onClick={confirm}>Uninstall</button>;
}
