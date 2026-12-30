import type { Selection } from "./providers/types";

export interface DesktopRequest {
  id: string;
  botId: string;
  text: string;
  selection?: Selection;
  sessionId?: string;
  phase: "driver" | "checking" | "ready" | "running";
}

interface Checks {
  current(): boolean;
  prepare(): Promise<{ selection: Selection; sessionId: string }>;
  start(selection: Selection, sessionId: string): Promise<string>;
  finish(message: string): void;
  show(request: DesktopRequest | null): void;
  error(reason: unknown): string;
}

/** Only approve() can cross the native boundary, synchronously from a fresh button click.
 * Neither re-rendering a restored draft nor resolving a provider lookup can do so. */
export function desktopRequest(initial: DesktopRequest, checks: Checks) {
  let request: DesktopRequest | null = initial;
  const show = (next: DesktopRequest | null) => checks.show(request = next);
  function finish(message: string) {
    if (!request) return;
    show(null);
    checks.finish(message);
  }
  async function prepare() {
    if (request !== initial) return;
    show({ ...initial, phase: "checking" });
    try {
      const binding = await checks.prepare();
      if (!request) return;
      if (!checks.current()) return finish("The chat, draft or model changed. Nothing started.");
      show({ ...initial, ...binding, phase: "ready" });
    } catch (error) {
      finish(checks.error(error));
    }
  }
  return {
    begin: () => initial.phase === "driver" ? show(initial) : prepare(),
    prepare,
    cancel: () => {
      if (request?.phase !== "running") finish("Computer Use canceled before sharing. Your draft is unchanged.");
    },
    async approve() {
      if (request?.phase !== "ready" || !request.selection || !request.sessionId) return;
      if (!checks.current()) return finish("The chat, draft or model changed. Nothing started.");
      const { selection, sessionId } = request;
      show({ ...request, phase: "running" });
      try {
        finish(await checks.start(selection, sessionId));
      } catch (error) {
        finish(checks.error(error));
      }
    },
  };
}
