import { useEffect, useState, type FormEvent } from "react";
import { costOf, hasToken, type BoxState, type Cloud, type CloudBox } from "../../core/byo-boxes";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { mode } from "../../ui/session";
import { isSimulated, troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { ask, textIn } from "../dialogs/form";
import { Fact, Row, Section } from "../dialogs/setting-rows";
import { openConnection, openCreateBox, readable } from "./box-dialogs";
import "./byo-boxes.css";
import { client } from "./client";
import { change, refresh, useClouds, usePolling, useTrouble } from "./state";

const STATES: Readonly<Record<BoxState, string>> = { starting: "Starting", running: "Running", stopping: "Stopping", stopped: "Stopped", unhealthy: "Needs attention" };

const HEADINGS: Readonly<Record<Cloud["status"]["state"], string>> = {
  no_token: "Not connected",
  ready: "Connected",
  error: "Cannot list your boxes",
  keychain_error: "Cannot read the keychain",
};

const confirmDestroy = ({ id, label }: Cloud, name: string) =>
  ask({
    title: `Destroy ${name}?`,
    text: `This deletes the box and all its files on ${label}, and ends its cost. You cannot undo it.`,
    confirm: "Destroy",
    danger: true,
    onSubmit: () => void change(client.destroy(id, name)).then(() => toast(`Destroyed ${name}`), (error: unknown) => toast(troubleOf(error))),
  });

const confirmRemoveToken = ({ id, label }: Cloud) =>
  ask({
    title: `Remove the ${label} token?`,
    text: "Your boxes keep running and keep costing money. Skydocked cannot show or stop them until you paste a token again.",
    confirm: "Remove token",
    danger: true,
    onSubmit: () => void change(client.deleteToken(id)).catch((error: unknown) => toast(troubleOf(error))),
  });

function BoxRow({ cloud, box }: { cloud: Cloud; box: CloudBox }) {
  const [busy, setBusy] = useState(false);
  const { name, state, region, size } = box;
  const labelOf = (choices: readonly { id: string; label: string }[], id: string | null) => choices.find((choice) => choice.id === id)?.label ?? id;
  const run = async (action: Promise<unknown>) => {
    setBusy(true);
    await action.catch((error: unknown) => toast(troubleOf(error)));
    setBusy(false);
  };
  return (
    <div className="byo-box" data-box={name}>
      <Row label={name} note={[labelOf(cloud.regions, region), labelOf(cloud.sizes, size)].filter(Boolean).join(", ")}>
        <span className="byo-badge" data-state={state}>{STATES[state]}</span>
      </Row>
      <p className="byo-cost">{costOf(cloud, box)}</p>
      <div className="byo-buttons">
        {(state === "running" || (state === "stopped" && cloud.wakesOnConnect)) && (
          <button className="pill is-solid" data-action="connect-box" disabled={busy} onClick={() => void run(client.connect(cloud.id, name).then((connection) => openConnection(name, cloud.connectHelp, connection)))}>
            Connect
          </button>
        )}
        {state === "stopped" ? (
          <button className="pill is-quiet" data-action="start-box" disabled={busy} onClick={() => void run(change(client.start(cloud.id, name)))}>Start</button>
        ) : (
          <button className="pill is-quiet" data-action="stop-box" disabled={busy || state !== "running"} onClick={() => void run(change(client.stop(cloud.id, name)))}>Stop</button>
        )}
        <button className="pill is-quiet" data-action="destroy-box" disabled={busy} onClick={() => confirmDestroy(cloud, name)}>Destroy</button>
      </div>
    </div>
  );
}

function TokenForm({ cloud: { id, label, tokenHelp, tokenUrl } }: { cloud: Cloud }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = textIn(new FormData(event.currentTarget), "token");
    event.currentTarget.reset();
    setBusy(true);
    setTrouble(null);
    await change(client.saveToken(id, value)).catch((error: unknown) => setTrouble(readable(error)));
    setBusy(false);
  };
  return (
    <div className="byo-token">
      <p>{tokenHelp} <a href={tokenUrl} target="_blank" rel="noreferrer noopener">Open {label}</a></p>
      <form className="login-code" onSubmit={(event) => void onSubmit(event)}>
        <input type="password" name="token" aria-label={`${label} API token`} placeholder="Paste the API token" autoComplete="off" spellCheck={false} required />
        <button className="pill is-solid" disabled={busy}>{busy ? "Checking" : "Save token"}</button>
      </form>
      {trouble && <p className="byo-trouble" role="alert">{trouble}</p>}
      <p>Skydocked checks the token, then stores it in the keychain on {mode.kind === "home" ? "the Home server" : "this computer"}.</p>
    </div>
  );
}

function CloudSection({ cloud }: { cloud: Cloud }) {
  const { id, label, priceNote, sizes, status } = cloud;
  return (
    <div data-cloud={id}>
      <Section title={label}>
        <Row label={HEADINGS[status.state]} note={`From ${sizes[0]?.price}. ${priceNote}`}>
          {status.state === "ready" && <button className="pill is-solid" data-action="create-box" onClick={() => openCreateBox(cloud)}>Create box</button>}
          {hasToken(cloud) && <button className="pill is-quiet" data-action="remove-token" onClick={() => confirmRemoveToken(cloud)}>Remove token</button>}
        </Row>
        {"message" in status && <p className="byo-trouble" role="alert">{status.message}</p>}
        {status.state === "no_token" && <TokenForm cloud={cloud} />}
        {status.state === "ready" && status.boxes.map((box) => <BoxRow key={box.name} cloud={cloud} box={box} />)}
      </Section>
    </div>
  );
}

export function ByoCloudPage() {
  usePolling();
  const clouds = useClouds();
  const trouble = useTrouble();
  return (
    <>
      <p className="byo-note">
        {isSimulated ? "Simulated. Nothing is created here, and the tokens you type are dropped." : "Run Skydocked on a server in your own cloud account. The cloud bills you directly."}
      </p>
      {trouble && <p className="byo-trouble" role="alert">{trouble}</p>}
      {clouds?.map((cloud) => <CloudSection key={cloud.id} cloud={cloud} />)}
    </>
  );
}

export function StoredCloudTokens() {
  const access = useHomeCapabilities();
  const allowed = access.kind === "local" || (access.kind === "home" && access.byoBoxes);
  const stored = useClouds()?.filter(hasToken) ?? [];
  useEffect(() => { if (allowed) void refresh(); }, [allowed]);
  if (!allowed || stored.length === 0) return null;
  return (
    <Section title="Used by Skydocked itself">
      {stored.map(({ id, label }) => <Fact key={id} label={`${label} API token`} value="Stored" note="Remove it in Boxes, under BYO Cloud." />)}
    </Section>
  );
}
