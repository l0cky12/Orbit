import { openDialog } from "../../ui/overlay-state";
import { Field, SubmitForm, textIn } from "../dialogs/form";
import { change } from "./state";

const NameField = (props: { placeholder: string; defaultValue?: string }) => (
  <Field label="Name" name="name" pattern="[a-z0-9]([a-z0-9\-]{0,30}[a-z0-9])?" title="Lowercase letters, digits and hyphens" required {...props} />
);

const attach = (form: FormData) =>
  change((boxes) => boxes.attach({ name: textIn(form, "name").trim(), address: textIn(form, "address").trim() }));

const className = "dialog-small dialog-boxes";

export const openAttachLocal = () =>
  openDialog({
    className,
    title: "Use Docker on this computer",
    body: (
      <SubmitForm troubleClass="boxes-trouble" confirm="Attach" busyLabel="Checking" submit={attach}>
        <p>Boxes here stop when this computer is off. Your user must be allowed to use Docker.</p>
        <NameField placeholder="this-computer" defaultValue="this-computer" />
        <Field label="Docker socket" name="address" defaultValue="unix:///var/run/docker.sock" required />
      </SubmitForm>
    ),
  });

export const openAttachRemote = () =>
  openDialog({
    className,
    title: "Attach a server",
    body: (
      <SubmitForm troubleClass="boxes-trouble" confirm="Attach" busyLabel="Checking" submit={attach}>
        <p>
          Run <code>scripts/proxmox-box-host.sh</code> on a Debian 13 VM first. It prints the address to paste here. Skydocked connects with your SSH key.
        </p>
        <NameField placeholder="homelab" />
        <Field label="Address" name="address" placeholder="ssh://orbit@100.101.102.103" required />
      </SubmitForm>
    ),
  });

export const openCreateBox = (host: string) =>
  openDialog({
    className,
    title: `New box on ${host}`,
    body: (
      <SubmitForm
        troubleClass="boxes-trouble"
        confirm="Create"
        busyLabel="Creating"
        submit={(form) => change((boxes) => boxes.create(host, textIn(form, "name").trim()))}
      >
        <p>A box is a small Debian desktop with its own files and its own Bots. Use one for each Bot or project.</p>
        <NameField placeholder="research" />
      </SubmitForm>
    ),
  });
