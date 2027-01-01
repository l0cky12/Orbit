import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { useHomeCapabilities } from "../../ui/home-capabilities";
import { fileTime } from "../../core/export";
import { isSimulated, selectClient, shell, troubleOf, type HistoryFormat, type PermissionSettings } from "../../native/bridge";
import { saveFile } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { Switch } from "../Switch";
import { client as marketplace } from "../connectors/client";
import { Icon } from "../Icon";
import { brandOf, enabledOf, keyOf, modelsOf, shortNameOf } from "../../core/providers/catalog";
import { providers, useDisabledModels, useProviders } from "../../ui/models";
import { PickRow, Row, Section, type Choice } from "./setting-rows";
import { agentdRules, sampleRules, type RulesClient } from "./tool-rules";

const PermissionCertificates = lazy(() => import("./permission-certificates"));

const client = selectClient<RulesClient>(
  { list: shell.listToolRules, set: shell.setToolRule, exportHistory: shell.exportApprovals, getPermissions: shell.getPermissions, setPermissions: shell.setPermissions },
  sampleRules,
  agentdRules,
);

export const readPermissions = () => client.getPermissions();

const MODE_CHOICES: readonly Choice<PermissionSettings["mode"]>[] = [
  { value: "auto", label: "Auto-review" },
  { value: "run", label: "Run everything" },
];
async function exportHistory(format: HistoryFormat) {
  try {
    const text = await client.exportHistory(format);
    saveFile({ name: `skydocked-approvals-${fileTime(new Date())}.${format}`, type: format === "csv" ? "text/csv" : "application/json", text });
  } catch (error) {
    toast(troubleOf(error));
  }
}

function ExceptionRules({ title, rules, ask, busy, save, children }: {
  title: string;
  rules: string[];
  ask?: boolean;
  children?: ReactNode;
  busy: boolean;
  save(rules: string[]): Promise<boolean>;
}) {
  const [edit, setEdit] = useState<{ index: number; value: string } | null>(null);
  const add = useRef<HTMLButtonElement>(null);
  const close = () => {
    setEdit(null);
    requestAnimationFrame(() => add.current?.focus());
  };
  const submit = async () => {
    if (!edit?.value.trim()) return;
    const next = rules.slice();
    next[edit.index] = edit.value.trim();
    if (await save(next)) close();
  };
  const editor = edit && (
    <form className="setting-row permission-editor" onSubmit={(event) => { event.preventDefault(); void submit(); }} onKeyDown={(event) => {
      if (event.key === "Escape" && !busy) {
        event.stopPropagation();
        close();
      }
    }}>
      <label className="field"><input aria-label={`${title} rule`} value={edit.value} autoFocus disabled={busy}
        maxLength={1000} onChange={(event) => setEdit({ ...edit, value: event.target.value })} /></label>
      <button className="round" aria-label={`Save ${title} rule`} disabled={busy || !edit.value.trim()}><Icon name="check" size={16} /></button>
      <button type="button" className="round" aria-label={`Cancel ${title} rule`} disabled={busy} onClick={close}><Icon name="close" size={16} /></button>
    </form>
  );
  return (
    <div className="setting-card">
      <Row label={title} note={ask ? "Wait for my approval." : title === "Never ask" ? "Pre-approve only what the rule covers." : "Block these actions."}>
        <button ref={add} className="pill is-quiet" aria-label={`Add ${title} rule`} disabled={busy || !!edit || rules.length >= 100} onClick={() => setEdit({ index: rules.length, value: "" })}>+ Add rule</button>
      </Row>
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
      {children}
      {edit?.index === rules.length && editor}
    </div>
  );
}

type Reviewer = PermissionSettings["reviewer"];
/** `undefined` leaves the choice to agentd, and `null` always takes the model of the chat. */
function ReviewerRow({ model, pick, locked }: { model: Reviewer; locked: boolean; pick(model: Reviewer): void }) {
  const { overview } = useProviders();
  const disabled = useDisabledModels();
  useEffect(() => void providers.load(), []);
  const listed = overview ? enabledOf(modelsOf(overview), disabled) : [];
  const models = listed.flatMap(({ key, name, selection }) => selection ? [{ key, name, selection }] : []);
  const choices = models.map(({ key, name, selection }) => ({ value: key, label: `${shortNameOf(name)}, ${brandOf(selection.provider, overview)?.name ?? selection.provider}` }));
  if (model && !choices.some(choice => choice.value === keyOf(model.provider, model.model))) {
    choices.push({ value: keyOf(model.provider, model.model), label: model.model });
  }
  return <PickRow disabled={locked} label="Reviewer model" name="reviewer-model" choices={[{value:"auto",label:"Automatic"}, {value:"",label:"Same as the chat"}, ...choices]}
    {...(model === undefined && { note: "Uses the model of the chat, or Sonnet for a Bot on Haiku." })}
    value={model ? keyOf(model.provider, model.model) : model === null ? "" : "auto"} onPick={key => {
      const selected = models.find(m => m.key === key)?.selection;
      if (key === "auto") pick(undefined);
      else if (!key) pick(null);
      else if (selected) pick({ provider: selected.provider, model: selected.model });
    }} />;
}

const lists = [["askFirst", "Ask first"], ["neverAsk", "Never ask"], ["neverAllow", "Never allow"]] as const;

function usePermissions() {
  const [settings, setSettings] = useState<PermissionSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    try {
      setSettings(await client.getPermissions());
      setError("");
    } catch (error) {
      setError(troubleOf(error));
    }
  };
  useEffect(() => { void load(); }, []);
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
  const pending = error ? <p role="alert">{error} <button className="pill" onClick={() => void load()}>Retry</button></p>
    : <p role="status">Loading permissions…</p>;
  return { settings, busy, save, pending, setSettings };
}

