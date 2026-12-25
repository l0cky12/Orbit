import { currentOf, modelsOf, type Model } from "../../core/providers/catalog";
import type { CliStatus, ModelChoice, Overview } from "../../core/providers/types";

export type Readiness =
  | { readonly state: "ready" }
  | { readonly state: "missing" | "unknown"; readonly reason: string };

const READY: Readiness = { state: "ready" };

function cliReadiness({ name, path, signedIn }: CliStatus): Readiness {
  if (!path) return { state: "missing", reason: `${name} is not installed.` };
  if (signedIn === null) return { state: "unknown", reason: `${name} did not say whether it is signed in.` };
  return signedIn ? READY : { state: "missing", reason: `${name} is signed out.` };
}

/** Whether a message that goes to this provider can be answered, as far as agentd can tell without sending one. */
export function readinessOf(provider: string, { api, cli }: Overview): Readiness {
  const tool = cli.find((each) => each.provider === provider);
  if (tool) return cliReadiness(tool);
  const entry = api?.find((each) => each.provider === provider);
  if (!entry) return { state: "unknown", reason: "agentd did not report on this provider." };
  if (entry.problem) return { state: "missing", reason: entry.problem };
  if (entry.key && !entry.key.configured) return { state: "unknown", reason: `${entry.key.name} is not set.` };
  return READY;
}

const isSilentCli = (provider: string | undefined, { cli }: Overview) =>
  cli.some((each) => each.provider === provider && cliReadiness(each).state === "unknown");

/**
 * Chat can use any CLI, but only the API provider that agentd is set to use, so a key for another one does not help.
 * A CLI that does not say whether it is signed in gets the benefit of the doubt only when the next message goes to it.
 */
export const lacksProvider = (overview: Overview, choice?: ModelChoice): boolean =>
  overview.cli.every((cli) => cliReadiness(cli).state !== "ready")
  && readinessOf(overview.configured.provider, overview).state !== "ready"
  && !isSilentCli(currentOf(choice, overview)?.provider, overview);

/** The model that a signed-in CLI starts with. The configured one wins, because somebody chose it. */
export function firstModelOf(cli: CliStatus, overview: Overview): Model | undefined {
  if (cliReadiness(cli).state !== "ready") return undefined;
  const models = modelsOf(overview).filter(({ provider }) => provider === cli.provider);
  return models.find(({ isConfigured }) => isConfigured) ?? models[0];
}

/** What a new Orbit starts with: the configured model when it can answer, or else a signed-in CLI. Nothing yet while the configured CLI is silent. */
export function startingModel(overview: Overview): Model | undefined {
  const { provider } = overview.configured;
  if (readinessOf(provider, overview).state === "ready") return modelsOf(overview).find(({ isConfigured }) => isConfigured);
  if (isSilentCli(provider, overview)) return undefined;
  return overview.cli.flatMap((cli) => firstModelOf(cli, overview) ?? [])[0];
}
