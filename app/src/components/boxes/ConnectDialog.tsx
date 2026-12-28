import { useEffect, useState } from "react";
import type { BoxConnection } from "../../core/boxes/types";
import { troubleOf } from "../../native/bridge";
import { openDialog } from "../../ui/overlay-state";
import { Field } from "../dialogs/form";
import { client } from "./client";

type Phone = NonNullable<BoxConnection["phone"]>;

function PhoneAccess({ address, token }: Phone) {
  const [visible, setVisible] = useState(false);
  return (
    <>
      <p>To use this box from your iPhone, type these in the Skydocked app. They work while this computer is off.</p>
      <Field label="Address" value={address} readOnly />
      <Field label="Token" type={visible ? "text" : "password"} value={token} readOnly />
      <button type="button" className="pill is-quiet" data-action="show-token" onClick={() => setVisible(!visible)}>
        {visible ? "Hide the token" : "Show the token"}
      </button>
    </>
  );
}

function Connect({ host, box }: { host: string; box: string }) {
  const [connection, setConnection] = useState<BoxConnection | null>(null);
  const [trouble, setTrouble] = useState("");
  useEffect(() => {
    let watching = true;
    client.connect(host, box).then(
      (answer) => watching && setConnection(answer),
      (error: unknown) => watching && setTrouble(troubleOf(error)),
    );
    return () => {
      watching = false;
    };
  }, [host, box]);
  if (trouble) return <p className="boxes-trouble" role="alert">{trouble}</p>;
  if (!connection) return <p role="status">Reaching the box</p>;
  return (
    <div className="box-connect">
      <p>The desktop opens in your browser. The link works for 10 minutes, and an open desktop stays open.</p>
      <a className="pill is-solid" href={connection.desktopUrl} target="_blank" rel="noreferrer" data-action="open-desktop">
        Open the desktop
      </a>
      {connection.phone ? <PhoneAccess {...connection.phone} /> : <p>Phones cannot reach this box, because its host has no Tailscale address.</p>}
    </div>
  );
}

export const openConnect = (host: string, box: string) =>
  openDialog({ className: "dialog-small dialog-boxes", title: `Connect to ${box}`, body: <Connect host={host} box={box} /> });
