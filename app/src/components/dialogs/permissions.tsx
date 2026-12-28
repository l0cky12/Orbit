import { lazy, Suspense, useEffect, useId, useState } from "react";
import { fileTime } from "../../core/export";
import { isSimulated, selectClient, shell, troubleOf, type HistoryFormat, type PermissionChoice, type PermissionSettings, type ToolRule } from "../../native/bridge";
import { saveFile } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { client as marketplace } from "../connectors/client";
import { GoogleSharingSettings } from "../connectors/google/Sharing";
import { Switch } from "../Switch";
import { PickButton, PickRow, Row, Section, type Choice } from "./setting-rows";
import { agentdRules, noteOf, ruleAfterPick, sampleRules, type RulesClient } from "./tool-rules";

const PermissionCertificates = lazy(() => import("./permission-certificates"));

const client = selectClient<RulesClient>(
  { list: shell.listToolRules, set: shell.setToolRule, exportHistory: shell.exportApprovals, getPermissions: shell.getPermissions, setPermissions: shell.setPermissions },
  sampleRules,
  agentdRules,
);

const MODE_CHOICES: readonly Choice<PermissionSettings["mode"]>[] = [
  { value: "auto", label: "Auto-review" },
  { value: "run", label: "Run everything" },
];
const POLICY_CHOICES: readonly Choice<PermissionChoice>[] = [
  { value: "auto", label: "Auto-review" },
  { value: "allow", label: "Always allow" },
  { value: "ask", label: "Ask every time" },
  { value: "deny", label: "Never allow" },
];

const connectorOf = (name: string) => /^mcp__(.+?)__/.exec(name)?.[1];
const toolLabel = (name: string) => {
  const label = name.replace(/^mcp__.+?__/, "").replaceAll("_", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
};

async function exportHistory(format: HistoryFormat) {
  try {
    const text = await client.exportHistory(format);
    saveFile({ name: `orbit-approvals-${fileTime(new Date())}.${format}`, type: format === "csv" ? "text/csv" : "application/json", text });
  } catch (error) {
    toast(troubleOf(error));
  }
}

function ExceptionRules({ title, rules, ask, busy, save }: {
  title: string;
  rules: string[];
  ask?: boolean;
  busy: boolean;
  save(rules: string[]): Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ index: number; value: string } | null>(null);
  const submit = async () => {
    if (!edit?.value.trim()) return;
    const next = rules.slice();
    next[edit.index] = edit.value.trim();
    if (await save(next)) setEdit(null);
  };
  const editor = edit && (
    <form className="setting-row permission-editor" onSubmit={(event) => { event.preventDefault(); void submit(); }} onKeyDown={(event) => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        setEdit(null);
      }
    }}>
      <label className="field"><input aria-label={`${title} rule`} value={edit.value} autoFocus disabled={busy}
        maxLength={1000} onChange={(event) => setEdit({ ...edit, value: event.target.value })} /></label>
      <button className="round" aria-label={`Save ${title} rule`} disabled={busy || !edit.value.trim()}><Icon name="check" size={16} /></button>
      <button type="button" className="round" aria-label={`Cancel ${title} rule`} disabled={busy} onClick={() => setEdit(null)}><Icon name="close" size={16} /></button>
    </form>
  );
  return (
    <div className="setting-card">
      <Row label={title} lead={<i className="permission-mark" data-ask={!!ask}><Icon name={ask ? "pause" : "check"} size={13} /></i>} />
      {rules.map((rule, index) => (
        <div className="permission-rule" key={index}>
          {edit?.index === index ? editor : (
            <Row label={rule}>
              <button className="pill is-quiet" aria-label={`Edit ${title} rule ${index + 1}`} disabled={busy || !!edit} onClick={() => setEdit({ index, value: rule })}>Edit</button>
              <button className="round" aria-label={`Delete ${title} rule ${index + 1}`} disabled={busy || !!edit} onClick={() => void save(rules.filter((_, at) => at !== index))}><Icon name="trash" size={15} /></button>
            </Row>
          )}
        </div>
      ))}
      {edit?.index === rules.length && editor}
      <div className="setting-row">
        <button className="permission-link" aria-label={`Add ${title} rule`} disabled={busy || !!edit} onClick={() => setEdit({ index: rules.length, value: "" })}>
          <Icon name="plus" size={16} /> Add rule
        </button>
      </div>
    </div>
  );
}

function ToolPolicy({ tool, busy, pick }: { tool: ToolRule; busy: boolean; pick(tool: ToolRule, value: PermissionChoice): void }) {
  const label = toolLabel(tool.name);
  return (
    <Row label={label} note={tool.allowRefused || !tool.available ? noteOf(tool) : undefined}>
      <PickButton<PermissionChoice> label={label} name={tool.name} value={tool.rule ?? "auto"} disabled={busy}
        choices={POLICY_CHOICES.filter(({ value }) => value !== "allow" || !tool.allowRefused)} onPick={(value) => pick(tool, value)} />
    </Row>
  );
}

