import type { CliStatus, Effort, ListedModel, Overview } from "./types";

/**
 * Which model a Bot starts with. Checked on 2026-12-30.
 *
 * The goal is to make the usage of a plan last, without giving up results. The first model of a list that the account offers wins.
 * The order for Claude comes from `scripts/model-defaults`. The others follow what each provider writes about its models and limits,
 * because nobody has measured them here yet. A list without a match leaves the choice to the order of the provider.
 */
interface Pick {
  readonly model: RegExp;
  readonly effort: Effort;
}

/** `large` plans have room for a stronger model all day. */
export type PlanSize = "small" | "large";

interface Policy {
  readonly small: readonly Pick[];
  readonly large?: readonly Pick[];
  /** The plans that people can choose when the provider does not name theirs. */
  readonly plans?: readonly { readonly id: string; readonly name: string }[];
}

const HAIKU: Pick = { model: /claude-haiku-5/, effort: "high" };
const SONNET: Pick = { model: /claude-sonnet/, effort: "medium" };
const OPUS: Pick = { model: /claude-opus/, effort: "medium" };
const LUNA: Pick = { model: /gpt-6-luna$/, effort: "high" };
const TERRA: Pick = { model: /gpt-6\.1-terra$/, effort: "medium" };
const SOL: Pick = { model: /gpt-6\.2-sol$/, effort: "medium" };
const grok = (effort: Effort): readonly Pick[] => [{ model: /grok-4\.7$/, effort }];

/**
 * Haiku 5.5 passed 57 of 60 everyday tasks and every hard one, and Opus 5.6 passed 29 of 30 and every hard one. A chat with Haiku costs about
 * a tenth or less, so it is the default on each plan. It needs about twice as long for hard work.
 */
const CLAUDE = [HAIKU, SONNET, OPUS];

