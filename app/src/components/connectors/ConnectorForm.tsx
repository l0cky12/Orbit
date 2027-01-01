import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CliLogin, NewConnector, Preset, PresetField, ServerInput } from "../../core/connectors/types";
import { troubleOf } from "../../native/bridge";
import { closeDialog, openDialog, toast, topDialog } from "../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../dialogs/form";
import { client } from "./client";
import { openConnector, openGitHubPage } from "./ConnectorDialog";
import { Secret } from "./Secret";
import { change, changeOrTell, connectorNow, useConnector, useOverview } from "./state";
import { LEGACY_WORKSPACE, oauthOf, readAuth, readLines, readPairs, TAILNET } from "./words";

async function addAndOpen(connector: NewConnector, closeForm?: () => void | false, inline = false) {
  const dialog = topDialog();
  const { name, server } = await change((client) => client.add(connector));
  // The user may have left the inline form or opened a different dialog while the request was pending.
  if (dialog !== topDialog() || closeForm?.() === false) return toast(`Added ${name} to Apps`);
  if (!inline) openConnector(name);
  if (oauthOf(server)) changeOrTell((client) => client.startLogin(name));
  else if (server.type === "http" && server.auth.type === "none")
    changeOrTell(async (client) => {
      /* agentd learns from the first answer of the server whether it needs a sign-in. */
      const checked = await client.check(name);
      return oauthOf(checked.server) ? client.startLogin(name) : checked;
    });
}

function useConnect(closeForm: () => void | false) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const connect = async (read: () => NewConnector) => {
    setBusy(true);
    setTrouble("");
    try {
      await addAndOpen(read(), closeForm);
    } catch (error) {
      setTrouble(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, trouble, connect };
}

function ConnectForm({ read, confirm = "Connect", children }: { read: (form: FormData) => NewConnector; confirm?: string; children: ReactNode }) {
  const { busy, trouble, connect } = useConnect(closeDialog);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void connect(() => read(form));
      }}
    >
      {children}
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? "Connecting" : confirm} disabled={busy} />
    </form>
  );
}

interface SelectProps {
  label: string;
  name: string;
  options: readonly { readonly value: string; readonly label: string }[];
  value?: string;
  onPick?: (value: string) => void;
}
export const Select = ({ label, name, options, value, onPick }: SelectProps) => (
  <label className="field">
    <span>{label}</span>
    <select name={name} aria-label={label} value={value} onChange={onPick && ((event) => onPick(event.currentTarget.value))}>
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  </label>
);

const Lines = ({ label, name, placeholder }: { label: string; name: string; placeholder: string }) => (
  <label className="field">
    <span>{label}</span>
    <textarea name={name} rows={2} placeholder={placeholder} spellCheck={false} autoComplete="off" />
  </label>
);

const PresetInput = ({ name, label, secret, options }: PresetField) => {
  if (options) return <Select label={label} name={name} options={options} />;
  return secret ? <Secret label={label} name={name} /> : <Field label={label} name={name} required />;
};

const CliState = ({ login, program, command }: { login: CliLogin | null; program: string; command: string }) => {
  switch (login?.state) {
    case undefined:
      return <p>Looking for a sign-in of {program} on this computer.</p>;
    case "ready":
      return <p>{program} is signed in on this computer as {login.account}.</p>;
    case "missing":
      return <p>To connect without a token, install {program} and run <code>{command}</code> in a terminal.</p>;
    case "signed_out":
      return <p>{program} is installed but not signed in. Run <code>{command}</code> in a terminal.</p>;
    case "failed":
      return <p className="connector-trouble" role="alert">{login.error}</p>;
  }
};

