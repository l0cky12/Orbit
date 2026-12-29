import { useCallback, useEffect } from "react";
import { shell } from "../../native/bridge";
import { openDialog } from "../../ui/overlay-state";
import { markdown } from "../markdown";
import { useAnswer } from "./voice-state";

const LOOKS_AGAIN_MS = 1_500;

function CallReport({ callId }: { callId: string }) {
  const { value, trouble, askAgain } = useAnswer(useCallback(() => shell.callReport(callId), [callId]));
  const isMissing = value !== null && value.state !== "ready";
  useEffect(() => {
    if (!isMissing) return;
    const timer = setTimeout(askAgain, LOOKS_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [askAgain, isMissing, value]);
  if (value?.state === "ready") return <div dangerouslySetInnerHTML={{ __html: markdown(value.text, { controls: false }) }} />;
  if (value?.state === "failed") {
    return <p role="status">The report is not written yet. The bot still remembers the call, and Skydocked keeps trying. {value.reason}</p>;
  }
  return <p role="status">{trouble ?? "Writing the report…"}</p>;
}

export const openCallReport = (callId: string, length: string) =>
  openDialog({ className: "dialog-call-report", title: `Call · ${length}`, body: <div className="call-report scrolls"><CallReport callId={callId} /></div> });
