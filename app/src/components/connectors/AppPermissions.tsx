import { useId, useState } from "react";
import type { Connector } from "../../core/connectors/types";
import { troubleOf, type AppToolChange, type PermissionSettings, type ToolRule } from "../../native/bridge";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { Icon } from "../Icon";
import { ask } from "../dialogs/form";
import { client } from "../dialogs/rules-client";
import "./app-permissions.css";

const choices = [
  { value: null, label: "Default" },
  { value: "allow", label: "Always allow" },
  { value: "deny", label: "Never allow" },
] as const;
type Choice = { value: AppToolChange["rule"]; label: string };
type Catalog = { tools: readonly ToolRule[]; settings: PermissionSettings };
type Props = { server: string; label?: string; sample?: Connector["tools"]; note?: string };

const shortName = (name: string) => name.slice(name.indexOf("__", 5) + 2);
function title(name: string) {
  const words = shortName(name).replace(/[_-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : shortName(name);
}

function summary(tools: readonly ToolRule[]) {
  if (!tools.length) return "No available actions";
  const labels = { allow: "always allowed", deny: "blocked", default: "default" };
  return choices.flatMap(({ value }) => {
    const count = tools.filter(tool => tool.rule === value).length;
    return count ? [`${count} ${labels[value ?? "default"]}`] : [];
  }).join(" · ");
}

function ActionGroup({ label, tools, disabled, blocked, change }: {
  label: string;
  tools: readonly ToolRule[];
  disabled: boolean;
  blocked: boolean;
  change(tools: readonly ToolRule[], choice: Choice, bulk?: boolean): void;
}) {
  const id = useId();
  const [open, setOpen] = useState(true);
  if (!tools.length) return null;
  return (
    <div className="permission-group">
      <div className="permission-heading">
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          <Icon name="chevronRight" size={15} />{label}<span>{tools.length}</span>
        </button>
        <select aria-label={`Set all ${label} permissions`} disabled={disabled} value="" onChange={event => {
          const choice = choices.find(({ value }) => (value ?? "default") === event.target.value);
          if (choice) change(tools, choice, true);
        }}>
          <option disabled value="">Set all…</option>
          {choices.map(({ value, label }) => <option key={label} disabled={blocked && value === "allow"} value={value ?? "default"}>{label}</option>)}
        </select>
      </div>
      {blocked && <p>This group is blocked in Settings. Individual choices cannot override that block.</p>}
      <div id={id} hidden={!open}>
        {tools.map(tool => (
          <div className="permission-action" key={tool.name}>
            <details>
              <summary>{title(tool.name)}</summary>
              <small>{tool.description} <code>{shortName(tool.name)}</code></small>
            </details>
            <div className="permission-choices" role="radiogroup" aria-label={title(tool.name)}>
              {choices.map(({ value, label }) => (
                <label key={label}>
                  <input type="radio" name={id + tool.name} value={value ?? "default"} checked={tool.rule === value}
                    disabled={disabled || (blocked && value === "allow")} onChange={() => change([tool], { value, label })} />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function AppPermissions({ server, label: app = server, sample, note }: Props) {
  const access = useHomeCapabilities();
  const locked = access.kind !== "local" && (access.kind !== "home" || !access.editPermissions);
  const [catalog, setCatalog] = useState<Catalog>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prefix = `mcp__${server}__`;
  async function load() {
    setBusy(true);
    setError("");
    try {
      const [list, settings] = await Promise.all([client.list({ server, tools: sample }), client.getPermissions()]);
      setCatalog({ tools: list.filter(tool => tool.available && tool.name.startsWith(prefix)), settings });
    } catch (cause) {
      setError(troubleOf(cause));
    } finally {
      setBusy(false);
    }
  }
  async function save(update: AppToolChange) {
    setBusy(true);
    try {
      const settings = await client.setPermissions(update);
      const names = new Set(update.actions.map(action => action.name));
      setCatalog(current => current && ({
        settings, tools: current.tools.map(tool => names.has(tool.name) ? { ...tool, rule: update.rule } : tool),
      }));
    } catch (cause) {
      setError(troubleOf(cause));
    } finally {
      setBusy(false);
    }
  }
  function change(tools: readonly ToolRule[], { value, label }: Choice, bulk = false) {
    const actions = tools.filter(tool => tool.rule !== value).map(({ name, rule, readOnly }) => ({ name, previous: rule, readOnly: !!readOnly }));
    if (!actions.length) return;
    const apply = () => void save({ actions, rule: value });
    const runsByDefault = value === null && catalog?.settings.mode === "run";
    if (!bulk && value !== "allow" && !runsByDefault) return apply();
    ask({
      title: `${label} for ${actions.length} ${actions.length === 1 ? "action" : "actions"}?`,
      text: `This affects all Bots and accounts on ${app}. ` + (value === "allow" || runsByDefault
        ? "These actions can run without review in chats. Required checks still apply."
        : "Only the listed actions will change."),
      fields: <ul className="permission-confirm">{actions.map(({ name }) => <li key={name}>{title(name)} <code>{shortName(name)}</code></li>)}</ul>,
      confirm: value === null ? "Use default" : label,
      onSubmit: apply,
    });
  }
  return (
    <details className="setting-card app-permissions" onToggle={event => {
      if (event.target === event.currentTarget && event.currentTarget.open && !busy) void load();
    }}>
      <summary>
        <Icon name="shield" size={22} />
        <span>Permissions<small aria-live="polite">{busy ? "Updating…" : catalog ? summary(catalog.tools) : "Review what Bots can do"}</small></span>
        <Icon name="chevronRight" size={17} />
      </summary>
      <div className="permission-body">
        {error && <p role="alert">{error} <button className="pill is-quiet" disabled={busy} onClick={() => void load()}>Reload</button></p>}
        {catalog && <>
          <p>Default follows {catalog.settings.mode === "run" ? "Run everything" : "Auto-review"}. Choices apply to all Bots and accounts on this connection. Bot blocks and required checks still apply. Scheduled runs keep their review rules.</p>
          {access.kind === "unavailable" && <p role="alert">{access.message}</p>}
          {locked && access.kind === "home" && <p>Only the server owner can change permissions.</p>}
          {note && <p>{note}</p>}
          {(["reads", "writes"] as const).map(group => (
            <ActionGroup key={group} label={group === "reads" ? "Reads" : "Writes & mixed"}
              tools={catalog.tools.filter(tool => !!tool.readOnly === (group === "reads"))}
              blocked={catalog.settings.groups[`mcp__${server}:${group}`] === "deny"}
              disabled={busy || locked || !!error} change={change} />
          ))}
          {!catalog.tools.length && <p>Check the connection and reopen Permissions to refresh the action list.</p>}
        </>}
      </div>
    </details>
  );
}
