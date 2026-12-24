import { modelsOf, type Model } from "../../core/providers/catalog";
import type { ApiProvider, CliStatus, Overview } from "../../core/providers/types";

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

/** agentd reports no problem for a server that needs no key, such as Ollama, even if nobody set one up. */
const isSetUp = ({ provider, key }: ApiProvider, overview: Overview): boolean =>
  (key !== null || provider === overview.configured.provider) && readinessOf(provider, overview).state === "ready";

export const lacksProvider = (overview: Overview): boolean =>
  overview.cli.every((cli) => cliReadiness(cli).state === "missing") && !overview.api?.some((entry) => isSetUp(entry, overview));

/** The model that a signed-in CLI starts with. The configured one wins, because somebody chose it. */
export function firstModelOf(cli: CliStatus, overview: Overview): Model | undefined {
  if (cliReadiness(cli).state !== "ready") return undefined;
  const models = modelsOf(overview).filter(({ provider }) => provider === cli.provider);
  return models.find(({ isConfigured }) => isConfigured) ?? models[0];
}
