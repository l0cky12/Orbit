import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { activityOf, gapIn, matching, runsToRead, type ApprovalOutcome, type Entry, type Shown } from "../../core/activity";
import { runsOf } from "../../core/routines";
import { clock, hasChatCard, timeLabel } from "../../core/text";
import type { Bot, Routine } from "../../core/types";
import { native, useWorld, view } from "../../ui/session";
import { ToolSteps } from "../chat/cards";
import { jumpToMessage } from "../dialogs/palette-jump";
import { Icon } from "../Icon";
import { openRoutines } from "../routines/Routines";
import { describe, placeOf, textOf } from "./activity-text";
import { Section } from "./Section";

const PAGE = 6;

interface Look {
  readonly shown: Shown;
  readonly query: string;
  readonly limit: number;
}
const UNFILTERED: Look = { shown: { kind: "all" }, query: "", limit: PAGE };

const KINDS: readonly { readonly label: string; readonly shown: Shown }[] = [
  { label: "All", shown: { kind: "all" } },
  { label: "Approvals", shown: { kind: "approval", outcome: null } },
  { label: "Tool calls", shown: { kind: "tool" } },
  { label: "Routine runs", shown: { kind: "run" } },
];

const OUTCOMES: readonly { readonly label: string; readonly outcome: ApprovalOutcome }[] = [
  { label: "Allowed", outcome: "allowed" },
  { label: "Denied", outcome: "denied" },
  { label: "Stopped", outcome: "stopped" },
  { label: "Waiting", outcome: "waiting" },
];

const GAPS = {
  loading: { empty: "Loading activity", filtered: "Looking through activity" },
  offline: {
    empty: "Skydocked is not connected, so it can't show this activity yet.",
    filtered: "Skydocked is not connected, so some activity is missing",
  },
};

