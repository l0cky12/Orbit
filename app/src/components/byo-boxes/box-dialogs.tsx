import { useRef, useState, type FormEvent } from "react";
import type { Cloud, CloudBoxConnection } from "../../core/byo-boxes";
import { troubleOf } from "../../native/bridge";
import { copyText } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../dialogs/form";
import { Row, Section } from "../dialogs/setting-rows";
import { client } from "./client";
import { change } from "./state";

/** agentd names the field of a wrong value on a line of its own. */
export const readable = (error: unknown) => troubleOf(error).replace(/✖ (.+)\n\s*→ at (\w+)/g, "The $2 $1.");

function CreateBox({ cloud }: { cloud: Cloud }) {
  const { id, label, needsTailscaleKey, priceNote, regions, sizes, stoppedCost } = cloud;
  const formRef = useRef<HTMLFormElement>(null);
  const [size, setSize] = useState(() => sizes.find(({ recommended }) => recommended) ?? sizes[0]);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const read = (name: string) => textIn(form, name);
    setBusy(true);
    setTrouble(null);
    try {
      await change(client.create(id, { name: read("name"), region: read("region"), size: read("size"), ...(needsTailscaleKey && { tailscaleKey: read("tailscaleKey") }) }));
      formRef.current?.closest("dialog")?.close();
    } catch (error) {
      setTrouble(readable(error));
      setBusy(false);
    }
  };
  return (
    <form ref={formRef} onSubmit={(event) => void onSubmit(event)}>
      <Field label="Name" name="name" defaultValue="skydocked" pattern="[a-z0-9]([a-z0-9\-]{0,30}[a-z0-9])?" title="1 to 32 lowercase letters, digits or hyphens" required />
      <label className="field">
        <span>Region</span>
        <select name="region">{regions.map((region) => <option key={region.id} value={region.id}>{region.label}</option>)}</select>
      </label>
      <label className="field">
        <span>Size</span>
        <select name="size" value={size?.id} onChange={(event) => setSize(sizes.find((each) => each.id === event.currentTarget.value))}>
          {sizes.map((each) => <option key={each.id} value={each.id}>{each.label}</option>)}
        </select>
      </label>
      {needsTailscaleKey && (
        <>
          <Field label="Tailscale auth key" name="tailscaleKey" type="password" placeholder="tskey-auth-" required />
          <p>
            You reach the server only through your tailnet. Create a one-time key on{" "}
            <a href="https://login.tailscale.com/admin/settings/keys" target="_blank" rel="noreferrer noopener">Tailscale</a>. Skydocked uses it once and does not keep it.
          </p>
        </>
      )}
      <div className="byo-price">
        <b>{size?.price}</b>
        <p>{stoppedCost}</p>
        <p>{priceNote}</p>
      </div>
      {trouble && <p className="byo-trouble" role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? `Creating on ${label}` : "Create box"} disabled={busy} />
    </form>
  );
}

export const openCreateBox = (cloud: Cloud) => openDialog({ className: "dialog-small dialog-byo", title: `New box on ${cloud.label}`, body: <CreateBox cloud={cloud} /> });

const Connection = ({ help, connection: { desktopUrl, phone } }: { help: string; connection: CloudBoxConnection }) => (
  <div className="byo-connection">
    <Section title="Desktop">
      <Row label="Screen of the box" note={`The link works for 10 minutes. ${help}`}>
        <a className="pill is-solid" href={desktopUrl} target="_blank" rel="noreferrer noopener" data-action="open-desktop">Open</a>
      </Row>
    </Section>
    <Section title="iPhone app">
      <Row label="Address" source={phone.address}>
        <button className="pill is-quiet" onClick={() => void copyText(phone.address, "Copied the address")}>Copy</button>
      </Row>
      <Row label="Token" note="Whoever has it controls the box.">
        <button className="pill is-quiet" onClick={() => void copyText(phone.token, "Copied the token")}>Copy</button>
      </Row>
    </Section>
  </div>
);

export const openConnection = (name: string, help: string, connection: CloudBoxConnection) =>
  openDialog({ className: "dialog-small dialog-byo", title: `Connect to ${name}`, body: <Connection help={help} connection={connection} /> });
