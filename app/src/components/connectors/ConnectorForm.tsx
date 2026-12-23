import { useState, type ReactNode } from "react";
import { troubleOf } from "../../native/bridge";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../dialogs/form";
import type { Connector, NewConnector, Preset, PresetField, ServerInput } from "./client";
import { openConnector } from "./ConnectorDialog";
import { change, useConnector, useOverview } from "./state";
import { readLines, readPairs } from "./words";

const usesOAuth = ({ server }: Connector) => server.type === "http" && server.auth.type === "oauth";

async function addAndOpen(connector: NewConnector) {
  const added = await change((client) => client.add(connector));
  closeDialog();
  openConnector(added.name);
  if (usesOAuth(added)) await change((client) => client.startLogin(added.name)).catch(() => {});
}

function ConnectForm({ read, confirm = "Connect", children }: { read: (form: FormData) => NewConnector; confirm?: string; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const submit = async (form: FormData) => {
    setBusy(true);
    setTrouble("");
    try {
      await addAndOpen(read(form));
    } catch (error) {
      setTrouble(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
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
const Select = ({ label, name, options, value, onPick }: SelectProps) => (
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

const Secret = ({ label, name, required = true }: { label: string; name: string; required?: boolean }) => (
  <Field label={label} name={name} type="password" autoComplete="new-password" minLength={8} required={required} />
);

const PresetInput = ({ name, label, secret, options }: PresetField) => {
  if (options) return <Select label={label} name={name} options={options} />;
  return secret ? <Secret label={label} name={name} /> : <Field label={label} name={name} required />;
};

function PresetForm({ preset }: { preset: Preset }) {
  const redirectUrl = useOverview()?.redirectUrl;
  return (
    <ConnectForm
      read={(form) => ({ preset: preset.id, values: Object.fromEntries(preset.fields.map(({ name }) => [name, textIn(form, name).trim()])) })}
    >
      <p>
        {preset.setup}{" "}
        <a href={preset.setupUrl} target="_blank" rel="noreferrer">
          Open the setup page
        </a>
      </p>
      {preset.id === "google-workspace" && <Field label="Redirect address" value={redirectUrl} readOnly />}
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
          <p>Leave the client empty if the server can register Orbit by itself.</p>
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
      {taken && <p>You already have a connector with this name. Connecting replaces it, its keys and its safe tools.</p>}
      <Select label="Where it runs" name="kind" options={KINDS} value={kind} onPick={setKind} />
      {kind === "stdio" ? <ProgramFields /> : <AddressFields />}
    </ConnectForm>
  );
}

const CLASS_NAME = "dialog-small dialog-connector";

export const openPreset = (preset: Preset) => openDialog({ className: CLASS_NAME, title: `Connect ${preset.label}`, body: <PresetForm preset={preset} /> });
export const openCustom = () => openDialog({ className: CLASS_NAME, title: "Add your own server", body: <CustomForm /> });
