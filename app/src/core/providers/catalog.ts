import { object, oneOf, text } from "../../lib/parse";
import { EFFORTS, type ApiProvider, type Cli, type CliStatus, type Effort, type ListedModel, type ModelChoice, type Overview, type Selection } from "./types";

/** The product that people look for. Several ways to reach it, such as a sign-in and an API key, share it. */
export interface Brand {
  readonly id: string;
  readonly name: string;
  readonly cli?: Cli;
}
export type BrandId = "openai" | "anthropic" | "gemini" | "xai" | "openrouter" | "opencode" | "github-copilot" | "pi" | "ollama";

/** The brands that come first, in this order. agentd names all others. */
export const brands: readonly (Brand & { readonly id: BrandId; readonly aliases: string })[] = [
  { id: "openai", name: "OpenAI", cli: "codex-cli", aliases: "codex chatgpt gpt" },
  { id: "anthropic", name: "Anthropic", cli: "claude-cli", aliases: "claude" },
  { id: "gemini", name: "Gemini", aliases: "google" },
  { id: "xai", name: "xAI", cli: "grok-cli", aliases: "grok" },
  { id: "openrouter", name: "OpenRouter", aliases: "" },
  { id: "opencode", name: "OpenCode", cli: "opencode-cli", aliases: "zen" },
  { id: "github-copilot", name: "GitHub Copilot", aliases: "" },
  { id: "pi", name: "Pi", aliases: "" },
  { id: "ollama", name: "Ollama", aliases: "local" },
];

const searchable = (value: string) => value.toLowerCase().replace(/[\s._-]+/g, "");

export function matchesProvider(brand: Brand, names: readonly string[], query: string) {
  const aliases = brands.find(({ id }) => id === brand.id)?.aliases ?? "";
  const wanted = searchable(query);
  return [brand.name, brand.id, aliases, ...names].some((name) => searchable(name).includes(wanted));
}

type Way = CliStatus | ApiProvider;
export const waysOf = ({ cli, api = [] }: Overview): readonly Way[] => [...cli, ...api];
const brandIdOf = (way: Way) => ("agent" in way ? way.agent?.brand : "brand" in way ? way.brand : undefined);

/** Takes a provider or the ID of a brand. */
export function brandOf(provider: string, overview?: Overview | null): Brand | undefined {
  const known = brands.find(({ id, cli }) => id === provider || cli === provider);
  if (known || !overview) return known;
  const ways = waysOf(overview);
  const own = ways.find((way) => way.provider === provider) ?? ways.find((way) => brandIdOf(way) === provider);
  const id = own && brandIdOf(own);
  if (!own || id === undefined) return undefined;
  const named = ways.find((way) => way.provider === id) ?? own;
  return brands.find((brand) => brand.id === id) ?? { id, name: named.name ?? id };
}

/** The brands of these providers, once each: the well-known ones first, then the others by name. */
export function brandsIn(overview: Overview, providers: readonly string[]): readonly Brand[] {
  const found = new Map(providers.flatMap((provider) => {
    const brand = brandOf(provider, overview);
    return brand ? [[brand.id, brand] as const] : [];
  }));
  const isKnown = ({ id }: Brand) => brands.some((brand) => brand.id === id);
  return [...brands.filter(({ id }) => found.has(id)), ...[...found.values()].filter((brand) => !isKnown(brand)).sort((one, other) => one.name.localeCompare(other.name))];
}

/** What a way to reach a model is called, such as "Codex" or "Groq". */
export const nameOf = (provider: string, overview?: Overview | null): string | undefined =>
  (overview && waysOf(overview).find((way) => way.provider === provider)?.name) ?? brandOf(provider)?.name;

export const EFFORT_NAMES: Readonly<Record<Effort, string>> = {
  low: "Low", medium: "Medium", high: "High", extra_high: "Extra High", max: "Max",
};

/** Drops the maker that OpenRouter and OpenCode put in front, as in "Anthropic: Claude Opus 5.6" and "ollama/qwen2.5:0.5b". */
export const shortNameOf = (name: string) => name.replace(/^.*\/|^[^:]+: /, "");

/** One row of the picker. agentd uses its configured model when it gets no selection. */
export interface Model {
  readonly rates?: ListedModel["rates"];
  readonly key: string;
  readonly provider: string;
  readonly name: string;
  readonly efforts: readonly Effort[];
  readonly defaultEffort: Effort | null;
  readonly selection: Pick<Selection, "provider" | "model"> | null;
  readonly isConfigured: boolean;
  readonly configuredEffort?: Effort | null;
  /** The effort that fits the plan, on a model that Skydocked picked. */
  readonly pickedEffort?: Effort | null;
}

/** What the next message will use. */
export interface Current {
  readonly key: string;
  readonly provider: string;
  readonly name: string;
  readonly effort: Effort | null;
}

export const keyOf = (provider: string, model: string) => `${provider}:${model}`;

export const listedBy = ({ provider, models }: CliStatus | ApiProvider) =>
  models.map((model): Model => ({
    key: keyOf(provider, model.id),
    provider,
    name: model.name,
    ...(model.rates && { rates: model.rates }),
    efforts: EFFORTS.filter((effort) => model.efforts.includes(effort)),
    defaultEffort: model.defaultEffort ?? (model.efforts.includes("medium") ? "medium" : null),
    selection: { provider, model: model.id },
    isConfigured: false,
  }));

