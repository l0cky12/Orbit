import { object, oneOf, text } from "../../lib/parse";
import { EFFORTS, type ApiProvider, type Cli, type CliStatus, type Effort, type ModelChoice, type Overview, type Selection } from "./types";

export type BrandId = "openai" | "anthropic" | "ollama" | "gemini" | "openrouter" | "xai" | "opencode";

export interface Brand {
  readonly id: BrandId;
  readonly name: string;
  readonly cli?: Cli;
}

export const brands: readonly Brand[] = [
  { id: "openai", name: "OpenAI", cli: "codex-cli" },
  { id: "anthropic", name: "Anthropic", cli: "claude-cli" },
  { id: "ollama", name: "Ollama" },
  { id: "gemini", name: "Gemini" },
  { id: "openrouter", name: "OpenRouter" },
  { id: "xai", name: "xAI", cli: "grok-cli" },
  { id: "opencode", name: "OpenCode", cli: "opencode-cli" },
];

export const brandOf = (provider: string): Brand | undefined => brands.find(({ id, cli }) => id === provider || cli === provider);

export const EFFORT_NAMES: Readonly<Record<Effort, string>> = {
  low: "Low", medium: "Medium", high: "High", extra_high: "Extra High", max: "Max",
};

/** Drops the maker that OpenRouter and OpenCode put in front, as in "Anthropic: Claude Opus 5.6" and "ollama/qwen2.5:0.5b". */
export const shortNameOf = (name: string) => name.replace(/^.*\/|^[^:]+: /, "");

/** One row of the picker. agentd uses its configured model when it gets no selection. */
export interface Model {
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

const listedBy = ({ provider, models }: CliStatus | ApiProvider) =>
  models.map((model): Model => ({
    key: keyOf(provider, model.id),
    provider,
    name: model.name,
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
  const { configured, cli, api = [] } = overview;
  const listed = [...cli, ...api].filter(({ provider }) => isConnected(overview, provider)).flatMap(listedBy);
  const configuredKey = listedKeyOf(keyOf(configured.provider, configured.model ?? ""), listed);
  if (listed.some(({ key }) => key === configuredKey)) {
    return listed.map((model) => model.key === configuredKey ? { ...model, isConfigured: true, configuredEffort: configured.effort } : model);
  }
  if (!isConnected(overview, configured.provider)) return listed;
  const ready: Model = {
    key: configuredKey,
    provider: configured.provider,
    name: configured.model ?? "Default model",
    efforts: configured.effort ? [configured.effort] : [],
    defaultEffort: configured.effort,
    selection: null,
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
  const cli = overview.cli.find(({ provider }) => provider === brand.cli);
  const api = overview.api?.find(({ provider }) => provider === brand.id);
  return [cli && whyCli(cli), api && whyApi(brand.name, api)].filter(Boolean).join(" ") || `agentd reports no ${brand.name} models.`;
}

export const parseModelChoice = object<ModelChoice>({ provider: text, model: text, name: text }, { effort: oneOf(EFFORTS), account: text });

export const selectionOf = ({ provider, model, effort, account }: ModelChoice): Selection => ({ provider, model, ...(account && { account }), ...(effort && { effort }) });
