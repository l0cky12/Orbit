import { useEffect, useState } from "react";
import { progressOf, tokensIn, type LimitChange, type LimitTarget, type UsageLimit, type UsageLimits } from "../../core/usage-limits";
import { agentdCall } from "../../native/agentd-call";
import { selectClient, shell, troubleOf } from "../../native/bridge";
import { openDialog, openMenu, toast } from "../../ui/overlay-state";
import { mode, useWorld } from "../../ui/session";
import { Icon } from "../Icon";
import { Field, SubmitForm, textIn } from "./form";
import { PickRow, Row, Section } from "./setting-rows";

interface Client {
  load(): Promise<UsageLimits>;
  change(change: LimitChange): Promise<UsageLimits>;
  /** Null when the window already knows every Bot and routine. */
  targets(): Promise<readonly LimitTarget[] | null>;
}

function sampleClient(): Client {
  let state: UsageLimits = { limits: [], model: null, models: ["qwen3:8b", "llama3.2:3b"], problem: null };
  return {
    load: async () => state,
    targets: async () => null,
    change: async (change) => {
      if ("model" in change) return (state = { ...state, model: change.model });
      const { kind, id, tokens } = change;
      const others = state.limits.filter((limit) => limit.kind !== kind || limit.id !== id);
      return (state = { ...state, limits: tokens === null ? others : [...others, { kind, id, tokens, used: 0 }] });
    },
  };
}

const client = selectClient<Client>(
  { load: shell.usageLimits, change: shell.changeUsageLimits, targets: async () => null },
  sampleClient,
  () => {
    const api = agentdCall("/v1");
    return {
      load: () => api("GET", "/usage-limits"),
      change: (change) => api("PUT", "/usage-limits", change),
      targets: async () => {
        const [{ agents }, { routines }] = await Promise.all([
          api<{ agents: { id: string; name: string }[] }>("GET", "/agents"),
          api<{ routines: { id: string; title: string }[] }>("GET", "/routines"),
        ]);
        return [...agents.map(({ id, name }) => ({ kind: "bot" as const, id, name })), ...routines.map(({ id, title }) => ({ kind: "routine" as const, id, name: title }))];
      },
    };
  },
);

function LimitForm({ limit, save }: { limit: UsageLimit | undefined; save: (tokens: number | null) => Promise<void> }) {
  const submit = async (form: FormData) => {
    const text = textIn(form, "tokens");
    const tokens = tokensIn(text);
    if (tokens === null && text.trim()) throw new Error("Enter a number of tokens, such as 3M or 500k.");
    await save(tokens);
  };
  return (
    <SubmitForm confirm="Save" busyLabel="Saving…" troubleClass="fine" submit={submit}>
      <Field label="Tokens each week" name="tokens" placeholder="3M" defaultValue={limit?.tokens.toLocaleString("en-US")} autoFocus aria-describedby="limit-note" />
      <p id="limit-note" className="fine">The week starts on Monday. {limit ? "Leave this empty to remove the limit." : "Local models never count."}</p>
    </SubmitForm>
  );
}

function Limits() {
  const [view, setView] = useState<UsageLimits | "error">();
  const [listed, setListed] = useState<readonly LimitTarget[] | null>(null);
  const bots = useWorld((world) => world.bots);
  useEffect(() => {
    let stale = false;
    Promise.all([client.load(), client.targets()]).then(
      ([loaded, targets]) => { if (!stale) { setView(loaded); setListed(targets); } },
      () => { if (!stale) setView("error"); },
    );
    return () => { stale = true; };
  }, []);
  if (view === undefined) return <Row label="Loading limits…" />;
  if (view === "error") return <Row label="Couldn’t load limits" note="Close Settings and open it again." />;

  const targets = listed ?? [
    ...bots.map(({ id, name }) => ({ kind: "bot" as const, id, name })),
    ...bots.flatMap(({ routines }) => routines.map(({ id, title }) => ({ kind: "routine" as const, id, name: title }))),
  ];
  const limitOf = ({ kind, id }: LimitTarget) => view.limits.find((limit) => limit.kind === kind && limit.id === id);
  const limited = targets.filter(limitOf);
  const open = targets.filter((target) => !limitOf(target));
  const edit = (target: LimitTarget) => {
    const save = async (tokens: number | null) => {
      const [first] = view.models;
      let next = await client.change({ kind: target.kind, id: target.id, tokens });
      setView(next);
      // The first limit starts with a local model, so that a Bot goes on. The user sees it here and can change it.
      if (mode.kind !== "home" && tokens !== null && !view.limits.length && next.model === null && first) next = await client.change({ model: first });
      setView(next);
    };
    openDialog({ className: "dialog-small", title: `Weekly limit for ${target.name}`, body: <LimitForm limit={limitOf(target)} save={save} /> });
  };
  const pickModel = (model: string | null) => void client.change({ model }).then(setView, (error: unknown) => toast(troubleOf(error)));
  const models = [...new Set([...(view.model ? [view.model] : []), ...view.models])];
  const missing = view.problem ? "Start Ollama to choose a free model on this computer." : "Install an Ollama model that can use tools to go on for free.";
  return (
    <>
      {limited.map((target) => (
        <Row key={`${target.kind}:${target.id}`} label={target.name} note={`${target.kind === "routine" ? "Routine · " : ""}${progressOf(limitOf(target)!)}`}>
          <button type="button" className="pill" aria-label={`Change the limit for ${target.name}`} onClick={() => edit(target)}>Change</button>
        </Row>
      ))}
      {mode.kind === "home" ? <Row label="At the limit" note={view.model ? `Continue with ${view.model} on Home.` : "Stop until the new week starts."} /> : <PickRow
        label="At the limit" name="limit-model" value={view.model} onPick={pickModel}
        note={models.length ? "A model on this computer is free, but slower and less capable." : missing}
        choices={[{ value: null, label: "Stop" }, ...models.map((model) => ({ value: model, label: `Use ${model}` }))]}
      />}
      <Row label="Limit a Bot or a routine" note={mode.kind === "home" ? "Limits apply across your Home devices. An active reply can go a little over." : "A reply that is already running can go a little over. Bots on a cloud computer have no limit."}>
        <button
          type="button" className="select" data-action="add-limit" aria-haspopup="menu" disabled={!open.length}
          onClick={(event) => openMenu(event.currentTarget, open.map((target) => ({ label: target.kind === "routine" ? `${target.name} (routine)` : target.name, run: () => edit(target) })), { side: "end", width: 240 })}
        >
          Add<Icon name="chevronDown" size={13} />
        </button>
      </Row>
    </>
  );
}

export const WeeklyLimits = () => <Section title="Weekly limits"><Limits /></Section>;
