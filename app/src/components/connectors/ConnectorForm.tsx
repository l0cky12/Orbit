import { useEffect, useState, type ReactNode } from "react";
import type { CliLogin, NewConnector, Preset, PresetField, ServerInput } from "../../core/connectors/types";
import { troubleOf } from "../../native/bridge";
import { openDialog, toast, topDialog } from "../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../dialogs/form";
import { client } from "./client";
import { openConnector, openGitHubPage } from "./ConnectorDialog";
import { Secret } from "./Secret";
import { change, changeOrTell, connectorNow, useConnector, useOverview } from "./state";
import { LEGACY_WORKSPACE, oauthOf, readLines, readPairs, TAILNET } from "./words";

async function addAndOpen(connector: NewConnector, closeForm = true) {
  const dialog = topDialog();
  const added = await change((client) => client.add(connector));
  if (dialog !== topDialog()) return toast(`Added ${added.name} to Apps`);
  if (closeForm) dialog?.close();
  openConnector(added.name);
  if (oauthOf(added.server)) changeOrTell((client) => client.startLogin(added.name));
}

function useConnect() {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const connect = async (read: () => NewConnector) => {
    setBusy(true);
    setTrouble("");
    try {
      await addAndOpen(read());
    } catch (error) {
      setTrouble(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  return { busy, trouble, connect };
}

function ConnectForm({ read, confirm = "Connect", children }: { read: (form: FormData) => NewConnector; confirm?: string; children: ReactNode }) {
  const { busy, trouble, connect } = useConnect();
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
    <select name={name} value={value} onChange={onPick && ((event) => onPick(event.currentTarget.value))}>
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
  const { busy, trouble, connect } = useConnect();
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
  const redirectUrl = useOverview()?.redirectUrl;
  return (
    <ConnectForm
      read={(form) => ({ preset: preset.id, values: Object.fromEntries(preset.fields.map(({ name }) => [name, textIn(form, name).trim()])) })}
    >
      {preset.cli && <CliSignIn preset={preset.id} cli={preset.cli} />}
      <p>
        {preset.cli && "Or use a token. "}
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

const KINDS = [
  { value: "stdio", label: "A program on this computer" },
  { value: "http", label: "A server at a web address" },
];
const SIGN_INS = [
  { value: "none", label: "None" },
  { value: "token", label: "Token" },
  { value: "oauth", label: "OAuth" },
];

const given = <K extends string>(key: K, value: string) => (value ? ({ [key]: value } as Record<K, string>) : {});

function readServer(form: FormData): ServerInput {
  const text = (name: string) => textIn(form, name).trim();
  if (text("kind") === "stdio") {
    const secretNames = form.getAll("secretName").map(String);
    const secretValues = form.getAll("secretValue").map(String);
    const secrets = secretNames.map((name, index) => [name.trim(), secretValues[index] ?? ""] as const).filter(([name]) => name);
    return { type: "stdio", command: text("command"), args: readLines(text("args")), env: readPairs(text("env")), secretEnv: Object.fromEntries(secrets) };
  }
  const url = text("url");
  switch (text("signIn")) {
    case "token":
      return { type: "http", url, auth: { type: "token", ...given("header", text("header")), token: text("token") } };
    case "oauth":
      return {
        type: "http", url,
        auth: { type: "oauth", ...given("clientId", text("clientId")), ...given("clientSecret", text("clientSecret")), ...given("scope", text("scope")) },
      };
    default:
      return { type: "http", url, auth: { type: "none" } };
  }
}

function ProgramFields() {
  const [secrets, setSecrets] = useState(1);
  return (
    <>
      <Field label="Command" name="command" placeholder="npx" required />
      <Lines label="Arguments, one on each line" name="args" placeholder={"-y\n@example/mcp-server"} />
      <Lines label="Environment, NAME=value on each line" name="env" placeholder="LOG_LEVEL=info" />
      {Array.from({ length: secrets }, (_, index) => (
        <div className="connector-pair" key={index}>
          <Field label="Secret variable" name="secretName" placeholder="API_KEY" />
          <Secret label="Secret value" name="secretValue" required={false} />
        </div>
      ))}
      <button type="button" className="pill is-quiet connector-more" onClick={() => setSecrets(secrets + 1)}>
        Add a secret
      </button>
    </>
  );
}

function AddressFields() {
  const [signIn, setSignIn] = useState("none");
  const redirectUrl = useOverview()?.redirectUrl;
  return (
    <>
      <Field label="Address" name="url" type="url" placeholder="https://example.com/mcp" required />
      <Select label="Sign-in" name="signIn" options={SIGN_INS} value={signIn} onPick={setSignIn} />
      {signIn === "token" && (
        <>
          <Secret label="Token" name="token" />
          <Field label="Header" name="header" placeholder="Authorization" />
        </>
      )}
      {signIn === "oauth" && (
        <>
          <p>Leave the client empty if the server can register Skydocked by itself.</p>
          <Field label="Redirect address" value={redirectUrl} readOnly />
          <Field label="Client ID" name="clientId" />
          <Secret label="Client secret" name="clientSecret" required={false} />
          <Field label="Scope" name="scope" />
        </>
      )}
    </>
  );
}

function CustomForm() {
  const [kind, setKind] = useState("stdio");
  const [name, setName] = useState("");
  const taken = useConnector(name) !== undefined;
  return (
    <ConnectForm confirm={taken ? "Replace" : "Connect"} read={(form) => ({ name: name.trim(), server: readServer(form) })}>
      <Field
        label="Name" name="name" placeholder="notes" value={name} pattern="[A-Za-z0-9\-]{1,40}" title="Letters, digits and hyphens" required
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {taken && <p>You already have an app with this name. Connecting replaces it, its keys and its safe tools.</p>}
      <Select label="Where it runs" name="kind" options={KINDS} value={kind} onPick={setKind} />
      {kind === "stdio" ? <ProgramFields /> : <AddressFields />}
    </ConnectForm>
  );
}

const CLASS_NAME = "dialog-small dialog-connector";

export function openPreset(preset: Preset) {
  if (preset.id === LEGACY_WORKSPACE) return;
  if (preset.id === "github") {
    const current = connectorNow(preset.id);
    if (current) return openConnector(current.name);
    if (!preset.cli) {
      if (!preset.githubApp) openGitHubPage();
      return void addAndOpen({ preset: preset.id, values: {} }, false).catch((error: unknown) => toast(troubleOf(error)));
    }
  }
  if (preset.id !== TAILNET) {
    if (preset.fields.length || preset.cli) return openDialog({ className: CLASS_NAME, title: `Connect ${preset.label}`, body: <PresetForm preset={preset} /> });
    const current = connectorNow(preset.id);
    if (current?.preset === preset.id) return openConnector(current.name);
    if (current) return toast(`You already have a custom app named ${preset.id}. Disconnect it first.`);
    return void addAndOpen({ preset: preset.id, values: {} }, false).catch((error: unknown) => toast(troubleOf(error)));
  }
  const current = connectorNow(TAILNET);
  if (current && current.server.type !== "tailnet") return toast(`You already have a custom app named ${TAILNET}. Disconnect it first.`);
  openConnector(preset.id, preset.label);
}
export const openCustom = () => openDialog({ className: CLASS_NAME, title: "Add your own server", body: <CustomForm /> });
