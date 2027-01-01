import { useRef, useState, type FormEvent } from "react";
import { readRegistry } from "../../core/providers/acp-registry";
import type { AgentAction, AgentConfiguration, CliStatus, NewAgent } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { providers } from "../../ui/models";
import { Field, textIn } from "./form";
import "./provider-agent.css";

const SETTINGS = ["ACP_REGION", "ACP_MODEL", "LANG", "TZ", "NO_COLOR"];

function CommandForm({ initial, save, editing = false }: { initial?: NewAgent | undefined; save: (agent: NewAgent) => Promise<void>; editing?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const [command, setCommand] = useState(initial?.command ?? "");
  const [argumentsList, setArguments] = useState(() => (initial?.args ?? []).map((value, id) => ({ value, id })));
  const next = useRef(argumentsList.length);
  const addButton = useRef<HTMLButtonElement>(null);
  const local = command.trim().startsWith("/");
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => textIn(form, name).trim();
    const keyVariable = text("keyVariable");
    const directory = text("directory");
    const accent = text("accent");
    const environment = Object.fromEntries(SETTINGS.flatMap((name) => text(name) ? [[name, text(name)]] : []));
    setBusy(true);
    setTrouble("");
    try {
      await save({
        name: text("name"), command: text("command"), args: argumentsList.map(({ value }) => value), environment,
        ...(keyVariable && { keyVariable }), ...(directory && { directory }), ...(accent && { accent }),
      });
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <form className="setting-card agent-form" onSubmit={(event) => void onSubmit(event)}>
      <p><strong>Custom command</strong> · This computer</p>
      <p>Only use a trusted ACP agent. It runs in a Linux sandbox with internet access and can read its program folder and its own account.</p>
      <Field label="Name" name="name" autoFocus defaultValue={initial?.name} placeholder="My agent" maxLength={60} required pattern=".*\S.*" />
      <Field label="npm package with its version, or full path of a program" name="command" value={command}
        onChange={(event) => setCommand(event.target.value)} placeholder="my-agent@1.2.3" maxLength={500} spellCheck={false} required />
      <p>Enter one argument per field. Spaces and quotes stay as typed. Keep keys and passwords out of these fields.</p>
      {argumentsList.map(({ value, id }, index) => (
        <div key={id} className="agent-argument">
          <Field label={`Argument ${index + 1}`} value={value} autoFocus={id >= (initial?.args.length ?? 0)} maxLength={1000} spellCheck={false}
            onChange={(event) => setArguments(argumentsList.map((item) => item.id === id ? { id, value: event.target.value } : item))} />
          <button className="pill is-quiet" type="button" aria-label={`Remove argument ${index + 1}`}
            onClick={() => {
              setArguments(argumentsList.filter((arg) => arg.id !== id));
              requestAnimationFrame(() => addButton.current?.focus());
            }}>Remove</button>
        </div>
      ))}
      <button ref={addButton} type="button" className="pill is-quiet" disabled={argumentsList.length >= 50}
        onClick={() => setArguments([...argumentsList, { id: next.current++, value: "" }])}>Add argument</button>
      <Field label="Accent color (optional)" name="accent" defaultValue={initial?.accent} placeholder="#246aff" pattern="#[0-9a-fA-F]{6}" maxLength={7} />
      <details>
        <summary>Advanced settings</summary>
        <Field label="Working folder inside the sandbox" name="directory" defaultValue={initial?.directory} placeholder="work" pattern="[a-zA-Z0-9_\-][a-zA-Z0-9_ .\-]*" maxLength={80} />
        <p>Each session gets an empty folder. Your workspace stays outside the sandbox.</p>
        <Field label="Environment variable for the account API key" name="keyVariable" defaultValue={initial?.keyVariable} placeholder="MY_AGENT_API_KEY" spellCheck={false} />
        <p>Enter only the variable name. Add the key through Accounts after setup. The agent receives that key when it runs.</p>
        <p>Optional environment settings are saved as plain text. Use only non-sensitive values.</p>
        {SETTINGS.map((name) => <Field key={name} label={name} name={name} defaultValue={initial?.environment?.[name]} maxLength={128} spellCheck={false} />)}
      </details>
      {(local || editing || initial) && <label className="agent-consent">
        <input type="checkbox" required /> I trust this program and allow it to run on this computer when Skydocked checks providers or starts a chat.
      </label>}
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
      <div className="account-actions"><button className="pill is-solid" disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Add agent"}</button></div>
    </form>
  );
}

export function AgentForm({ onAdded, agents }: { onAdded: (provider: string) => void; agents: readonly CliStatus[] }) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<readonly NewAgent[]>([]);
  const [limit, setLimit] = useState(50);
  const [selected, setSelected] = useState<NewAgent>();
  const [error, setError] = useState("");
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
  const installed = agents.filter((cli) => cli.agent && !cli.agent.isCustom && matches(cli.name));
  const offered = source.filter(({ name, command }) => matches(`${name} ${command}`));
  const count = installed.length + offered.length;
  async function add(file: File) {
    setError("");
    setLimit(50);
    try {
      if (file.size > 2_000_000) throw new Error("Choose a JSON file smaller than 2 MB.");
      const entries = readRegistry(JSON.parse(await file.text()));
      setSource(entries);
    } catch (problem) {
      setSource([]);
      setError(problem instanceof SyntaxError ? "Choose a valid JSON registry file." : `Could not read this registry. ${troubleOf(problem)}`);
    }
  }
  return (
    <div className="agent-setup">
      <details className="setting-card agent-form">
        <summary>Search the ACP registry</summary>
        <Field label="Search agents" type="search" value={query} onChange={(event) => setQuery(event.target.value)} />
        <Field label="Add registry source (JSON file)" type="file" accept=".json,application/json" onChange={({ target }) => {
          const file = target.files?.[0];
          if (file) void add(file);
        }} />
        <p>Choose from the bundled list or load a registry file for this visit. Review imported packages and arguments before adding them.</p>
        {error && <p role="alert" className="provider-problem">{error}</p>}
        <p role="status">{count.toLocaleString()} {count === 1 ? "match" : "matches"}</p>
        {installed.map(({ name, provider }) => <button type="button" className="account-summary" key={provider} onClick={() => onAdded(provider)}>{name}</button>)}
        {offered.slice(0, limit).map((agent, index) => (
          <button key={index} type="button" className="account-summary" onClick={() => setSelected(agent)}>Review {agent.name} · {agent.command}</button>
        ))}
        {offered.length > limit && <button type="button" className="pill is-quiet" onClick={() => setLimit(limit + 50)}>Show more agents</button>}
      </details>
      {selected && <p>Reviewing {selected.command} <button className="link-button" onClick={() => setSelected(undefined)}>Clear selection</button></p>}
      <CommandForm key={selected ? JSON.stringify(selected) : "manual"} initial={selected} save={async (config) => onAdded(await providers.addAgent(config))} />
    </div>
  );
}

