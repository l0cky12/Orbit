import { useCallback, useEffect, useState } from "react";
import type { GoalActivity, GoalReference, GoalSource } from "./model";
import type { AgentEvent } from "../../core/agent-event";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { addEvents, emptyChat } from "../../native/events";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { useTheme, useWorld } from "../../ui/session";
import { Content } from "../chat/Messages";
import { OriginalDecisionCard } from "../decisions/DecisionInbox";
import { Icon } from "../Icon";
import { Field, textIn } from "../dialogs/form";
import { PageFrame } from "../pages/PageFrame";
import { openRoutines } from "../routines/Routines";
import { goals } from "./client";
import "./goals.css";

const POLL_MS = 4_000;
const LABEL = { check: "Check", handoff: "Bot handoff", evidence: "Evidence", decision: "Decision" };

function useRead<T>(load: () => Promise<T>, interval = 0) {
  const [state, setState] = useState<{ value?: T; error?: string }>({});
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((current) => current + 1), []);
  useEffect(() => {
    let current = true;
    let pending = false;
    const read = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await load();
        if (current) setState({ value });
      } catch (error) {
        if (current) setState((before) => ({ ...before, error: troubleOf(error) }));
      } finally {
        pending = false;
      }
    };
    void read();
    const timer = interval ? setInterval(() => document.visibilityState === "visible" && void read(), interval) : undefined;
    if (interval) window.addEventListener("focus", read);
    return () => {
      current = false;
      clearInterval(timer);
      window.removeEventListener("focus", read);
    };
  }, [load, version, interval]);
  return { ...state, reload };
}

function PageEvidence({ id, version }: { id: string; version: number }) {
  const theme = useTheme();
  const { value, error, reload } = useRead(useCallback(() => shell.openPage(id, version, theme), [id, version, theme]));
  if (error) return <p role="alert">{error} <button onClick={reload}>Try again</button></p>;
  return value ? <div className="goal-page"><p>Version {value.version}{value.version < value.latest && ` of ${value.latest}`}</p><PageFrame page={value} /></div> : <p>Opening Page…</p>;
}

async function sourceHistory(sessionId: string, turnId: string | null) {
  let chat = emptyChat;
  let after = 0;
  for (;;) {
    const events = await shell.decisionEvents(sessionId, after);
    const isTurn = (event: AgentEvent & { turnId?: string }) => event.turnId === turnId;
    if (!events.length) return chat;
    chat = addEvents(chat, turnId ? events.filter(isTurn) : events);
    const last = events.at(-1);
    if (!last || last.seq <= after) return chat;
    after = last.seq;
    if (turnId && events.some((event) => event.kind === "turn_ended" && isTurn(event))) return chat;
  }
}

function SourceHistory({ sessionId, turnId }: { sessionId: string; turnId: string | null }) {
  const { value, error, reload } = useRead(useCallback(() => sourceHistory(sessionId, turnId), [sessionId, turnId]));
  if (error) return <p role="alert">{error} <button onClick={reload}>Try again</button></p>;
  if (!value) return <p>Opening source…</p>;
  const messages = value.items.filter((item) => item.kind === "text");
  return messages.length ? <div className="goal-source">{messages.map((item) => <div className="msg" key={item.id} data-from={item.from}><Content item={item} botId={sessionId} /></div>)}</div>
    : <p>There are no readable messages in this source.</p>;
}

