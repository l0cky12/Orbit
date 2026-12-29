import type { Reminder } from "../../core/reminders";
import { plainText } from "../../core/text";
import type { Item } from "../../core/types";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { Icon } from "../Icon";
import { change, useReminders } from "./client";
import { openReminder } from "./Editor";

const due = { remind: "Reminder", reply: "Did you hear back?", goal: "Has this happened?", prepare: "Before your event", task: "Task due" };
const when = (at: number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const date = (text: string | null | undefined) => text?.includes("T") ? when(Date.parse(text)) : text ?? "No date";

function Comment({ botId, item, original }: { botId: string; item: Reminder; original: string }) {
  const { id, version, plan, notice, closed, suggestedDays } = item;
  const event = plan.kind === "prepare";
  const start = (item.due ?? 0) + plan.lead * 60000;
  const short = event && start <= Date.now() + 3600000;
  const delay = short ? 5 * 60000 : 3600000;
  const command = (kind: "stop" | "undo" | "done" | "delete" | "later" | "ack" | "check" | "decline") => () => {
    void change(botId, kind === "later" ? { id, version, kind, until: Date.now() + delay } : { id, version, kind }).catch((error: unknown) => toast(troubleOf(error)));
  };
  const edit = (days?: number[]) => openReminder({ botId, label: original, source: plan.source, item, ...(days && { days }) });
  const target = item.snooze ?? item.due;
  const heading = closed ? (closed === "done" ? item.proof ? "Google Tasks confirmed completion" : "Done" : "Stopped")
    : notice === "unavailable" ? "Couldn’t verify this item. Check your Google connection."
    : notice === "changed" ? `Date changed · ${date(item.previousDate)} → ${date(plan.date)}`
    : notice === "due" ? due[plan.kind]
    : plan.onlyChanges && !item.snooze ? "Watching for date changes"
    : target ? `Reminder · ${when(target)}` : "Watching for a due date";
  const unavailable = notice === "unavailable";
  return <div className="routine-suggestion private-reminder" role="group" aria-label="Private reminder">
    <Icon name="clock" size={17} />
    <div className="routine-suggestion-copy">
      <div role="status">
        <p>{heading}</p>
        {!unavailable && <p className="routine-suggestion-plan" dir="auto">{plan.owner !== "Me" && `${plan.owner} · `}{plan.label || original}</p>}
        {!closed && event && !unavailable && <p>Starts {when(plan.date ? Date.parse(plan.date) : plan.at)}</p>}
        {plan.repeat && !closed && <p>Repeats after completion</p>}
      </div>
      <div className="routine-suggestion-actions">
        {!closed && <>
          {notice === "changed" && <button className="pill" onClick={command("ack")}>Got it</button>}
          {!unavailable && <button className="pill" onClick={command("done")}>Done</button>}
          {notice && !unavailable && (!event || start > Date.now() + delay) &&
            <button className="pill is-quiet" onClick={command("later")}>{short ? "Later · 5 minutes" : plan.kind === "goal" || plan.kind === "reply" ? "Still waiting · 1 hour" : "Later · 1 hour"}</button>}
          {plan.link && <button className="pill is-quiet" onClick={command("check")}>Check now</button>}
          {!unavailable && <button className="pill is-quiet" onClick={() => edit()}>Edit</button>}
          <button className="pill is-quiet" onClick={command("stop")}>Stop tracking</button>
        </>}
        {item.undoUntil > Date.now() && <button className="pill" onClick={command("undo")}>Undo</button>}
        {(closed || unavailable) && <button className="pill is-quiet" onClick={command("delete")}>Delete</button>}
      </div>
      {!closed && suggestedDays && <>
        <p>You set this reminder on three days. Repeat it without a model call?</p>
        <div className="routine-suggestion-actions">
          <button className="pill" onClick={() => edit(suggestedDays)}>Choose days</button>
          <button className="pill is-quiet" onClick={command("decline")}>Don’t suggest again</button>
        </div>
      </>}
    </div>
  </div>;
}

export function useComments(botId: string, messages: readonly Item[]) {
  const { items, unavailable } = useReminders(botId);
  const beside = new Map<string, React.ReactNode[]>();
  const due = [];
  if (unavailable) due.push(<p key="unavailable" role="status">Couldn’t refresh private reminders. Retrying…</p>);
  for (const item of items) {
    const { source } = item.plan;
    const message = "message" in source ? messages.find((entry) => entry.kind === "text" && entry.id === "t" + source.message) : undefined;
    const original = "quote" in source ? source.quote : message ? plainText(message).slice(0, 2000) : "";
    const component = <Comment key={item.id} botId={botId} item={item} original={original} />;
    if ("message" in source) {
      const id = "t" + source.message;
      if (!message) continue;
      if (!item.notice && item.undoUntil <= Date.now()) {
        const row = beside.get(id) ?? [];
        row.push(component);
        beside.set(id, row);
        continue;
      }
    }
    due.push(component);
  }
  return { beside, due };
}
