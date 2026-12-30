import type { EventItem } from "../../core/types";
import { native } from "../../ui/session";
import { openCallReport } from "../dialogs/call-report";

interface CallLineProps {
  item: EventItem;
  callId: string;
  botId: string;
  className: string;
  "data-gap": string;
  "data-key": string;
}

/** What a finished call leaves in the chat, next to the answer to what was still open. */
export const CallLine = ({ item, callId, botId, ...frame }: CallLineProps) => (
  <div {...frame}>
    <span>{`${item.lead} · ${item.detail ?? ""}${item.working ? " · Still working on it" : ""}`}</span>
    {item.working ? (
      <button className="pill is-quiet" data-action="stop-call-task" aria-label="Stop the work from this call" onClick={() => native?.stopForMessage(botId, item.id)?.()}>
        Stop
      </button>
    ) : <button className="pill is-quiet" data-action="open-call" aria-label={`Open the report of the call, ${item.detail ?? ""}`} onClick={() => openCallReport(callId, item.detail ?? "")}>
      Open
    </button>}
  </div>
);
