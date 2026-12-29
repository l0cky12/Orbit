import type { EventLog, EventRoutine, EventSchedule, TestResult } from "../../../core/triggers/types";
import { agentdCall } from "../../../native/agentd-call";
import { selectClient, shell } from "../../../native/bridge";
import { sampleTriggers } from "./sample";

export interface TriggersClient {
  /** Only the simulated client reads `event`, because it has no agentd to ask what the routine starts on. */
  log(routine: EventRoutine): Promise<EventLog>;
  reviewSkipped(routineId: string, through: number): Promise<void>;
  /** Creates the secret of a webhook or replaces it. The old one stops working at once, and the answer is the only time anybody sees the new one. */
  rotateSecret(routineId: string): Promise<string>;
  /** Starts no run and records no event. */
  test(event: EventSchedule, routineId?: string): Promise<readonly TestResult[]>;
}

const desktopTriggers: TriggersClient = {
  log: ({ id }) => shell.triggerEvents(id),
  reviewSkipped: shell.reviewSkipped,
  rotateSecret: shell.rotateHookSecret,
  test: shell.testTrigger,
};

export function agentdTriggers(send?: typeof fetch): TriggersClient {
  const call = agentdCall("", send);
  const routinePath = (id: string, part: string) => `/v1/routines/${encodeURIComponent(id)}/${part}`;
  return {
    log: ({ id }) => call("GET", routinePath(id, "events")),
    reviewSkipped: (id, through) => call("POST", routinePath(id, "review-skipped"), { through }),
    rotateSecret: async (id) => (await call<{ secret: string }>("POST", routinePath(id, "hook-secret"), {})).secret,
    test: async (event, routineId) =>
      (await call<{ results: TestResult[] }>("POST", "/v1/triggers/test", { schedule: event, ...(routineId !== undefined && { routineId }) })).results,
  };
}

export const triggers = selectClient<TriggersClient>(desktopTriggers, sampleTriggers, agentdTriggers);
