import { useState } from "react";
import { isSimulated } from "../../native/bridge";
import type { Box, BoxHost } from "../../core/boxes/types";
import { closeDialog } from "../../ui/overlay-state";
import { ask } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import "./boxes.css";
import type { BoxesClient } from "./client";
import { openConnect } from "./ConnectDialog";
import { openAttachLocal, openAttachRemote, openCreateBox } from "./HostForms";
import { changeOrTell, useHosts, usePolling, useTrouble } from "./state";
import { badgeOf, canCreate, noteOf } from "./words";

const confirmDelete = (host: string, box: string, destroy: () => void) =>
  ask({
    title: `Delete ${box}?`,
    text: `This deletes the box on ${host} with its files, its conversations and its sign-ins. You cannot undo it.`,
    confirm: "Delete",
    danger: true,
    onSubmit: () => {
      closeDialog();
      destroy();
    },
  });

const confirmDetach = (host: string) =>
  ask({
    title: `Detach ${host}?`,
    text: "Its boxes keep running. Attach the host again to see them here.",
    confirm: "Detach",
    onSubmit: () => {
      closeDialog();
      void changeOrTell((boxes) => boxes.detach(host));
    },
  });

function BoxRow({ host, box: { name, state } }: { host: string; box: Box }) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = (label: string, action: (boxes: BoxesClient) => Promise<void>) => {
    setBusy(label);
    void changeOrTell(action).finally(() => setBusy(null));
  };
  const destroy = () => run("Deleting", (boxes) => boxes.destroy(host, name));
  return (
    <Row label={name}>
      <span className="box-badge" data-box={name} data-state={state} role="status">
        {busy ?? badgeOf(state)}
      </span>
      {state === "stopped" ? (
        <button className="pill is-quiet" data-start={name} aria-label={`Start ${name}`} disabled={busy !== null} onClick={() => run("Starting", (boxes) => boxes.start(host, name))}>
          Start
        </button>
      ) : (
        <>
          <button className="pill is-solid" data-connect={name} aria-label={`Connect to ${name}`} disabled={busy !== null || state === "starting"} onClick={() => openConnect(host, name)}>
            Connect
          </button>
          <button className="pill is-quiet" data-stop={name} aria-label={`Stop ${name}`} disabled={busy !== null} onClick={() => run("Stopping", (boxes) => boxes.stop(host, name))}>
            Stop
          </button>
        </>
      )}
      <button className="pill is-danger" data-delete={name} aria-label={`Delete ${name}`} disabled={busy !== null} onClick={() => confirmDelete(host, name, destroy)}>
        Delete
      </button>
    </Row>
  );
}

const HostSection = ({ host }: { host: BoxHost }) => (
  <Section title={host.name}>
    <Row label={host.address} note={<span className={host.status.state === "error" ? "boxes-trouble" : undefined}>{noteOf(host)}</span>}>
      <button className="pill is-quiet" data-detach={host.name} aria-label={`Detach ${host.name}`} onClick={() => confirmDetach(host.name)}>
        Detach
      </button>
      {canCreate(host) && (
        <button className="pill is-solid" data-create={host.name} aria-label={`Create a box on ${host.name}`} onClick={() => openCreateBox(host.name)}>
          New box
        </button>
      )}
    </Row>
    {host.boxes.map((box) => (
      <BoxRow key={box.name} host={host.name} box={box} />
    ))}
  </Section>
);

export function BoxesPage() {
  usePolling();
  const hosts = useHosts();
  const trouble = useTrouble();
  return (
    <div className="boxes-page">
      <p className="boxes-note">
        {isSimulated ? "Simulated. Nothing runs here." : "A box is a desktop for your Bots on a computer that stays on. Its Bots keep working while this computer is off."}
      </p>
      {trouble && <p className="boxes-trouble" role="alert">{trouble}</p>}
      {hosts?.map((host) => (
        <HostSection key={host.name} host={host} />
      ))}
      <Section title="Add a host">
        <Row label="Proxmox VM or another server" note="A Debian 13 machine that you reach over your network or Tailscale">
          <button className="pill is-quiet" data-attach="remote" aria-label="Attach a server" onClick={openAttachRemote}>
            Attach
          </button>
        </Row>
        <Row label="This computer" note="Docker on this computer">
          <button className="pill is-quiet" data-attach="local" aria-label="Attach this computer" onClick={openAttachLocal}>
            Attach
          </button>
        </Row>
      </Section>
    </div>
  );
}