function CliSignIn({ preset, cli: { program, command } }: { preset: string; cli: NonNullable<Preset["cli"]> }) {
  const [login, setLogin] = useState<CliLogin | null>(null);
  const [round, setRound] = useState(0);
  const { busy, trouble, connect } = useConnect(closeDialog);
  useEffect(() => {
    let watching = true;
    const show = (found: CliLogin) => watching && setLogin(found);
    client.cliLogin(program).then(show, (error: unknown) => show({ state: "failed", error: troubleOf(error) }));
    return () => {
      watching = false;
    };
  }, [program, round]);
  const checkAgain = () => {
    setLogin(null);
    setRound(round + 1);
  };
  return (
    <div className="connector-cli" data-cli={login?.state ?? "looking"}>
      <CliState login={login} program={program} command={command} />
      {login?.state === "ready" ? (
        <button type="button" className="pill is-solid" data-action="use-cli" disabled={busy} onClick={() => void connect(() => ({ preset, cli: true }))}>
          Use this sign-in
        </button>
      ) : (
        <button type="button" className="pill is-quiet" data-action="check-cli" disabled={login === null} onClick={checkAgain}>
          Check again
        </button>
      )}
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
    </div>
  );
}

function PresetForm({ preset }: { preset: Preset }) {
  const { redirectUrl, viaHome } = useOverview() ?? {};
  const cli = viaHome ? null : preset.cli;
  return (
    <ConnectForm
      read={(form) => ({ preset: preset.id, values: Object.fromEntries(preset.fields.map(({ name }) => [name, textIn(form, name).trim()])) })}
    >
      {cli && <CliSignIn preset={preset.id} cli={cli} />}
      <p>
        {cli && "Or use a token. "}
        {preset.setup}{" "}
        <a href={preset.setupUrl} target="_blank" rel="noreferrer">
          Open the setup page
        </a>
      </p>
      {preset.fields.some(({ name }) => name === "clientId") && <Field label="Redirect address" value={redirectUrl} readOnly />}
      {preset.fields.map((field) => (
        <PresetInput key={field.name} {...field} />
      ))}
    </ConnectForm>
  );
}

const LOCAL = "stdio";
const KINDS = [
  { value: "http", label: "Remote HTTPS" },
  { value: LOCAL, label: "Local command" },
];

function readServer(form: FormData): ServerInput {
  const text = (name: string) => textIn(form, name).trim();
  if (text("kind") === LOCAL) {
    const secretNames = form.getAll("secretName").map(String);
    const secretValues = form.getAll("secretValue").map(String);
    const secrets = secretNames.map((name, index) => [name.trim(), secretValues[index] ?? ""] as const).filter(([name]) => name);
    return { type: "stdio", command: text("command"), args: readLines(text("args")), env: readPairs(text("env")), secretEnv: Object.fromEntries(secrets) };
  }
  const auth = readAuth({
    headerKey: text("headerKey"), headerValue: text("headerValue"),
    clientId: text("clientId"), clientSecret: text("clientSecret"), scope: text("scope"),
  });
  return { type: "http", url: text("url"), auth };
}

/** A name and a value that is hidden while you type. Once one of them is filled in, the other is needed too. */
function Pair({ label, names: [keyName, valueName] }: { label: string; names: readonly [string, string] }) {
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  return (
    <div className="connector-pair">
      <input name={keyName} aria-label={`${label} key`} placeholder="Key" autoComplete="off" spellCheck={false} required={value !== ""}
        value={key} onChange={(event) => setKey(event.currentTarget.value)} />
      <input name={valueName} aria-label={`${label} value`} placeholder="Value" type="password" autoComplete="new-password" minLength={8} required={key.trim() !== ""}
        value={value} onChange={(event) => setValue(event.currentTarget.value)} />
    </div>
  );
}

const Pairs = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="field" role="group" aria-label={label}>
    <span>{label}</span>
    {children}
  </div>
);

function ProgramFields() {
  const [secrets, setSecrets] = useState(1);
  return (
    <>
      <Field label="Command" name="command" placeholder="npx" required />
      <Lines label="Arguments, one on each line" name="args" placeholder={"-y\n@example/mcp-server"} />
      <Lines label="Environment, NAME=value on each line" name="env" placeholder="LOG_LEVEL=info" />
      <Pairs label="Secret environment">
        {Array.from({ length: secrets }, (_, index) => <Pair key={index} label="Secret" names={["secretName", "secretValue"]} />)}
        <button type="button" className="pill is-quiet connector-more" onClick={() => setSecrets(secrets + 1)}>
          Add a secret
        </button>
      </Pairs>
    </>
  );
}

