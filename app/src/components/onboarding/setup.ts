import { currentOf, isUsable, needsSignIn } from "../../core/providers/catalog";
import { readinessOf, type Readiness } from "../../core/providers/readiness";
import type { ModelChoice, Overview } from "../../core/providers/types";
import type { Mood } from "../../core/types";
import { troubleOf, type AgentdState, type ToolRule } from "../../native/bridge";
import { readDiagnostics } from "../dialogs/computer-status";

/** Whether the next message gets an answer. Only `ready` may look like success. */
export type Setup =
  /** `removed` means that the chosen account is gone, so agentd refuses every message until another one is chosen. */
  | { readonly state: "starting" | "checking" | "removed" }
  | { readonly state: "stopped" | "failed" | "unconfirmed"; readonly reason: string }
  /** `signIn` names an installed program that only lacks a sign-in. */
  | { readonly state: "needed"; readonly signIn: string | null }
  | { readonly state: "ready"; readonly provider: string };

/** What the Bot does while setup is in this state. */
export const moodOf = ({ state }: Setup, isBusy: boolean): Mood =>
  isBusy ? "working" : state === "starting" || state === "checking" ? "thinking" : state === "stopped" ? "sleeping" : "idle";

interface Known {
  readonly agentd: AgentdState;
  readonly overview: Overview | null;
  readonly trouble: string | null;
  readonly isStale: boolean;
  readonly choice: ModelChoice | undefined;
}

/** A saved key counts as set even when its provider refused it, so the list of models has the last word. A listing can also fail once, so this only stops setup from saying ready, and messages still go out. */
export function answerOf(provider: string, overview: Overview): Readiness {
  const readiness = readinessOf(provider, overview);
  const refused = overview.api?.find((each) => each.provider === provider)?.modelsProblem;
  return readiness.state === "ready" && refused ? { state: "unknown", reason: refused } : readiness;
}

/** agentd checks only the default account of a provider, so nothing is known about a chosen one that is not the default. */
function chosenAccount({ provider, account }: ModelChoice, { accounts }: Overview): Setup | null {
  if (!account) return null;
  if (!accounts) return { state: "unconfirmed", reason: "Skydocked can't check the account that this Bot uses." };
  const chosen = accounts.find((each) => each.provider === provider && each.id === account);
  if (!chosen) return { state: "removed" };
  return chosen.isDefault ? null : { state: "unconfirmed", reason: `Skydocked checks only the default account of each provider, and this Bot uses “${chosen.label}”.` };
}

export function setupOf({ agentd, overview, trouble, isStale, choice }: Known): Setup {
  if (agentd.state === "connecting") return { state: "starting" };
  if (agentd.state === "unavailable") return { state: "stopped", reason: agentd.reason };
  if (trouble) return { state: "failed", reason: trouble };
  if (!overview || isStale) return { state: "checking" };
  const chosen = choice ? chosenAccount(choice, overview) : null;
  if (chosen) return chosen;
  const provider = currentOf(choice, overview)?.provider ?? overview.configured.provider;
  const answer = answerOf(provider, overview);
  if (answer.state === "ready") return { state: "ready", provider };
  // Nobody chose the provider that agentd starts with, so its missing key says nothing to a new user.
  const isUnchosen = !choice && overview.configured.isStock === true && overview.api?.find((each) => each.provider === provider)?.key?.configured === false;
  if (answer.state === "unknown" && !isUnchosen) return { state: "unconfirmed", reason: answer.reason };
  return { state: "needed", signIn: overview.cli.find((cli) => isUsable(cli) && needsSignIn(cli))?.name ?? null };
}

export type Commands =
  | { readonly state: "checking" | "works" }
  | { readonly state: "unknown"; readonly reason: string }
  /** `refused` means that bubblewrap is there, but the system does not let it make a sandbox. */
  | { readonly state: "missing" | "refused" | "failed"; readonly system: string | null; readonly reason: string | null };

interface CommandSource {
  readonly listToolRules: () => Promise<readonly Pick<ToolRule, "name" | "available">[]>;
  readonly collectDiagnostics: () => Promise<string>;
}

/** agentd tests its sandbox before it lists its tools, and leaves out `run_command` when the test failed. Its log has the reason. */
export async function checkCommands({ listToolRules, collectDiagnostics }: CommandSource): Promise<Commands> {
  try {
    const tools = await listToolRules();
    if (tools.some(({ name, available }) => name === "run_command" && available)) return { state: "works" };
  } catch (error) {
    return { state: "unknown", reason: troubleOf(error) };
  }
  const diagnostics = await readDiagnostics(collectDiagnostics);
  if (!diagnostics.ok) return { state: "failed", system: null, reason: null };
  const { os, bwrap, log } = diagnostics.report;
  const reason = log.findLast(({ message }) => message.startsWith("run_command is off"))?.error ?? null;
  const cause = os.platform === "win32" ? "failed"
    : !bwrap.available ? "missing"
    : reason && /permission denied|operation not permitted/i.test(reason) ? "refused"
    : "failed";
  return { state: cause, system: os.name, reason };
}