function ConnectorGroup({ title, groupKey, members, choice, busy, pick, save }: {
  title: string;
  groupKey: string;
  members: readonly ToolRule[];
  choice: PermissionChoice;
  busy: boolean;
  pick(tool: ToolRule, value: PermissionChoice): void;
  save(value: PermissionChoice): void;
}) {
  const id = useId();
  const [expanded, setExpanded] = useState(title === "Reads");
  return (
    <div className="permission-group">
      <div className="setting-row permission-group-heading">
        <button className="permission-link" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
          <Icon name="chevronRight" size={13} /> {title} <span>{members.length}</span>
        </button>
        <PickButton label={title} name={groupKey} choices={POLICY_CHOICES} value={choice} disabled={busy || !members.length} onPick={save} />
      </div>
      <div id={id} hidden={!expanded}>
        {members.map((tool) => <ToolPolicy key={tool.name} tool={tool} busy={busy} pick={pick} />)}
      </div>
    </div>
  );
}

function AppToolGroups({ connector, tools, groups, busy, pick, save }: {
  connector: string;
  tools: readonly ToolRule[];
  groups: PermissionSettings["groups"];
  busy: boolean;
  pick(tool: ToolRule, value: PermissionChoice): void;
  save(groups: PermissionSettings["groups"]): void;
}) {
  return (
    <Section title="Tool permissions">
      {(["reads", "writes"] as const).map((kind) => {
        const members = tools.filter((tool) => connectorOf(tool.name) === connector && !!tool.readOnly === (kind === "reads"));
        const groupKey = `mcp__${connector}:${kind}`;
        const title = kind === "reads" ? "Reads" : "Writes";
        return (
          <ConnectorGroup key={groupKey} title={title} groupKey={groupKey} members={members} choice={groups[groupKey] ?? "auto"}
            busy={busy} pick={pick} save={(value) => save({ ...groups, [groupKey]: value })} />
        );
      })}
    </Section>
  );
}

function ConnectorPolicies({ tools, groups, connectedTailnets, busy, pick, save, back }: {
  tools: readonly ToolRule[];
  groups: PermissionSettings["groups"];
  connectedTailnets: readonly string[];
  busy: boolean;
  pick(tool: ToolRule, value: PermissionChoice): void;
  save(groups: PermissionSettings["groups"]): void;
  back(): void;
}) {
  const [connector, setConnector] = useState<string | null>(null);
  const names = [...new Set(tools.flatMap((tool) => {
    const name = connectorOf(tool.name);
    return name && (name.toLowerCase() !== "tailscale" || connectedTailnets.includes(name)) ? [name] : [];
  }))].sort();
  return (
    <>
      <button className="permission-link permission-back" onClick={() => connector ? setConnector(null) : back()}>
        <Icon name="chevronRight" size={13} /> {connector ? "All apps" : "Permissions"}
      </button>
      {connector ? (
        <AppToolGroups connector={connector} tools={tools} groups={groups} busy={busy} pick={pick} save={save} />
      ) : (
        <Section title="App permissions">
          {names.length ? names.map((name) => (
            <Row label={toolLabel(name)} key={name}>
              <button className="pill is-quiet" onClick={() => setConnector(name)}>Open {toolLabel(name)}</button>
            </Row>
          )) : <Row label="No connected app tools" note="Connect an app in Marketplace to manage its tools." />}
        </Section>
      )}
    </>
  );
}

export const Permissions = () => <AppPermissions />;

