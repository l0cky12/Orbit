import { useEffect, useMemo, useState } from "react";
import { decisionOwners, type Decision, type DecisionTarget, type DecisionView } from "../../core/decisions";
import { useStore } from "../../lib/store";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { decisionReminders } from "../../native/decision-reminders";
import { addEvents, emptyChat, type Chat } from "../../native/events";
import { focusComposer } from "../../ui/actions";
import { openDialog, toast } from "../../ui/overlay-state";
import { createPolled } from "../../ui/polled";
import { useWorld } from "../../ui/session";
import { DraftSendCard } from "../cards/draft-send/DraftSendCard";
import { VaultFormCard } from "../cards/vault-form/VaultFormCard";
import { ApprovalCard } from "../chat/cards";
import { Icon } from "../Icon";
import { QuestionCardView } from "../question-card/QuestionCardView";
import "./decisions.css";

const REFRESH_MS = 4_000;
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const identity = (item: Decision) => JSON.stringify([item.kind, item.source.sessionId, item.source.callId, item.kind === "draft" && item.source.draftId]);
const countLabel = (count: number) => count === 1 ? "1 pending decision" : `${count} pending decisions`;

function useOwners(view: DecisionView) {
  const bots = useWorld((world) => world.bots);
  return useMemo(() => decisionOwners(bots, view), [bots, view]);
}

function useCount() {
  const groups = useStore(decisionReminders.store, (state) => state.counts);
  return useOwners("reminder").count(groups);
}

function ageOf(at: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes < 1) return ago.format(0, "second");
  if (minutes < 60) return ago.format(-minutes, "minute");
  if (minutes < 1_440) return ago.format(-Math.floor(minutes / 60), "hour");
  return ago.format(-Math.floor(minutes / 1_440), "day");
}

function sourceReader(sessionId: string) {
  let chat = emptyChat;
  let after = 0;
  return async (): Promise<Chat> => {
    for (;;) {
      const events = await shell.decisionEvents(sessionId, after);
      const last = events.at(-1);
      if (!last || last.seq <= after) return chat;
      chat = addEvents(chat, events.filter(({ seq }) => seq > after));
      after = last.seq;
    }
  };
}

function EventCard({ decision, refresh }: { decision: Exclude<DecisionTarget, { kind: "draft" }>; refresh(): Promise<void> }) {
  const { sessionId, callId } = decision.source;
  const reader = useMemo(() => createPolled(sourceReader(sessionId), () => REFRESH_MS), [sessionId]);
  const chat = reader.useValue((value) => value);
  const trouble = reader.useTrouble();
  reader.usePolling();
  const [deciding, setDeciding] = useState(false);

  const reloadAfter = async (action: Promise<void>) => {
    try {
      await action;
    } finally {
      await Promise.all([reader.refresh(), refresh()]);
    }
  };

  if (trouble) return <p role="status">Source unavailable. Skydocked will try again.</p>;
  if (!chat) return <p role="status">Loading original card…</p>;

  if (decision.kind === "question") {
    const item = chat.items.find((candidate) => candidate.kind === "question" && candidate.card?.callId === callId);
    if (item?.kind === "question" && item.card) return (
      <QuestionCardView botId={sessionId} card={item.card} source={{
        busy: chat.turnId !== null,
        settle: (settlement) => reloadAfter(shell.settleQuestionCard({ id: sessionId, isRun: true, callId, settlement })),
      }} />
    );
  } else {
    const item = chat.items.find((candidate) => candidate.kind === "approval" && candidate.id === callId);
    if (item?.kind === "approval") {
      if (item.vaultForm) return (
        <VaultFormCard botId={sessionId} item={item} form={item.vaultForm} onAnswer={(values) => reloadAfter(shell.answerVaultForm({ conversation: sessionId, isRun: true, callId, values }))} />
      );
      return <ApprovalCard botId={sessionId} item={item.state === "open" && deciding ? { ...item, state: "processing" } : item} onDecide={(allow) => {
        if (deciding) return;
        setDeciding(true);
        void reloadAfter(shell.decideRun({ sessionId, callId, allow })).catch((error: unknown) => toast(troubleOf(error))).finally(() => setDeciding(false));
      }} />;
    }
  }
  return <p role="status">This card is closed.</p>;
}

