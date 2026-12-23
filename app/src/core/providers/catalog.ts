import { EFFORTS, type Cli, type Effort, type ModelChoice, type Overview, type Selection } from "./types";

export const BRAND_IDS = ["openai", "anthropic", "ollama", "gemini", "openrouter", "xai"] as const;
export type BrandId = (typeof BRAND_IDS)[number];

export interface Brand {
  readonly id: BrandId;
  readonly name: string;
  readonly badge: string;
  readonly cli?: Cli;
}

export const brands: readonly Brand[] = [
  { id: "openai", name: "OpenAI", badge: "CO", cli: "codex-cli" },
  { id: "anthropic", name: "Anthropic", badge: "CL", cli: "claude-cli" },
  { id: "ollama", name: "Ollama", badge: "OL" },
  { id: "gemini", name: "Gemini", badge: "GE" },
  { id: "openrouter", name: "OpenRouter", badge: "OR" },
  { id: "xai", name: "xAI", badge: "XA" },
];

export const brandOf = (provider: string): Brand | undefined => brands.find(({ id, cli }) => id === provider || cli === provider);

export const EFFORT_NAMES: Readonly<Record<Effort, string>> = {
  low: "Low", medium: "Medium", high: "High", extra_high: "Extra High", max: "Max",
};

/** One row of the picker. Only a CLI model carries a selection. The configured model is what agentd uses without one. */
export interface Model {
  readonly key: string;
  readonly provider: string;
  readonly name: string;
  readonly efforts: readonly Effort[];
  readonly defaultEffort: Effort | null;
  readonly selection: Pick<Selection, "provider" | "model"> | null;
}

export const keyOf = (provider: string, model: string) => `${provider}:${model}`;

export function modelsOf({ configured, cli }: Overview): readonly Model[] {
  const listed = cli.flatMap(({ provider, models }) =>
    models.map((model): Model => ({
      key: keyOf(provider, model.id),
      provider,
      name: model.name,
      efforts: EFFORTS.filter((effort) => model.efforts.includes(effort)),
      defaultEffort: model.defaultEffort ?? (model.efforts.includes("medium") ? "medium" : null),
      selection: { provider, model: model.id },
    })));
  if (listed.some(({ key }) => key === keyOf(configured.provider, configured.model ?? ""))) return listed;
  const ready: Model = {
    key: keyOf(configured.provider, configured.model ?? ""),
    provider: configured.provider,
    name: configured.model ?? "Default model",
    efforts: configured.effort ? [configured.effort] : [],
    defaultEffort: configured.effort,
    selection: null,
  };
  return [ready, ...listed];
}

export const chosenKey = (choice: ModelChoice | undefined, overview: Overview | null): string | null => {
  if (choice) return keyOf(choice.provider, choice.model);
  return overview && keyOf(overview.configured.provider, overview.configured.model ?? "");
};

export function choose({ name, efforts, defaultEffort, selection }: Model, wanted: Effort | null): ModelChoice | null {
  if (!selection) return null;
  const effort = wanted && efforts.includes(wanted) ? wanted : defaultEffort;
  return { ...selection, name, ...(effort && { effort }) };
}

/** agentd holds the key of one API provider, so a model of any other can't be picked for a message. */
export function whyEmpty(brand: Brand, overview: Overview): string {
  const cli = overview.cli.find(({ provider }) => provider === brand.cli);
  if (cli?.path) return `${cli.name} lists no models. Check its sign-in in Settings.`;
  const missing = cli ? `${cli.name} is not installed. ` : "";
  const { provider } = overview.configured;
  return `${missing}agentd uses ${brandOf(provider)?.name ?? provider} now, so ${brand.name} API models can't be picked here.`;
}

export const selectionOf = ({ provider, model, effort }: ModelChoice): Selection => ({ provider, model, ...(effort && { effort }) });
