import { useEffect, useState } from "react";
import { activityOf, runsToRead, type Entry } from "../../core/activity";
import { clock, timeLabel } from "../../core/text";
import type { ApprovalItem, Bot, ToolItem } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { native, useWorld, view } from "../../ui/session";
import { jumpToMessage } from "../dialogs/palette-jump";
import { Icon } from "../Icon";
import { outcomeLabels } from "../routines/outcome-labels";
import { openRoutines } from "../routines/Routines";
import { Section } from "./Section";

const PAGE = 6;

const approvalLabels: Readonly<Record<ApprovalItem["state"], string>> = {
  open: outcomeLabels.waiting_approval,
  processing: "Sending your answer",
  allowed: "Allowed",
  denied: "Denied",
  stopped: "Stopped",
};

const toolOutcome = ({ state, steps, took }: ToolItem) =>
  state === "done" ? (took ?? "Done") : steps.some(({ active }) => active) ? "Running" : "Waiting";

function describe(entry: Entry): { icon: IconName; title: string; outcome: string } {
  switch (entry.kind) {
    case "run":
      return { icon: "clock", title: entry.routine.title, outcome: outcomeLabels[entry.run.outcome] };
    case "tool":
      return { icon: entry.item.app, title: entry.item.title, outcome: toolOutcome(entry.item) };
    case "approval":
      return { icon: "shield", title: entry.item.title, outcome: approvalLabels[entry.item.state] };
  }
}

const placeOf = (entry: Entry) =>
  entry.kind === "run" ? "Routine run" : entry.routine ? `In ${entry.routine.title}` : "In chat";

function Row({ bot, entry }: { bot: Bot; entry: Entry }) {
  const { icon, title, outcome } = describe(entry);
  const { at, routine } = entry;
  const when = at === undefined ? [] : [timeLabel({ label: clock(at), at })];
  const show = () => {
    if (routine) {
      openRoutines(bot.id, routine.id, entry.source);
      return;
    }
    view.set({ drawer: null });
    jumpToMessage(entry.id)?.focus({ preventScroll: true });
  };
  return (
    <li>
      <button className="log-entry" data-action="open-activity" data-entry={entry.kind} onClick={show}>
        <Icon name={icon} size={16} />
        <span>
          <b title={title}>{title}</b>
          <small>{outcome}</small>
          <small>{[placeOf(entry), ...when].join(" · ")}</small>
        </span>
      </button>
    </li>
  );
}

export function ActivityLog({ bot }: { bot: Bot }) {
  const world = useWorld((current) => current);
  const [limit, setLimit] = useState(PAGE);
  const entries = activityOf(bot, world);
  useEffect(() => {
    for (const { id } of runsToRead(bot, world.runs, limit)) native?.openRun(id);
  });
  return (
    <Section id="activity-log" data-key="activity-log" title="Activity log">
      {entries.length > 0 ? (
        <div className="panel-card log-card">
          <ol className="log">
            {entries.slice(0, limit).map((entry) => (
              <Row key={`${entry.kind} ${entry.source} ${entry.id}`} bot={bot} entry={entry} />
            ))}
          </ol>
          {entries.length > limit && (
            <button className="show-more" data-action="activity-more" onClick={() => setLimit(limit + PAGE)}>
              Show more
            </button>
          )}
        </div>
      ) : (
        <p className="log-none">Routine runs, tool calls and approvals will show here.</p>
      )}
    </Section>
  );
}
