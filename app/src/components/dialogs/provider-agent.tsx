import { useRef, useState, type FormEvent } from "react";
import { registryEntries } from "../../core/providers/acp-registry";
import type { AgentSettings, CliStatus } from "../../core/providers/types";
import { troubleOf } from "../../native/bridge";
import { providers } from "../../ui/models";
import { Field, textIn } from "./form";
import "./provider-agent.css";

function Registry({ choose }: { choose: (entry: AgentSettings) => void }) {
  const [entries, setEntries] = useState<AgentSettings[]>([]);
  const [query, setQuery] = useState("");
  const [problem, setProblem] = useState("");
  const matches = entries.filter(({ name, command }) => `${name} ${command}`.toLowerCase().includes(query.trim().toLowerCase()));
  const read = async (file: File) => {
    setProblem("");
    setEntries([]);
    setQuery("");
    try {
      if (file.size > 2_000_000) throw new Error("Choose a registry smaller than 2 MB.");
      const content = await file.text();
      setEntries(registryEntries(JSON.parse(content)));
    } catch (error) {
      setProblem(error instanceof SyntaxError ? "Choose a valid JSON file." : troubleOf(error));
    }
  };
  return (
    <details className="agent-registry">
      <summary>Browse a custom ACP registry</summary>
      <p>Choose a registry JSON file. Only pinned npm packages without preset environment variables are shown. Review the command and arguments before adding.</p>
      <Field label="Registry file" type="file" accept=".json,application/json" onChange={({ target }) => {
        const file = target.files?.[0];
        if (file) void read(file);
      }} />
      {problem && <p role="alert" className="provider-problem">{problem}</p>}
      {entries.length > 0 && <>
        <Field label="Search registry" type="search" value={query} onChange={({ target }) => setQuery(target.value)} />
        <p role="status">{matches.length > 50 ? `Showing 50 of ${matches.length}. Search to narrow the list.` : matches.length ? `${matches.length} compatible ${matches.length === 1 ? "agent" : "agents"}` : "No matches. Try another name."}</p>
        <ul className="scrolls">
          {matches.slice(0, 50).map((entry, index) => (
            <li key={index}><button type="button" onClick={() => choose(entry)}>{entry.name}<small>{entry.command}</small></button></li>
          ))}
        </ul>
      </>}
    </details>
  );
}

interface AgentProps {
  onAdded: (provider: string) => void;
  initial?: AgentSettings;
  cancel?: () => void;
}

export function AgentForm(props: AgentProps) {
  const [selection, setSelection] = useState<{ entry: AgentSettings; revision: number }>();
  return (
    <div className="setting-card agent-form">
      <p>Runs on this computer in a Linux sandbox. The agent can read its program folder, use its account and reach the internet. Only add agents you trust.</p>
      {!props.initial && <Registry choose={(entry) => setSelection((old) => ({ entry, revision: (old?.revision ?? 0) + 1 }))} />}
      <CommandForm key={selection?.revision ?? 0} {...props} {...(selection && { initial: selection.entry })} />
    </div>
  );
}