function Row({ bot, entry, onFocusLost, brief = false }: { bot: Bot; entry: Entry; onFocusLost: () => void; brief?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const { icon, title, outcome } = describe(entry);
  const { at, routine } = entry;
  const inline = entry.kind !== "run" && !routine && !hasChatCard(entry.item);
  const when = at === undefined ? [] : [timeLabel({ label: clock(at), at })];
  const show = (row: HTMLElement) => {
    if (inline) {
      setExpanded(!expanded);
      return;
    }
    if (routine) {
      openRoutines(bot.id, routine.id, entry.source, () => {
        if (!row.isConnected) onFocusLost();
      });
      return;
    }
    // Release the chat from inert before focusing its message.
    flushSync(() => view.set({ drawer: null }));
    jumpToMessage(entry.id)?.focus({ preventScroll: true });
  };
  return (
    <li>
      <button className="log-entry" data-action="open-activity" data-entry={entry.kind} aria-expanded={inline ? expanded : undefined} onClick={({ currentTarget }) => show(currentTarget)}>
        <Icon name={icon} size={16} />
        <span>
          <b title={title}>{title}</b>
          <small>{outcome}</small>
          {entry.kind === "tool" && entry.item.policyReason && <small>{entry.item.policyReason}</small>}
          {!brief && <small>{[placeOf(entry), ...when].join(" · ")}</small>}
        </span>
        {brief && <Icon name="chevronRight" size={15} />}
        {inline && <Icon name={expanded ? "chevronUp" : "chevronDown"} size={14} />}
      </button>
      {inline && expanded && (entry.kind === "tool" ? <ToolSteps steps={entry.item.steps} /> : <p className="log-rule">Allowed by a rule</p>)}
    </li>
  );
}

function Chips({ shown, onShow }: { shown: Shown; onShow: (next: Shown) => void }) {
  return (
    <>
      <div className="filters log-filters" role="group" aria-label="Kind of activity">
        {KINDS.map(({ label, shown: next }) => (
          <button
            key={next.kind}
            className="filter"
            data-action="activity-kind"
            data-filter={next.kind}
            aria-pressed={next.kind === shown.kind}
            onClick={() => onShow(next)}
          >
            {label}
          </button>
        ))}
      </div>
      {shown.kind === "approval" && (
        <div className="filters log-filters" role="group" aria-label="Approval outcome">
          {OUTCOMES.map(({ label, outcome }) => (
            <button
              key={outcome}
              className="filter"
              data-action="activity-outcome"
              data-filter={outcome}
              aria-pressed={outcome === shown.outcome}
              onClick={() => onShow({ kind: "approval", outcome: outcome === shown.outcome ? null : outcome })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

export function ActivityLog({ bot }: { bot: Bot }) {
  const [open, setOpen] = useState(false);
  return (
    <Section
      id="activity-log"
      data-key="activity-log"
      title="Activity log"
      aside={<button data-action="toggle-activity" aria-label={open ? "Hide activity log" : "Show activity log"} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"}</button>}
    >
      {open && <LogEntries bot={bot} />}
    </Section>
  );
}

function LogEntries({ bot }: { bot: Bot }) {
  const world = useWorld((current) => current);
  const [{ shown, query, limit }, setLook] = useState(UNFILTERED);
  const search = useRef<HTMLInputElement>(null);

  const entries = activityOf(bot, world);
  const matches = matching(entries, shown, query, textOf);
  const rows = matches.slice(0, limit);
  const unread = native && shown.kind !== "run" ? runsToRead(bot, world, matches[limit]?.at) : [];
  useEffect(() => {
    for (const { id } of unread.slice(0, PAGE)) native?.openRun(id);
  });

  const change = (next: Partial<Look>) => setLook((look) => ({ ...look, limit: PAGE, ...next }));
  const clear = (next: Partial<Look>) => {
    change(next);
    search.current?.focus();
  };

  const sources = shown.kind === "run" ? [] : [bot, ...unread];
  const gap = sources.map(({ id }) => gapIn(world.conversations[id])).find((each) => each !== null);
  const isFiltered = shown.kind !== "all" || query.trim() !== "";
  const found = rows.length === 0
    ? "Nothing matches these filters"
    : `Showing ${rows.length} ${rows.length === 1 ? "entry" : "entries"}`;

  if (!entries.length) {
    return <p className="log-none">{gap ? GAPS[gap].empty : "No activity yet. Routine runs, tool calls and approvals will show here."}</p>;
  }
  return (
    <>
      <label className="library-search">
        <Icon name="search" size={16} />
        <input
          ref={search}
          data-input="activity"
          placeholder="Search"
          aria-label="Search the activity log"
          value={query}
          onChange={({ target }) => change({ query: target.value })}
        />
        <button data-action="activity-clear-search" aria-label="Clear search" hidden={!query} onClick={() => clear({ query: "" })}>
          <Icon name="close" size={16} />
        </button>
      </label>
      <Chips shown={shown} onShow={(next) => change({ shown: next })} />
      <div className="log-summary">
        <p role="status">{isFiltered && (gap ? GAPS[gap].filtered : found)}</p>
        {isFiltered && (
          <button data-action="activity-clear" onClick={() => clear(UNFILTERED)}>
            Clear filters
          </button>
        )}
      </div>
      {rows.length > 0 && (
        <div className="panel-card log-card">
          <ol className="log">
            {rows.map((entry) => (
              <Row
                key={`${entry.kind} ${entry.source} ${entry.id}`}
                bot={bot}
                entry={entry}
                onFocusLost={() => search.current?.focus()}
              />
            ))}
          </ol>
          {matches.length > limit && (
            <button className="show-more" data-action="activity-more" onClick={() => change({ limit: limit + PAGE })}>
              Show more
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function Pending({ bot }: { bot: Bot }) {
  const world = useWorld((state) => state);
  // Only the expanded log needs the full, sorted history.
  const waiting: Entry[] = [];
  const collect = (source: string, routine?: Routine) => {
    const chat = world.conversations[source];
    if (chat?.phase !== "ready") return;
    for (const item of chat.items) {
      if (item.kind === "approval" && item.state === "open") {
        waiting.push({ kind: "approval", id: item.id, source, item, ...(routine && { routine }) });
      }
    }
  };
  collect(bot.id);
  for (const routine of bot.routines) {
    for (const run of runsOf(world.runs, routine.id)) collect(run.id, routine);
  }
  if (!waiting.length) {
    if (bot.tasks.length) return null;
    const status = world.status[bot.id];
    if (!status) return <p className="idle">No active tasks</p>;
    const chat = world.conversations[bot.id];
    const tool = chat?.phase === "ready" && chat.items.findLast((item) => item.kind === "tool" && item.state === "running");
    const title = tool && tool.kind === "tool" ? tool.title : status.label;
    return (
      <Section id="tasks" title="Working on">
        <div className="task panel-card">
          <b>{title}</b>
          {title !== status.label && <small>{status.label}</small>}
        </div>
      </Section>
    );
  }
  return (
    <ul className="log panel-card pending">
      {waiting.map((entry) => (
        <Row key={JSON.stringify([entry.source, entry.id])} bot={bot} entry={entry} brief onFocusLost={() => document.getElementById("tab-activity")?.focus()} />
      ))}
    </ul>
  );
}
