import type { DesktopRoute } from "./desktop-intent";
import type { Selection } from "./providers/types";

export interface DesktopRequest {
  id: string;
  botId: string;
  text: string;
  route: Extract<DesktopRoute, { kind: "desktop" | "driver" }>;
  selection?: Selection;
  sessionId?: string;
  phase: "driver" | "checking" | "running";
  /** What the bot does now, such as "Typing in Inbox - Firefox". */
  step?: string;
}

interface Checks {
  current(): boolean;
  prepare(): Promise<{ selection: Selection; sessionId: string }>;
  start(selection: Selection, sessionId: string): Promise<string>;
  finish(message: string): void;
  show(request: DesktopRequest | null): void;
  error(reason: unknown): string;
}

/** After consent, the task starts once the checks pass. It starts at most once,
 * and not after the chat, draft or model changed. */
export function desktopRequest(initial: DesktopRequest, checks: Checks) {
  let request: DesktopRequest | null = initial;
  const show = (next: DesktopRequest | null) => checks.show(request = next);
  function finish(message: string) {
    if (!request) return;
    show(null);
    checks.finish(message);
  }
  async function run() {
    if (request !== initial) return;
    show({ ...initial, phase: "checking" });
    try {
      const binding = await checks.prepare();
      if (!request) return;
      if (!checks.current()) return finish("The chat, draft or model changed. Nothing started.");
      show({ ...initial, ...binding, phase: "running" });
      finish(await checks.start(binding.selection, binding.sessionId));
    } catch (error) {
      finish(checks.error(error));
    }
  }
  return {
    begin: () => initial.phase === "driver" ? show(initial) : run(),
    run,
    cancel: () => {
      if (request?.phase !== "running") finish("Computer Use canceled before it started. Your draft is unchanged.");
    },
  };
}
