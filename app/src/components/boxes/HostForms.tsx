import { useState, type ReactNode } from "react";
import { troubleOf } from "../../native/bridge";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../dialogs/form";
import type { BoxesClient } from "./client";
import { change } from "./state";

interface BoxFormProps {
  confirm: string;
  busyLabel: string;
  submit: (boxes: BoxesClient, form: FormData) => Promise<void>;
  children: ReactNode;
}
/** Stays open with the reason when agentd refuses, so nothing has to be typed again. */
function BoxForm({ confirm, busyLabel, submit, children }: BoxFormProps) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const send = async (form: FormData) => {
    setBusy(true);
    setTrouble("");
    try {
      await change((boxes) => submit(boxes, form));
      closeDialog();
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send(new FormData(event.currentTarget));
      }}
    >
      {children}
      {trouble && <p className="boxes-trouble" role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? busyLabel : confirm} disabled={busy} />
    </form>
  );
}

const NameField = (props: { placeholder: string; defaultValue?: string }) => (
  <Field label="Name" name="name" pattern="[a-z0-9]([a-z0-9\-]{0,30}[a-z0-9])?" title="Lowercase letters, digits and hyphens" required {...props} />
);

const attach = (boxes: BoxesClient, form: FormData) => boxes.attach({ name: textIn(form, "name").trim(), address: textIn(form, "address").trim() });

const className = "dialog-small dialog-boxes";

export const openAttachLocal = () =>
  openDialog({
    className,
    title: "Use Docker on this computer",
    body: (
      <BoxForm confirm="Attach" busyLabel="Checking" submit={attach}>
        <p>Boxes here stop when this computer is off. Your user must be allowed to use Docker.</p>
        <NameField placeholder="this-computer" defaultValue="this-computer" />
        <Field label="Docker socket" name="address" defaultValue="unix:///var/run/docker.sock" required />
      </BoxForm>
    ),
  });

export const openAttachRemote = () =>
  openDialog({
    className,
    title: "Attach a server",
    body: (
      <BoxForm confirm="Attach" busyLabel="Checking" submit={attach}>
        <p>
          Run <code>scripts/proxmox-box-host.sh</code> on a Debian 13 VM first. It prints the address to paste here. Orbit connects with your SSH key.
        </p>
        <NameField placeholder="homelab" />
        <Field label="Address" name="address" placeholder="ssh://orbit@100.101.102.103" required />
      </BoxForm>
    ),
  });

export const openCreateBox = (host: string) =>
  openDialog({
    className,
    title: `New box on ${host}`,
    body: (
      <BoxForm confirm="Create" busyLabel="Creating" submit={(boxes, form) => boxes.create(host, textIn(form, "name").trim())}>
        <p>A box is a small Debian desktop with its own files and its own Bots. Use one for each Bot or project.</p>
        <NameField placeholder="research" />
      </BoxForm>
    ),
  });