function Activity({ entry, onOpen }: { entry: GoalActivity; onOpen: (reference: GoalReference) => void }) {
  return <>
    <button className="link-button" onClick={() => onOpen(entry.reference)}>{entry.title}</button>
    {entry.reference.kind === "page" && entry.reference.stale && <small> Newer version available</small>}
  </>;
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const { value, error, reload } = useRead(useCallback(() => goals.read(id), [id]), POLL_MS);
  const [opened, setOpened] = useState<GoalReference | null>(null);
  const [closing, setClosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const bots = useWorld((world) => world.bots);
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem("");
    try {
      await work();
      setClosing(false);
      reload();
    } catch (error) {
      setProblem(troubleOf(error));
    } finally {
      setBusy(false);
    }
  };
  const back = () => {
    setOpened(null);
    reload();
  };
  if (opened) return <section className="goal-content">
    <button className="pill" onClick={back}>Back to goal</button>
    {opened.kind === "page" ? <PageEvidence id={opened.id} version={opened.version} />
      : opened.kind === "session" ? <SourceHistory sessionId={opened.sessionId} turnId={opened.turnId} />
      : <OriginalDecisionCard decision={opened} refresh={async () => reload()} />}
  </section>;
  if (!value) return <section className="goal-content"><button className="pill" onClick={onBack}>All goals</button>{error ? <p role="alert">{error} <button onClick={reload}>Try again</button></p> : <p>Opening goal…</p>}</section>;
  const { goal, sourceTitle, schedule, lastChange, evidence, timeline, pending, suggestion } = value;
  const routineBot = bots.find((bot) => bot.routines.some((routine) => routine.id === goal.source.id));
  const openRoutine = () => {
    if (routineBot) openRoutines(routineBot.id, goal.source.id);
  };
  return <section className="goal-content">
    <button className="pill" onClick={onBack}>All goals</button>
    <h3>{goal.outcome}</h3>
    {(problem || error) && <p role="alert">{problem || `Showing the last loaded goal. ${error}`}</p>}
    {goal.closedAt && <p>Closed</p>}
    <dl>
      <dt>Owner</dt><dd>{goal.owner === "local" ? "This Skydocked profile" : "This Skydocked Home account"}</dd>
      <dt>Source</dt><dd>{sourceTitle === null ? goal.source.kind === "routine" ? "The original routine and its run history are unavailable." : "The original chat is unavailable on this profile."
        : goal.source.kind === "chat" ? <button className="link-button" onClick={() => setOpened({ kind: "session", sessionId: goal.source.id, turnId: null })}>{sourceTitle || "Chat"}</button>
        : routineBot ? <button className="link-button" onClick={openRoutine}>{sourceTitle}</button> : sourceTitle}</dd>
      <dt>Accepted next step</dt><dd>{goal.nextStep}</dd>
      <dt>Next check</dt><dd>{goal.trigger}{schedule?.paused ? " · Schedule paused" : ""}{schedule?.nextRunAt ? ` · ${new Date(schedule.nextRunAt).toLocaleString()}` : ""}</dd>
    </dl>
    <h4>Last meaningful change</h4>
    {lastChange ? <Activity entry={lastChange} onOpen={setOpened} /> : <p>No change recorded yet.</p>}
    {evidence && evidence.id !== lastChange?.id && <p>Latest evidence <Activity entry={evidence} onOpen={setOpened} /></p>}
    <h4>Pending decisions</h4>
    {pending.length ? <ul>{pending.map((entry) => <li key={entry.id}><Activity entry={entry} onOpen={setOpened} /></li>)}</ul> : <p>Nothing waiting for a decision.</p>}
    {suggestion && <section>
      <h4>Suggested next step</h4>
      <p>{suggestion.action}. {suggestion.reason}</p>
      <p>Source <Activity entry={suggestion.source} onOpen={setOpened} /></p>
    </section>}
    <h4>Timeline</h4>
    {value.unavailableSources > 0 && sourceTitle !== null && <p>Some original conversations are unavailable.</p>}
    {timeline.length ? <ol>{timeline.map((entry) => <li key={entry.id}>
      <small>{LABEL[entry.kind]} · <time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time></small>
      <Activity entry={entry} onOpen={setOpened} />
    </li>)}</ol> : <p>No activity recorded yet.</p>}
    {goal.closedAt === null && (closing ? <div className="goal-actions">
      <button className="pill" disabled={busy} onClick={() => setClosing(false)}>Cancel</button>
      <button className="pill" disabled={busy} onClick={() => void act(() => goals.close(id, false))}>{schedule && !schedule.paused ? "Close and keep schedule" : "Confirm close"}</button>
      {schedule && !schedule.paused && <button className="pill" disabled={busy} onClick={() => void act(() => goals.close(id, true))}>Close and pause schedule</button>}
    </div> : <button className="pill" disabled={busy} onClick={() => setClosing(true)}>Close goal</button>)}
  </section>;
}

type EntryPoint = GoalSource | { botId: string };

function GoalList({ entry }: { entry: EntryPoint | undefined }) {
  const [id, setId] = useState<string>();
  const [tracking, setTracking] = useState(!!entry);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const { value, error, reload } = useRead(goals.list);
  const source = useRead(useCallback(async () => entry && ("botId" in entry ? { kind: "chat" as const, id: await goals.chat(entry.botId) } : entry), [entry]));
  const tracked = source.value && value?.find((goal) => goal.closedAt === null && goal.source.kind === source.value?.kind && goal.source.id === source.value?.id);
  if (id) return <Detail key={id} id={id} onBack={() => { setId(undefined); setTracking(false); reload(); }} />;
  const form = tracking && !tracked ? source.value : undefined;
  return <section className="goal-content">
    {(problem || source.error || error) && <p role="alert">{problem || source.error || error}</p>}
    {tracking && tracked && <button className="pill is-solid" onClick={() => setId(tracked.id)}>Open tracked goal</button>}
    {form && <form onSubmit={(event) => {
      event.preventDefault();
      if (busy) return;
      const given = new FormData(event.currentTarget);
      setBusy(true);
      setProblem("");
      void goals.create({ source: form, outcome: textIn(given, "outcome"), nextStep: textIn(given, "nextStep"), trigger: textIn(given, "trigger") }).then(
        (goal) => setId(goal.id), (error: unknown) => setProblem(troubleOf(error)),
      ).finally(() => setBusy(false));
    }}>
      <h3>Track this {form.kind}</h3>
      <Field name="outcome" label="Intended outcome" required maxLength={500} />
      <Field name="nextStep" label="Accepted next step" required maxLength={500} />
      <Field name="trigger" label="What triggers the next check?" required maxLength={500} />
      <button className="pill is-solid" type="submit" disabled={busy || !value}>Track goal</button>
    </form>}
    <h3>Tracked goals</h3>
    {value?.length ? <ul>{value.map((goal) => <li key={goal.id}>
      <button className="link-button" onClick={() => setId(goal.id)}>{goal.outcome}</button>{goal.closedAt && <small> · Closed</small>}
    </li>)}</ul> : value ? <p>No tracked goals yet.</p> : !error && <p>Loading goals…</p>}
    {error && <button className="pill" onClick={reload}>Try again</button>}
    <button className="pill" onClick={closeDialog}>Done</button>
  </section>;
}

const openGoals = (entry?: EntryPoint) =>
  openDialog({ className: "dialog-wide dialog-goals", title: "Goals", body: <GoalList entry={entry} /> });

export function GoalsButton({ entry, label, compact }: { entry?: EntryPoint; label: string; compact?: boolean }) {
  if (!isNative) return null;
  if (entry && "botId" in entry) return (
    <button className="pill track-goal" aria-label={label} title={label} onClick={() => openGoals(entry)}>
      <Icon name="star" size={16} />
      <span>{label}</span>
    </button>
  );
  return entry ? <button className="pill" onClick={() => openGoals(entry)}>{label}</button>
    : <button className={compact ? "rail-button" : "round"} data-action="open-goals" aria-label={label} title={label} onClick={() => openGoals()}><Icon name="star" size={18} /></button>;
}
