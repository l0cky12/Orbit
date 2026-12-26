import type { EventLog, EventRoutine, EventSchedule, TestResult } from "../../../core/triggers/types";
import { isNative, shell } from "../../../native/bridge";
import { isSimulated } from "../../connectors/client";
import { sampleTriggers } from "./sample";

export interface TriggersClient {
  /** Only the simulated client reads `event`, because it has no agentd to ask what the routine starts on. */
  log(routine: EventRoutine): Promise<EventLog>;
  /** Creates the secret of a webhook or replaces it. The old one stops working at once, and the answer is the only time anybody sees the new one. */
  rotateSecret(routineId: string): Promise<string>;
  /** Starts no run and records no event. */
  test(event: EventSchedule, routineId?: string): Promise<readonly TestResult[]>;
}

const desktopTriggers: TriggersClient = {
  log: ({ id }) => shell.triggerEvents(id),
  rotateSecret: shell.rotateHookSecret,
  test: shell.testTrigger,
};

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function agentdTriggers(send: typeof fetch = (...request) => fetch(...request)): TriggersClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(path, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) throw new Error(answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`);
    return answer;
  }
  const routinePath = (id: string, part: string) => `/v1/routines/${encodeURIComponent(id)}/${part}`;
  return {
    log: ({ id }) => call("GET", routinePath(id, "events")),
    rotateSecret: async (id) => (await call<{ secret: string }>("POST", routinePath(id, "hook-secret"), {})).secret,
    test: async (event, routineId) =>
      (await call<{ results: TestResult[] }>("POST", "/v1/triggers/test", { schedule: event, ...(routineId !== undefined && { routineId }) })).results,
  };
}

function chooseTriggers(): TriggersClient {
  if (isNative) return desktopTriggers;
  return isSimulated ? sampleTriggers() : agentdTriggers();
}

export const triggers = chooseTriggers();