const POLICIES: Readonly<Record<string, Policy>> = {
  "claude-cli": { small: CLAUDE },
  "codex-cli": {
    small: [TERRA, SOL, LUNA],
    large: [SOL, TERRA, LUNA],
    plans: [
      { id: "free", name: "Free or Go" }, { id: "plus", name: "Plus" }, { id: "pro", name: "Pro" },
      { id: "business", name: "Business" }, { id: "edu", name: "Edu" },
    ],
  },
  "grok-cli": {
    small: grok("medium"),
    large: grok("high"),
    plans: [
      { id: "plus", name: "Plus" }, { id: "premium", name: "Premium" },
      { id: "super", name: "Super" }, { id: "ultra", name: "Ultra" },
    ],
  },
  "opencode-cli": { small: [...CLAUDE, TERRA] },
  anthropic: { small: CLAUDE },
  openai: { small: [TERRA, SOL, LUNA] },
  xai: { small: grok("medium") },
  gemini: { small: [{ model: /gemini-helium$/, effort: "medium" }, { model: /gemini-3\.8-flash$/, effort: "medium" }] },
  openrouter: { small: [{ model: /anthropic\/claude-haiku-5(\.\d+)?$/, effort: "high" }, { model: /anthropic\/claude-sonnet-5(\.\d+)?$/, effort: "medium" }] },
  /** A model that Skydocked prepared fits this computer and has room for a Bot. After that, one that runs at Ollama. */
  ollama: { small: [{ model: /^skydocked\//, effort: "medium" }, { model: /[:-]cloud$/, effort: "medium" }] },
};

/** What providers and the lists above call the large plans. Every other name counts as small. */
const LARGE_PLANS: Readonly<Record<string, readonly string[]>> = {
  "codex-cli": ["pro", "prolite", "promax", "edu_pro"],
  "grok-cli": ["supergrok plus", "supergrok heavy", "super", "ultra"],
};

const PLAN_NAMES: Readonly<Record<string, string>> = { prolite: "Pro", promax: "Pro", self_serve_business_usage_based: "Business", enterprise_cbp_usage_based: "Enterprise" };

export const plansOf = (provider: string) => POLICIES[provider]?.plans ?? [];

export function planNameOf(provider: string, plan: string): string {
  const listed = plansOf(provider).find(({ id }) => id === plan.toLowerCase())?.name ?? PLAN_NAMES[plan.toLowerCase()];
  return listed ?? plan.replaceAll("_", " ").replace(/^[a-z]/, (letter) => letter.toUpperCase());
}

export const sizeOf = (provider: string, plan: string): PlanSize => (LARGE_PLANS[provider]?.includes(plan.toLowerCase()) ? "large" : "small");

/** The plans that Skydocked saw or that the user named, by provider. */
export type Plans = Readonly<Record<string, string>>;

const statusOf = (provider: string, { cli }: Overview): CliStatus | undefined => cli.find((each) => each.provider === provider);

/** What the account says wins over what the user said. With an API key, no plan pays. */
export function planOf(provider: string, overview: Overview, plans: Plans = {}): string | null {
  const status = statusOf(provider, overview);
  if (!status || status.usesApiKey) return null;
  return status.plan ?? plans[provider] ?? null;
}

interface Default {
  readonly id: string;
  readonly effort: Effort | null;
}

/** Null when nothing here is known about the models that this account lists. */
export function defaultFor(provider: string, models: readonly ListedModel[], plan: string | null): Default | null {
  const policy = POLICIES[provider];
  const picks = (plan && sizeOf(provider, plan) === "large" && policy?.large) || policy?.small || [];
  for (const { model, effort } of picks) {
    const found = models.find(({ id }) => model.test(id));
    if (found) return { id: found.id, effort: found.efforts.includes(effort) ? effort : null };
  }
  return null;
}

/** The plan is worth a question only when the answer changes the model. */
export function asksForPlan(provider: string, overview: Overview, plans: Plans = {}): boolean {
  const status = statusOf(provider, overview);
  if (!status?.signedIn || status.usesApiKey || planOf(provider, overview, plans) !== null) return false;
  const [small, large] = [null, LARGE_PLANS[provider]?.[0] ?? null].map((plan) => defaultFor(provider, status.models, plan));
  return small?.id !== large?.id || small?.effort !== large?.effort;
}

/** The plans that are new, so that a provider which is silent for a moment does not change the model of a chat. */
export function plansToKeep(overview: Overview, plans: Plans = {}): Plans | null {
  const seen = overview.cli.flatMap(({ provider, plan }): (readonly [string, string])[] => (plan && plans[provider] !== plan ? [[provider, plan]] : []));
  return seen.length > 0 ? { ...plans, ...Object.fromEntries(seen) } : null;
}

/** For somebody who does not know their plan. It counts as a small one. */
export const UNSURE = "unsure";

/** One sentence on why Skydocked picked this model. */
export function whyPicked(provider: string, name: string, overview: Overview, plans: Plans = {}): string {
  const status = statusOf(provider, overview);
  const models = status?.models ?? overview.api?.find((each) => each.provider === provider)?.models ?? [];
  const plan = planOf(provider, overview, plans);
  if (!defaultFor(provider, models, plan)) return `Skydocked doesn't know these models yet, so this is the first one that ${name} lists.`;
  if (provider === "ollama") return "Skydocked set this model up for your Bots.";
  if (status?.usesApiKey) return `${name} pays with an API key on this computer, not with your subscription. Skydocked picked a model that costs little and does everyday work well.`;
  if (!status) return `${name} bills each use. Skydocked picked a model that costs little and does everyday work well.`;
  if (plan === null || plan === UNSURE) return "Skydocked picked a model that makes your usage last.";
  return sizeOf(provider, plan) === "large"
    ? `Your ${planNameOf(provider, plan)} plan has room for this stronger model.`
    : `Skydocked picked it to make the usage of your ${planNameOf(provider, plan)} plan last.`;
}
