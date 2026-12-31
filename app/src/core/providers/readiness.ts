import { brandOf, enabledOf, isConnected, modelsOf, needsSignIn, type Model } from "./catalog";
import type { CliStatus, Overview, Selection } from "./types";

export type Readiness =
  | { readonly state: "ready" }
  | { readonly state: "missing" | "unknown"; readonly reason: string };

const READY: Readiness = { state: "ready" };

function cliReadiness(cli: CliStatus): Readiness {
  const { name, path, problem, signedIn } = cli;
  if (!path) return { state: "missing", reason: `${name} is not installed.` };
  if (problem) return { state: "missing", reason: problem };
  if (signedIn === null) return { state: "unknown", reason: `${name} did not say whether it is signed in.` };
  return needsSignIn(cli) ? { state: "missing", reason: `${name} is signed out.` } : READY;
}

/** Whether a message that goes to this provider can be answered, as far as agentd can tell without sending one. */
export function readinessOf(provider: string, overview: Overview): Readiness {
  const { api, cli, configured } = overview;
  if (provider === "fake" && configured.provider === provider) return READY;
  const tool = cli.find((each) => each.provider === provider);
  if (tool) return cliReadiness(tool);
  const entry = api?.find((each) => each.provider === provider);
  if (!entry) return { state: "unknown", reason: "agentd did not report on this provider." };
  if (entry.problem) return { state: "missing", reason: entry.problem };
  if (!isConnected(overview, provider)) return { state: "missing", reason: entry.key ? `${entry.key.name} is not set.` : `${brandOf(provider)?.name ?? provider} lists no models.` };
  if (entry.key && !entry.key.configured) return { state: "unknown", reason: `${entry.key.name} is not set.` };
  return READY;
}

const isSilentCli = (provider: string, { cli }: Overview) =>
  cli.some((each) => each.provider === provider && cliReadiness(each).state === "unknown");

/** A key in the environment may belong to whatever started Skydocked, so nobody has to have chosen it. */
const usesStrayKey = (provider: string, { api }: Overview) =>
  api?.some((each) => each.provider === provider && each.key?.source === "environment") ?? false;

const subscriptionOf = (provider: string, overview: Overview, disabled?: readonly string[]) => {
  const cli = usesStrayKey(provider, overview) ? brandOf(provider)?.cli : undefined;
  return cli && firstModelOf({ provider: cli }, overview, disabled);
};

/** Looking at the configured provider alone cannot tell whether a subscription should take its place. */
export const mayHaveSubscription = (configured: Overview) =>
  usesStrayKey(configured.configured.provider, configured) && brandOf(configured.configured.provider)?.cli !== undefined;

const firstOf = (overview: Overview, disabled?: readonly string[]) =>
  [...overview.cli, ...(overview.api ?? [])].flatMap((entry) => firstModelOf(entry, overview, disabled) ?? [])[0];

/**
 * A provider that is ready counts once it lists a model, because an API with a rejected key and a server that is off list none.
 * The provider that gets the next message counts without a list, and there a CLI that does not say whether it is signed in gets the benefit of the doubt.
 */
export function lacksProvider(overview: Overview, choice?: Selection): boolean {
  const next = choice?.provider ?? overview.configured.provider;
  // Only the default is probed. Its sign-in state cannot rule out a pinned account.
  if (choice?.account && overview.accounts?.some((each) => each.provider === next && each.id === choice.account && !each.isDefault)) return false;
  return readinessOf(next, overview).state !== "ready" && !isSilentCli(next, overview) && !firstOf(overview);
}

/** The model that a provider which is ready starts with. The configured one wins, because somebody chose it. */
export function firstModelOf({ provider }: { readonly provider: string }, overview: Overview, disabled: readonly string[] = []): Model | undefined {
  if (readinessOf(provider, overview).state !== "ready") return undefined;
  const models = enabledOf(modelsOf(overview), disabled).filter((model) => model.provider === provider);
  return models.find(({ isConfigured }) => isConfigured) ?? models[0];
}

/**
 * What a new Skydocked starts with: the configured model when it can answer, or else the first model of a CLI, or else of an API.
 * A signed-in subscription of the same company comes before an API key from the environment, which would bill each use.
 * Nothing yet while the configured CLI is silent. A model that is turned off is the last resort.
 */
export function startingModel(overview: Overview, disabled?: readonly string[]): Model | undefined {
  const { provider } = overview.configured;
  if (isSilentCli(provider, overview)) return undefined;
  return subscriptionOf(provider, overview, disabled) ?? firstModelOf({ provider }, overview, disabled) ?? firstOf(overview, disabled)
    ?? firstModelOf({ provider }, overview) ?? firstOf(overview);
}
