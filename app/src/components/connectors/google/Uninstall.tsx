import type { GoogleService } from "../../../core/google/types";
import { openDialog } from "../../../ui/overlay-state";
import { SubmitForm } from "../../dialogs/form";
import { uninstallGoogle } from "./state";

export function GoogleUninstall({ service: { id, label } }: { service: GoogleService }) {
  const confirm = () => openDialog({
    className: "dialog-small",
    title: `Uninstall ${label}?`,
    body: (
      <SubmitForm confirm="Uninstall" busyLabel="Uninstalling..." danger troubleClass="connector-trouble"
        submit={() => uninstallGoogle(id)}>
        <p>Skydocked removes every {label} account on this computer. All Bots and AI providers here lose access to its tools. Other Google apps and other computers keep their connections.</p>
        <p>Saved chats and data already sent to AI providers stay where they are. To stop a provider from receiving saved Google data, go to Settings &gt; Permissions.</p>
      </SubmitForm>
    ),
  });
  return <button className="pill is-quiet" onClick={confirm}>Uninstall</button>;
}