export function OriginalDecisionCard({ decision, refresh }: { decision: DecisionTarget; refresh(): Promise<void> }) {
  return decision.kind === "draft"
    ? <DraftSendCard id={decision.source.draftId} fallback={<p role="status">Loading original draft…</p>} />
    : <EventCard decision={decision} refresh={refresh} />;
}

function Inbox({ view }: { view: DecisionView }) {
  const owners = useOwners(view);
  const inbox = useMemo(() => createPolled(shell.decisionInbox, () => REFRESH_MS), []);
  const decisions = inbox.useValue((value) => value)?.filter(owners.includes);
  const trouble = inbox.useTrouble();
  inbox.usePolling();
  const [selected, select] = useState<Decision | null>(null);
  const [checking, setChecking] = useState(false);
  const snoozed = useStore(decisionReminders.store, (state) => state.snoozed);
  useEffect(() => () => decisionReminders.refresh(), []);

  const review = async (item: Decision) => {
    setChecking(true);
    try {
      const latest = await shell.decisionInbox();
      inbox.show(latest);
      const current = latest.find((candidate) => identity(candidate) === identity(item));
      if (current && owners.includes(current)) select(current);
      else {
        decisionReminders.refresh();
        toast("This decision is no longer pending.");
      }
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      setChecking(false);
    }
  };

  if (selected && owners.includes(selected)) return (
    <div className="decision-inbox">
      <button className="pill is-quiet" onClick={() => { select(null); void inbox.refresh(); }}>Back to inbox</button>
      <p>{selected.bot.name}</p>
      <OriginalDecisionCard decision={selected} refresh={inbox.refresh} />
    </div>
  );

  return (
    <div className="decision-inbox">
      {trouble && <p role="status">{decisions ? "Decision list may be out of date. Skydocked will try again." : "Decision list unavailable. Skydocked will try again."}</p>}
      {!trouble && !decisions && <p role="status">Loading decisions…</p>}
      {!trouble && decisions?.length === 0 && <p role="status">No pending decisions</p>}
      {snoozed && <button className="pill is-quiet" onClick={decisionReminders.reset}>Show reminders again</button>}
      {decisions && decisions.length > 0 && (
        <ul>
          {decisions.map((decision) => (
            <li key={identity(decision)}>
              <button className="setting-card" disabled={checking} onClick={() => void review(decision)}>
                <strong>{decision.reason}</strong>
                <span>{decision.bot.name} · <time dateTime={decision.openedAt} title={new Date(decision.openedAt).toLocaleString()}>{ageOf(decision.openedAt)}</time></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function openInbox(view: DecisionView) {
  openDialog({ title: "Decision inbox", className: "dialog-decisions", body: <Inbox view={view} /> });
}

export function DecisionReminder() {
  const count = useCount();
  if (!count) return null;
  return (
    <div className="decision-reminder">
      <button onClick={() => openInbox("reminder")} data-action="review-decisions">
        <Icon name="shield" size={16} />
        <span>{countLabel(count)}</span>
      </button>
      <button aria-label="Snooze decisions for one hour" title="Snooze decisions for one hour" onClick={() => {
        decisionReminders.snooze();
        focusComposer();
        toast("Decision reminders snoozed for one hour.");
      }}>
        <Icon name="clock" size={16} />
      </button>
    </div>
  );
}

export function DecisionInboxButton({ compact = false }: { compact?: boolean }) {
  const count = useCount();
  return isNative && (
    <button className={compact ? "rail-button" : "round"} data-action="decision-inbox" aria-label={compact && count ? `Decision inbox, ${countLabel(count)}` : "Decision inbox"} title="Decision inbox" onClick={() => openInbox("inbox")}>
      <Icon name="shield" size={18} />
      {compact && count > 0 && <span className="unread-count">{count > 99 ? "99+" : count}</span>}
    </button>
  );
}