function AddressFields() {
  const [ownClient, setOwnClient] = useState(false);
  const redirectUrl = useOverview()?.redirectUrl;
  return (
    <>
      <Field label="Server URL" name="url" type="url" placeholder="https://example.com/mcp" required />
      <Pairs label="HTTP headers">
        <Pair label="Header" names={["headerKey", "headerValue"]} />
      </Pairs>
      <Field label="Client ID" name="clientId" onFocus={() => setOwnClient(true)} />
      {ownClient && (
        <>
          <p>Only for a server that gave you a client ID. Add this redirect address to that client.</p>
          <Field label="Redirect address" value={redirectUrl} readOnly />
          <Secret label="Client secret" name="clientSecret" required={false} />
          <Field label="Scope" name="scope" />
        </>
      )}
    </>
  );
}

export const CUSTOM_TITLE = "Add a custom connector";

export function CustomForm({ back }: { back: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [kind, setKind] = useState("http");
  const [name, setName] = useState("");
  const [edits, setEdits] = useState(0);
  const [isFilled, setFilled] = useState(false);
  const { busy, trouble, connect } = useConnect(() => form.current ? back() : false);
  const taken = useConnector(name.trim()) !== undefined;
  /* What is required can change with an edit, so this looks at the fields after they are drawn again. */
  useEffect(() => {
    const required = form.current?.querySelectorAll<HTMLInputElement>("input:required") ?? [];
    setFilled([...required].every(({ value }) => value.trim()));
  }, [kind, edits]);
  return (
    <form
      ref={form}
      className="custom-connector"
      onInput={() => setEdits((count) => count + 1)}
      onSubmit={(event) => {
        event.preventDefault();
        const answers = new FormData(event.currentTarget);
        void connect(() => ({ name: name.trim(), server: readServer(answers) }));
      }}
    >
      <Field
        label="Name" name="name" placeholder="Add a name" value={name} pattern="[A-Za-z0-9\-]{1,40}" title="Letters, digits and hyphens" required
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {taken && <p>You already have an app with this name. Adding this one replaces it, its keys and its Always allow choices.</p>}
      <Select label="Type" name="kind" options={KINDS} value={kind} onPick={setKind} />
      {kind === LOCAL ? <ProgramFields /> : <AddressFields />}
      <footer>
        {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
        <button type="button" className="pill is-quiet" onClick={back}>Cancel</button>
        <button type="submit" className="pill is-solid" disabled={busy || !isFilled}>{busy ? "Connecting" : taken ? "Replace" : "Add plugin"}</button>
      </footer>
    </form>
  );
}

const CLASS_NAME = "dialog-small dialog-connector";

export function openPreset(preset: Preset, inline = false) {
  if (preset.id === LEGACY_WORKSPACE) return;
  if (preset.id === "github") {
    const current = connectorNow(preset.id);
    if (current) return openConnector(current.name);
    if (!preset.cli) {
      if (!preset.githubApp) openGitHubPage();
      return void addAndOpen({ preset: preset.id, values: {} }, undefined, inline).catch((error: unknown) => toast(troubleOf(error)));
    }
  }
  if (preset.id !== TAILNET) {
    if (preset.fields.length || preset.cli) return openDialog({ className: CLASS_NAME, title: `Connect ${preset.label}`, body: <PresetForm preset={preset} /> });
    const current = connectorNow(preset.id);
    if (current?.preset === preset.id) return openConnector(current.name);
    if (current) return toast(`You already have a custom app named ${preset.id}. Disconnect it first.`);
    return void addAndOpen({ preset: preset.id, values: {} }, undefined, inline).catch((error: unknown) => toast(troubleOf(error)));
  }
  const current = connectorNow(TAILNET);
  if (current && current.server.type !== "tailnet") return toast(`You already have a custom app named ${TAILNET}. Disconnect it first.`);
  openConnector(preset.id, preset.label);
}