/** An older agentd does not say, and then every provider stays in sight. */
export const isConnected = ({ connected }: Overview, provider: string) => connected?.includes(provider) ?? true;

/** The accounts of a provider that somebody has signed in to. */
export const accountsOf = ({ accounts = [] }: Overview, provider: string | undefined) => accounts.filter((each) => each.provider === provider && !each.isNew);

export function modelsOf(overview: Overview): readonly Model[] {
  const { configured } = overview;
  const listed = waysOf(overview).filter(({ provider }) => isConnected(overview, provider)).flatMap(listedBy);
  const configuredKey = listedKeyOf(keyOf(configured.provider, configured.model ?? ""), listed);
  if (listed.some(({ key }) => key === configuredKey)) {
    return listed.map((model) => model.key === configuredKey ? { ...model, isConfigured: true, configuredEffort: configured.effort } : model);
  }
  if (!isConnected(overview, configured.provider)) return listed;
  const ready: Model = {
    key: configuredKey,
    provider: configured.provider,
    // The program chooses the model and does not say which one.
    name: configured.model ?? nameOf(configured.provider, overview) ?? configured.provider,
    efforts: configured.effort ? [configured.effort] : [],
    defaultEffort: configured.effort,
    // A failed model lookup must not turn an explicit account pin into the daemon default.
    selection: configured.model && accountsOf(overview, configured.provider).length
      ? { provider: configured.provider, model: configured.model }
      : null,
    isConfigured: true,
  };
  return [ready, ...listed];
}

export const enabledOf = (models: readonly Model[], disabled: readonly string[]) => models.filter(({ key }) => !disabled.includes(key));

/** Older versions saved a Claude family such as "claude-cli:opus". It runs as the one listed model of that family. */
export function listedKeyOf(key: string, models: readonly Model[]): string {
  if (models.some((model) => model.key === key)) return key;
  const family = models.filter((model) => model.key.startsWith(`${key.replace(/^claude-cli:/, "$&claude-")}-`));
  return key.startsWith("claude-cli:") && family.length === 1 ? family[0]!.key : key;
}

export function currentOf(choice: ModelChoice | undefined, overview: Overview | null): Current | null {
  if (choice) {
    const { provider, model, effort = null } = choice;
    const models = overview ? modelsOf(overview) : [];
    const key = listedKeyOf(keyOf(provider, model), models);
    return { key, provider, name: models.find((each) => each.key === key)?.name ?? choice.name, effort };
  }
  const model = overview && modelsOf(overview).find(({ isConfigured }) => isConfigured);
  return model ? { key: model.key, provider: model.provider, name: model.name, effort: overview.configured.effort } : null;
}

/** Stands in for the name while no model can answer. */
export const noModelName = (overview: Overview | null) => overview?.connected?.length === 0 ? "Connect a provider" : "Choose a model";

/** An explicit empty account follows the provider default even when the Bot has a pin. */
export function choose({ name, efforts, defaultEffort, selection, isConfigured, configuredEffort }: Model, wanted: Effort | null, account?: string): ModelChoice | null {
  if (!selection || (isConfigured && !wanted && account === undefined)) return null;
  const fallback = configuredEffort !== undefined ? configuredEffort : defaultEffort;
  const effort = wanted && efforts.includes(wanted) ? wanted : fallback;
  return { ...selection, name, ...(account && { account }), ...(effort && { effort }) };
}

/** Signed out matters only to a CLI that has no model to offer without an account. */
export const needsSignIn = ({ signedIn, worksSignedOut, models }: CliStatus) => signedIn === false && !(worksSignedOut && models.length > 0);

/** A CLI that is installed but too old is as good as missing: the way on is an install. */
export const isUsable = ({ path, problem }: CliStatus) => Boolean(path) && !problem;

const whyCli = ({ name, path, problem, signedIn }: CliStatus) => {
  if (!path) return `${name} is not installed.`;
  if (problem) return problem;
  return signedIn === false ? `${name} is not signed in.` : `${name} lists no models.`;
};

const whyApi = (name: string, { key, problem, modelsProblem }: ApiProvider) =>
  problem ?? modelsProblem ?? (key && !key.configured ? `No ${name} API key is saved.` : `The ${name} API lists no models.`);

export function whyEmpty(brand: Brand, overview: Overview): string {
  const isOfBrand = ({ provider }: Way) => brandOf(provider, overview)?.id === brand.id;
  const clis = overview.cli.filter(({ provider, path, agent }) => brand.cli === provider || (agent?.brand === brand.id && path));
  return [...clis.map(whyCli), ...(overview.api ?? []).filter(isOfBrand).map((api) => whyApi(api.name ?? brand.name, api))].filter(Boolean).join(" ") || `agentd reports no ${brand.name} models.`;
}

export const parseModelChoice = object<ModelChoice>({ provider: text, model: text, name: text }, { effort: oneOf(EFFORTS), account: text });

export const selectionOf = ({ provider, model, effort, account }: ModelChoice): Selection => ({ provider, model, ...(account && { account }), ...(effort && { effort }) });
