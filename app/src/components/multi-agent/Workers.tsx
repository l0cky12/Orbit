import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { describeTool } from "../../native/events";
import { openMenu } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { fitComposer } from "../chat/fit-composer";
import { client, type Approval, type Subagent } from "./client";
import { refreshWorkers, shownWorkers, tell, usePolling, useTeam } from "./state";
import { VaultApproval, vaultFormOf, WaitingCardView } from "./WaitingCards";

const POLL_MS = 2_000;
const NONE: readonly Subagent[] = [];

const STATES = {
  running: { label: "Running", icon: null },
  completed: { label: "Done", icon: "check" },
  failed: { label: "Failed", icon: "close" },
  stopped: { label: "Stopped", icon: "stop" },
} as const;

const isWaiting = ({ approvals, cards }: Subagent) => approvals.length > 0 || !!cards?.length;
const stateOf = (worker: Subagent) =>
  worker.status === "running" && worker.approvals.length > 0 ? "Needs approval" : worker.cards?.length ? "Needs you" : STATES[worker.status].label;

function Approvals({ approvals, onChange }: { approvals: readonly Approval[]; onChange: () => Promise<void> }) {
  const [deciding, setDeciding] = useState<string | null>(null);
  const decide = (approval: Approval, allow: boolean) => {
    if (deciding !== null) return;
    setDeciding(approval.callId);
    client?.decide(approval.sessionId, approval.callId, allow).catch(tell).finally(() => {
      setDeciding(null);
      void onChange();
    });
  };
  return approvals.map((approval) => {
    const form = vaultFormOf(approval);
    if (form) return <VaultApproval approval={approval} form={form} onChange={onChange} key={approval.callId} />;
    return (
      <div className="worker-approval" key={approval.callId}>
        <p>{describeTool(approval.tool, approval.input).title}</p>
        {approval.reason && <small>{approval.reason}</small>}
        <div className="worker-actions">
          <button type="button" className="pill is-quiet" data-action="worker-deny" aria-disabled={deciding !== null} onClick={() => decide(approval, false)}>
            Deny
          </button>
          <button type="button" className="pill is-solid" data-action="worker-allow" aria-disabled={deciding !== null} onClick={() => decide(approval, true)}>
            Allow
          </button>
        </div>
      </div>
    );
  });
}

function WorkerCard({ id, onChange }: { id: string; onChange: () => Promise<void> }) {
  const worker = useTeam(({ room, workers }) => [...(room?.subagents ?? []), ...Object.values(workers).flat()].find((each) => each.id === id));
  const [stopping, setStopping] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  /* A button that goes away with its approval takes the focus, and then Escape would not reach the popover. */
  useEffect(() => {
    if (document.activeElement === document.body) card.current?.focus({ preventScroll: true });
  });
  if (!worker) return <p className="worker-result">This worker is no longer listed.</p>;
  const { status, title, activity, result, approvals, cards = [] } = worker;
  const stop = () => {
    if (stopping) return;
    setStopping(true);
    client?.stopSubagent(id).catch(tell).finally(() => {
      setStopping(false);
      void onChange();
    });
  };
  return (
    <div className="worker-card" data-status={status} ref={card} tabIndex={-1}>
      <h3>{title}</h3>
      <p className="worker-state">{stateOf(worker)}</p>
      {status === "running" ? (
        <>
          {activity && <p className="worker-result">{activity}</p>}
          <Approvals approvals={approvals} onChange={onChange} />
          <div className="worker-actions">
            <button type="button" className="pill is-quiet" data-action="worker-stop" aria-disabled={stopping} onClick={stop}>
              Stop
            </button>
          </div>
        </>
      ) : (
        (result || cards.length === 0) && <p className="worker-result">{result || "It left no result."}</p>
      )}
      {cards.map((card) => <WaitingCardView card={card} busy={status === "running"} onChange={onChange} key={card.callId} />)}
    </div>
  );
}

export function WorkerPills({ workers, onChange }: { workers: readonly Subagent[]; onChange: () => Promise<void> }) {
  useLayoutEffect(fitComposer);
  const shown = shownWorkers(workers, Date.now());
  if (shown.length === 0) return null;
  const open = (button: HTMLElement, { id, title }: Subagent) =>
    openMenu(button, [{ body: <WorkerCard id={id} onChange={onChange} /> }], {
      side: "above",
      className: "worker-menu",
      dialogLabel: `Worker ${title}`,
    });
  return (
    <ul className="workers" aria-label="Background workers">
      {shown.map((worker) => {
        const { id, title, status } = worker;
        const icon = worker.cards?.length ? "bell" : STATES[status].icon;
        return (
          <li key={id}>
            <button type="button" className="worker-pill" data-worker={id} data-status={status} aria-haspopup="dialog" onClick={({ currentTarget }) => open(currentTarget, worker)}>
              {icon ? <Icon name={icon} size={12} /> : <i className="live-dot" aria-hidden="true" />}
              <span className="worker-title">{title}</span>
              <small data-attention={isWaiting(worker) || undefined}>{stateOf(worker)}</small>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function BotWorkers({ botId }: { botId: string }) {
  const read = useCallback(() => refreshWorkers(botId), [botId]);
  usePolling(read, POLL_MS);
  const workers = useTeam((value) => value.workers[botId]) ?? NONE;
  return <WorkerPills workers={workers} onChange={read} />;
}

export const Workers = ({ botId }: { botId: string }) => (client ? <BotWorkers botId={botId} /> : null);