function CommandForm({ onAdded, initial, cancel }: AgentProps) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const next = useRef(initial?.args.length ?? 0);
  const [rows, setRows] = useState(() => (initial?.args ?? []).map((value, id) => ({ id, value })));
  const add = useRef<HTMLButtonElement>(null);
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => textIn(form, name).trim();
    const keyVariable = text("keyVariable");
    const folder = text("folder");
    const accent = text("accent");
    const LANG = text("LANG");
    const noColor = form.has("NO_COLOR");
    setBusy(true);
    setTrouble("");
    try {
      onAdded(await providers.addAgent({
        name: text("name"), command: text("command"), args: form.getAll("argument").map(String),
        ...(initial?.provider && { provider: initial.provider }), ...(keyVariable && { keyVariable }),
        ...(folder && { folder }), ...(accent && { accent }),
        ...((LANG || noColor) && { env: { ...(LANG && { LANG }), ...(noColor && { NO_COLOR: "1" }) } }),
      }));
    } catch (error) {
      setTrouble(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(event) => void onSubmit(event)}>
      <Field label="Name" name="name" placeholder="My agent" defaultValue={initial?.name} autoFocus maxLength={60} required pattern=".*\S.*" />
      <Field label="npm package with its version, or full path of a program" name="command" defaultValue={initial?.command} maxLength={500} placeholder="my-agent@1.2.3" spellCheck={false} required />
      <p>Enter one argument per field. Spaces are kept. Keep secrets out of commands and arguments.</p>
      {rows.map(({ id, value }, index) => (
        <div className="agent-argument" key={id}>
          <Field label={`Argument ${index + 1}`} name="argument" defaultValue={value} autoFocus={id >= (initial?.args.length ?? 0)} maxLength={1000} spellCheck={false} />
          <button type="button" className="pill is-quiet" aria-label={`Remove argument ${index + 1}`} onClick={() => {
            setRows(rows.filter((row) => row.id !== id));
            requestAnimationFrame(() => add.current?.focus());
          }}>Remove</button>
        </div>
      ))}
      <button ref={add} type="button" className="pill is-quiet" disabled={rows.length >= 50} onClick={() => setRows([...rows, { id: next.current++, value: "" }])}>Add argument</button>
      <details>
        <summary>Advanced settings</summary>
        <Field label="Working folder inside the sandbox" name="folder" defaultValue={initial?.folder} maxLength={80} placeholder="Empty temporary folder" />
        <Field label="Language (LANG)" name="LANG" defaultValue={initial?.env?.LANG} placeholder="en_US.UTF-8" maxLength={48} />
        <label><input type="checkbox" name="NO_COLOR" defaultChecked={initial?.env?.NO_COLOR === "1"} /> Disable color output (NO_COLOR)</label>
        <Field label="Environment variable for the account key" name="keyVariable" defaultValue={initial?.keyVariable} placeholder="MY_AGENT_API_KEY" spellCheck={false} />
        <p>Enter the variable name only. Add the key separately after setup. The agent receives that account’s key when it runs.</p>
        <Field label="Accent color" name="accent" defaultValue={initial?.accent} placeholder="#5188ee" maxLength={7} spellCheck={false} />
      </details>
      <p>Adding or enabling a program allows Skydocked to start it to check its connection. Packages need a separate install.</p>
      {trouble && <p className="provider-problem" role="alert">{trouble}</p>}
      <div className="account-actions">
        {cancel && <button type="button" className="pill is-quiet" disabled={busy} onClick={cancel}>Cancel</button>}
        <button className="pill is-solid" disabled={busy}>{busy ? "Saving…" : initial?.provider ? "Save agent" : "Add agent"}</button>
      </div>
    </form>
  );
}

export function AgentControls({ cli }: { cli: CliStatus }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const { configuration, disabled, provider } = cli;
  if (!configuration) return null;
  if (editing) return <AgentForm initial={configuration} onAdded={() => setEditing(false)} cancel={() => setEditing(false)} />;
  const run = async (action: "enable" | "disable" | "test") => {
    setBusy(true);
    setProblem("");
    try {
      await providers.addAgent({ provider, action });
      if (providers.get().isStale) setProblem("Could not refresh the connection. Reload Providers to check its status.");
    } catch (error) {
      setProblem(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="account-info agent-controls">
      <p role="status">
        {configuration.accent && <span className="account-dot" style={{ backgroundColor: configuration.accent }} />}
        {busy ? "Checking…" : disabled ? "Disabled" : cli.problem ?? (cli.signedIn ? `Connected · ${cli.models.length} ${cli.models.length === 1 ? "model" : "models"}` : cli.path ? "Check your account" : "Install to connect")} · This computer
      </p>
      <div className="account-actions">
        {!disabled && <button className="pill is-quiet" disabled={busy || (!cli.path && !!cli.install)} onClick={() => void run("test")}>Test connection</button>}
        <button className="pill is-quiet" disabled={busy} onClick={() => setEditing(true)}>Edit agent</button>
        <button className="pill is-quiet" disabled={busy} onClick={() => void run(disabled ? "enable" : "disable")}>{disabled ? "Enable agent" : "Disable agent"}</button>
      </div>
      {problem && <p role="alert" className="provider-problem">{problem}</p>}
    </div>
  );
}