export function AppPermissions({ connector }: { connector?: string }) {
  const [tools, setTools] = useState<readonly ToolRule[]>([]);
  const [settings, setSettings] = useState<PermissionSettings | null>(null);
  const [trouble, setTrouble] = useState("");
  const [toolsTrouble, setToolsTrouble] = useState("");
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState(false);
  const [loading, setLoading] = useState(true);
  const [connectedTailnets, setConnectedTailnets] = useState<readonly string[]>([]);

  const loadTools = async () => {
    try {
      setTools(await client.list());
      setToolsTrouble("");
    } catch (error) {
      setToolsTrouble(troubleOf(error));
    }
  };
  const loadPermissions = async () => {
    setLoading(true);
    try {
      setSettings(await client.getPermissions());
      setTrouble("");
    } catch (error) {
      setTrouble(troubleOf(error));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void loadPermissions();
    void loadTools();
    if (connector) return;
    let current = true;
    void marketplace.overview().then(({ connectors }) => {
      if (current) setConnectedTailnets(connectors.filter(({ enabled, server }) =>
        enabled && server.type === "tailnet" && server.accounts.some(({ status }) => status === "connected"),
      ).map(({ name }) => name));
    }, () => {});
    return () => { current = false; };
  }, [connector]);
  useEffect(() => {
    if (connector || !settings?.cloud || !settings.routeThroughComputer || isSimulated || busy) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const { routeActive } = await client.getPermissions();
        if (current) setSettings((previous) => previous && { ...previous, routeActive });
      } catch {
        // Keep the last reported route until the connection to agentd returns.
      }
      if (current) timer = setTimeout(refresh, 5000);
    };
    timer = setTimeout(refresh, 5000);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [connector, settings?.cloud, settings?.routeThroughComputer, busy]);

  const save = async (patch: Partial<PermissionSettings>) => {
    if (!settings || busy) return false;
    setBusy(true);
    try {
      setSettings(await client.setPermissions({ ...settings, ...patch }));
      return true;
    } catch (error) {
      toast(troubleOf(error));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const pickTool = async (tool: ToolRule, value: PermissionChoice) => {
    if (busy) return;
    setBusy(true);
    try {
      await client.set(tool.name, ruleAfterPick(value));
      await loadTools();
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="permissions">
      {isSimulated && <p className="rules-intro">Demo permissions apply only in this tab.</p>}
      {loading && <p className="rules-intro" role="status">Loading permissions…</p>}
      {trouble && <p className="rules-trouble" role="alert">{trouble} <button className="pill is-quiet" onClick={() => void loadPermissions()}>Retry permissions</button></p>}
      {toolsTrouble && <p className="rules-trouble" role="alert">{toolsTrouble} <button className="pill is-quiet" onClick={() => void loadTools()}>Retry tools</button></p>}
      {settings && (connector ? (
        <AppToolGroups connector={connector} tools={tools} groups={settings.groups} busy={busy}
          pick={(tool, value) => void pickTool(tool, value)} save={(groups) => void save({ groups })} />
      ) : apps ? (
        <ConnectorPolicies tools={tools} groups={settings.groups} connectedTailnets={connectedTailnets} busy={busy} back={() => setApps(false)}
          pick={(tool, value) => void pickTool(tool, value)} save={(groups) => void save({ groups })} />
      ) : (
        <>
          <Section title="Approvals">
            <PickRow label="Review mode" name="review-mode" choices={MODE_CHOICES} value={settings.mode} disabled={busy}
              note={settings.mode === "auto" ? "Skydocked checks actions and asks when one needs your approval." : "Skydocked runs actions without review unless an Ask first rule or a required check applies."}
              onPick={(mode) => void save({ mode })} />
          </Section>
          <section>
            <h3>Exceptions</h3>
            <ExceptionRules title="Ask first" rules={settings.askFirst} ask busy={busy} save={(askFirst) => save({ askFirst })} />
            <ExceptionRules title="Never ask" rules={settings.neverAsk} busy={busy} save={(neverAsk) => save({ neverAsk })} />
          </section>
          <Section>
            <Row label="App permissions" note="Manage access to connected apps and their tools.">
              <button className="pill is-quiet" onClick={() => setApps(true)}>Open apps</button>
            </Row>
            <PickRow label="On this computer" name="computer-policy" choices={POLICY_CHOICES} value={settings.computer} disabled={busy}
              note="Controls local apps, files and commands." onPick={(computer) => void save({ computer })} />
          </Section>
          {(settings.cloud || connectedTailnets.length > 0) && (
            <Section title="Network">
              {settings.cloud && (
                <>
                  <Row label="Route through this computer" note="Cloud browser and command traffic uses this computer when connected. Local files and private network services stay private.">
                    <Switch large disabled={busy} label="Route through this computer" on={settings.routeThroughComputer} onToggle={() => void save({ routeThroughComputer: !settings.routeThroughComputer })} />
                  </Row>
                  <Row label="Active route" note={settings.routeActive ? "Through this computer" : "Direct cloud internet"} />
                </>
              )}
              {connectedTailnets.length > 0 && <Row label="Tailscale" note="Connected in Marketplace" />}
            </Section>
          )}
          {settings.cloud && (
            <Suspense fallback={<p className="rules-intro" role="status">Loading certificates…</p>}>
              <PermissionCertificates certs={settings.certs} busy={busy} save={(certs) => save({ certs })} />
            </Suspense>
          )}
        </>
      ))}
      {!connector && !apps && (
        <>
          {!!tools.some((tool) => !connectorOf(tool.name)) && (
            <Section title="Tool rules">
              {tools.filter((tool) => !connectorOf(tool.name)).map((tool) => (
                <ToolPolicy key={tool.name} tool={tool} busy={busy} pick={(chosen, value) => void pickTool(chosen, value)} />
              ))}
            </Section>
          )}
          <GoogleSharingSettings />
          <Section title="Approval history">
            <Row label="Export every decision" note="Time, conversation, tool, the decision and whether you or a rule made it. Secrets are left out.">
              <button className="pill is-quiet" data-action="export-approvals-csv" onClick={() => void exportHistory("csv")}>CSV</button>
              <button className="pill is-quiet" data-action="export-approvals-json" onClick={() => void exportHistory("json")}>JSON</button>
            </Row>
          </Section>
        </>
      )}
    </div>
  );
}
