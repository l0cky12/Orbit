import { evaluate } from "../../../core/triggers/filter";
import { samplesFor } from "../../../core/triggers/samples";
import type { EventLog, LoggedEvent } from "../../../core/triggers/types";
import type { TriggersClient } from "./client";

const MINUTE_MS = 60_000;
const POLLED_AGO_MS = 20_000;

const secret = () => `whsec_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))}`;

/** Simulated like the rest of the browser build: nothing arrives, so the log is the samples of the source, each one judged by the filter. */
export function sampleTriggers({ now = () => Date.now() } = {}): TriggersClient {
  const withSecret = new Set<string>();
  return {
    async log({ id, event }): Promise<EventLog> {
      const at = now();
      const samples = samplesFor(event.source);
      const events = samples.map((sample, index): LoggedEvent => {
        const verdict = evaluate(event.filter, sample);
        return {
          id: samples.length - index,
          source: event.source.kind,
          type: sample.type,
          payload: sample.payload,
          receivedAt: new Date(at - (index + 1) * 7 * MINUTE_MS).toISOString(),
          outcome: verdict.matched ? "matched" : "filtered",
          reason: verdict.matched ? "" : verdict.reason,
          sessionId: null,
        };
      });
      const hook = event.source.kind === "webhook" ? { url: `http://127.0.0.1:8787/hooks/${id}`, isPublic: false, hasSecret: withSecret.has(id) } : null;
      const poll = event.source.kind === "webhook" ? null : { checkedAt: new Date(at - POLLED_AGO_MS).toISOString(), problem: null };
      return { events, hook, poll };
    },
    async reviewSkipped() {},
    async rotateSecret(id) {
      withSecret.add(id);
      return secret();
    },
    async test({ source, filter }) {
      return samplesFor(source).map((sample) => {
        const verdict = evaluate(filter, sample);
        return { type: sample.type, receivedAt: null, matched: verdict.matched, reason: verdict.matched ? "" : verdict.reason, payload: sample.payload };
      });
    },
  };
}
