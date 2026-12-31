import { useState, type HTMLAttributes } from "react";
import { sharedLine } from "../../core/text";
import type { SharedFact } from "../../core/types";
import { isNative, shell, troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";

/** Says that a Bot shared a fact, and takes it back. */
export function SharedLine({ shared, botId, ...frame }: { shared: SharedFact; botId: string } & HTMLAttributes<HTMLDivElement>) {
  const [state, setState] = useState<"shared" | "busy" | "undone">("shared");
  const undo = async () => {
    setState("busy");
    try {
      if (isNative) await shell.undoShare(botId, shared.callId);
      setState("undone");
      toast(shared.replaced === undefined ? "Only this Bot has the fact now" : "Only this Bot has the fact now. The earlier one is back.");
    } catch (error) {
      setState("shared");
      toast(troubleOf(error));
    }
  };
  return (
    <div {...frame}>
      <span>{state === "undone" ? `Not shared any more: ${shared.text}` : sharedLine(shared)}</span>
      {state !== "undone" && <button data-action="undo-share" disabled={state === "busy"} onClick={() => void undo()}>Undo</button>}
    </div>
  );
}