export function Permissions() {
  const access = useHomeCapabilities();
  const { settings, busy: saving, save, pending } = usePermissions();
  const locked = access.kind === "home" && !access.editPermissions;
  const busy = saving || locked || access.kind === "loading" || access.kind === "unavailable";
  const [tools, setTools] = useState<string[]>([]);
  const [error, setError] = useState("");
  const load = async () => {
    try {
      setTools((await client.list()).filter(tool => tool.rule === "deny").map(tool => tool.name));
      setError("");
    } catch (error) {
      setError(troubleOf(error));
    }
  };
  useEffect(() => { void load(); }, []);
  if (!settings) return pending;
  const clear = async (name: string) => {
    try {
      await client.set(name, null);
      setTools(current => current.filter(tool => tool !== name));
    } catch (error) {
      toast(troubleOf(error));
    }
  };
  const blocked = (label: string, remove: () => void) => (
    <div key={label} className="permission-rule">
      <Row label={label} note="Blocked in your previous settings">
        <button className="pill is-quiet" disabled={busy} aria-label={`Clear block on ${label}`} onClick={remove}>Clear</button>
      </Row>
    </div>
  );
  return <div className="permissions">
    {access.kind === "unavailable" && <p role="alert">{access.message}</p>}
    {locked && <p className="rules-intro">Only the server owner can change these settings. To allow changes from signed-in devices, enable SKYDOCKED_PRIVATE_HOME_PERMISSIONS on Home.</p>}
    <Section title="Approvals">
      <PickRow label="Review mode" name="review-mode" choices={MODE_CHOICES} value={settings.mode} disabled={busy}
        note={settings.mode === "auto" ? "One reviewer checks actions for all Bots and apps." : "Outside events can start actions too. Ask first and Never allow still apply."}
        onPick={mode => void save({ mode })} />
      {settings.mode === "auto" && <ReviewerRow locked={busy} model={settings.reviewer === undefined ? settings.inheritedReviewer : settings.reviewer} pick={reviewer => void save({ reviewer })} />}
    </Section>
    {settings.mode === "auto" && <ol className="rules-intro">
      <li>Requested everyday work can run, including a single removal you can undo.</li>
      <li>Never allow wins, then Ask first, then Never ask. Check any proposed rule before you save it.</li>
      <li>Messages to people and serious changes need specific permission. Spending, outages and possible lockouts always need you.</li>
    </ol>}
    <p className="rules-intro">The reviewer’s provider can see your rules, tool details and {settings.mode === "auto" ? "the first request and recent messages" : "up to four recent messages"}.</p>
    <section aria-label="Rules">
      {lists.map(([key, title]) => (
        <ExceptionRules key={key} title={title} rules={settings[key] ?? []} ask={key === "askFirst"} busy={busy} save={rules => save({ [key]: rules })}>
          {key === "neverAllow" && <>
            {error && <p role="alert">{error} <button className="pill" onClick={() => void load()}>Retry</button></p>}
            {settings.computer === "deny" && blocked("Files and commands on this computer", () => void save({ computer: "auto" }))}
            {Object.entries(settings.groups).map(([group, value]) => value === "deny" && blocked(group.replace(/^mcp__/, "").replace(":", " "), () => {
              const groups = { ...settings.groups };
              delete groups[group];
              void save({ groups });
            }))}
            {tools.map(tool => blocked(tool, () => void clear(tool)))}
          </>}
        </ExceptionRules>
      ))}
    </section>
    <Section><Row label="Approval history">
      <button className="pill is-quiet" onClick={() => void exportHistory("csv")}>CSV</button>
      <button className="pill is-quiet" onClick={() => void exportHistory("json")}>JSON</button>
    </Row></Section>
  </div>;
}

export function CloudNetwork() {
  const { settings, busy, save, pending, setSettings } = usePermissions();
  const [tailscale, setTailscale] = useState(false);
  useEffect(() => {
    void marketplace.overview().then(({ connectors }) => setTailscale(connectors.some(({ enabled, server }) =>
      enabled && server.type === "tailnet" && server.accounts.some(({ status }) => status === "connected"),
    )), () => {});
  }, []);
  useEffect(() => {
    if (!settings?.cloud || !settings.routeThroughComputer || isSimulated || busy) return;
    let current = true;
    const timer = setInterval(() => {
      void client.getPermissions().then(({ routeActive }) => {
        if (current) setSettings(previous => previous && { ...previous, routeActive });
      }, () => {});
    }, 5000);
    return () => { current = false; clearInterval(timer); };
  }, [settings?.cloud, settings?.routeThroughComputer, busy, setSettings]);
  if (!settings) return pending;
  if (!settings.cloud && !tailscale) return null;
  return <div className="permissions">
    <Section title="Network">
      {settings.cloud && <>
        <Row label="Route through this computer" note="When connected, cloud browsers and commands use this computer’s network.">
          <Switch large disabled={busy} label="Route through this computer" on={settings.routeThroughComputer}
            onToggle={() => void save({ routeThroughComputer: !settings.routeThroughComputer })} />
        </Row>
        <Row label="Active route" note={settings.routeActive ? "Through this computer" : "Direct cloud internet"} />
      </>}
      {tailscale && <Row label="Tailscale" note="Connected in Marketplace" />}
    </Section>
    {settings.cloud && <Suspense fallback={<p role="status">Loading certificates…</p>}>
      <PermissionCertificates certs={settings.certs} busy={busy} save={certs => save({ certs })} />
    </Suspense>}
  </div>;
}
