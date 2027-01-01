import { invoke, isTauri } from "@tauri-apps/api/core";
import { params } from "../ui/params";

/*
 * What the window tells the log of the desktop app. The shell checks each line against its own list of messages and fields,
 * and hides every word that is not technical. Nothing here goes to a server.
 */

type Fields = Readonly<Partial<{
  attempt: string; step: string; kind: string; mode: string; engine: string; error: string; type: string; at: readonly string[]; ms: number;
}>>;
type Message = "window error" | "a request of the window failed" | "a request of the window ended" | "voice call step";

/** Names the account of this page, so a command that arrives after a switch cannot reach the next account. */
export const forAccount = (headers?: Record<string, string>) => ({ headers: { ...headers, "x-skydocked-account": params.account } });

/** A line that cannot be written is not worth an error of its own. */
export function logLine(level: "info" | "error" | "debug", message: Message, fields: Fields): void {
  if (isTauri()) void invoke("log_event", { event: { level, message, fields } }, forAccount()).catch(() => {});
}

const PLACE = /([\w.-]+\.(?:js|html)(?:\?[^\s:)]*)?):(\d+):(\d+)/g;

export function describe(error: unknown): Fields {
  const text = typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);
  if (!(error instanceof Error)) return { error: text };
  const at = [...(error.stack ?? "").matchAll(PLACE)].map(([, file = "", line, column]) => `${file.split("?")[0]}:${line}:${column}`).slice(0, 4);
  return { error: text, type: error.constructor.name, ...(at.length > 0 && { at }) };
}

/** A request that went well is worth a line in debug mode only. */
export async function logged<T>(command: string, request: Promise<T>): Promise<T> {
  const start = performance.now();
  const about = () => ({ kind: command, ms: Math.round(performance.now() - start) });
  try {
    const answer = await request;
    if (isDebug) logLine("debug", "a request of the window ended", about());
    return answer;
  } catch (error) {
    // The window shows most of these, such as a request while agentd starts, so they are no errors of their own.
    logLine("info", "a request of the window failed", { ...about(), ...describe(error) });
    throw error;
  }
}

let isDebug = false;
/** Saves the window a call for each request while debug mode is off. */
export const followDebug = (on: boolean) => void (isDebug = on);

/** Errors that nothing handles, including those that stop React from drawing. */
export function watchErrors() {
  addEventListener("error", ({ error, message }) => logLine("error", "window error", describe(error ?? message)));
  addEventListener("unhandledrejection", ({ reason }) => logLine("error", "window error", describe(reason)));
}

/** One voice call from the click to its end, under one id. */
export function callLog(mode: string, engine: string) {
  const attempt = crypto.randomUUID().slice(0, 8);
  const start = performance.now();
  const step = (name: string, more: Fields = {}, level: "info" | "error" = "info") =>
    logLine(level, "voice call step", { attempt, step: name, ms: Math.round(performance.now() - start), ...more });
  step("started", { mode, engine });
  return { step, failed: (error: unknown) => step("failed", describe(error), "error") };
}
