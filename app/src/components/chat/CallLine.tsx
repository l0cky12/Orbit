import type { EventItem } from "../../core/types";
import { openCallReport } from "../dialogs/call-report";

interface CallLineProps {
  item: EventItem;
  callId: string;
  className: string;
  "data-gap": string;
  "data-key": string;
}

/** All that a finished call leaves in the chat. */
export const CallLine = ({ item, callId, ...frame }: CallLineProps) => (
  <div {...frame}>
    <span>{`${item.lead} · ${item.detail ?? ""}`}</span>
    <button className="pill is-quiet" data-action="open-call" aria-label={`Open the report of the call, ${item.detail ?? ""}`} onClick={() => openCallReport(callId, item.detail ?? "")}>
      Open
    </button>
  </div>
);