export function AgentControls({ provider, config, cli }: { provider: string; config: AgentConfiguration; cli: CliStatus }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function act(action: AgentAction) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const result = await providers.manageAgent(provider, action);
      if (providers.get().isStale) setError("Could not refresh the connection. Reload Providers to check its status.");
      else if (action.action === "test") setMessage(`ACP connected. ${result.models} models. ${result.images ? "Accepts images." : "Text only."}`);
    } catch (problem) {
      setError(troubleOf(problem));
    } finally {
      setBusy(false);
    }
  }
  const status = config.disabled ? "Disabled" : cli.problem ?? (cli.signedIn ? `Connected · ${cli.models.length} ${cli.models.length === 1 ? "model" : "models"}` : cli.path ? "Check your account" : "Install to connect");
  return (
    <div className="account-help agent-setup">
      <p>{config.accent && <i className="account-dot" aria-hidden="true" style={{ backgroundColor: config.accent }} />} This computer · {status}</p>
      <div className="account-actions">
        <button type="button" className="pill is-quiet" disabled={busy} onClick={() => { setMessage(""); setError(""); setEditing(!editing); }}>{editing ? "Cancel edit" : "Edit agent"}</button>
        <button type="button" className="pill is-quiet" disabled={busy || editing}
          onClick={() => void act({ action: config.disabled ? "enable" : "disable" })}>{config.disabled ? "Enable agent" : "Disable agent"}</button>
        <button type="button" className="pill is-quiet" disabled={busy || editing || config.disabled || (!cli.path && !!cli.install)} onClick={() => void act({ action: "test" })}>Test connection</button>
      </div>
      <p role="status">{busy ? "Checking…" : message}</p>
      {error && <p role="alert" className="provider-problem">{error}</p>}
      {editing && <CommandForm initial={config} editing save={async (next) => {
        await providers.manageAgent(provider, { action: "edit", config: next });
        setEditing(false);
        setMessage("Agent updated.");
      }} />}
    </div>
  );
}
