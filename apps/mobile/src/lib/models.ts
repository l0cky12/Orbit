import type { Effort, Overview, Selection } from '../api/schema';

const NAMES: Readonly<Record<string, string>> = {
  anthropic: 'Claude API',
  openai: 'OpenAI API',
  xai: 'xAI API',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  gemini: 'Gemini API',
  'openai-compatible': 'Other server',
  'claude-cli': 'Claude Code',
  'codex-cli': 'Codex',
  fake: 'Test provider',
};
export const EFFORT_NAMES: Readonly<Record<Effort, string>> = { low: 'Low', medium: 'Medium', high: 'High', extra_high: 'Extra high', max: 'Max' };
const API_EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'extra_high', 'max'];

export type ModelOption = { id: string; name: string; efforts: readonly Effort[]; defaultEffort?: Effort | undefined };
export type ProviderGroup = { provider: string; name: string; models: readonly ModelOption[]; acceptsOther: boolean; problem: string | null };

export const providerName = (provider: string): string => NAMES[provider] ?? provider;

/** Leaves out the providers without an account. An older agentd does not name them, so all of them stay with their problem. */
export function providerGroups({ api, cli, agents, connected }: Overview): ProviderGroup[] {
  const clis = [...cli, ...agents].map(({ provider, name, path, signedIn, models }): ProviderGroup => ({
    provider,
    name,
    models,
    acceptsOther: false,
    problem: path === null ? 'Not installed on the computer' : signedIn === false ? 'Not signed in on the computer' : null,
  }));
  const apis = api.map(({ provider, name, model, effort, key, problem }): ProviderGroup => ({
    provider,
    name: NAMES[provider] ?? name ?? provider,
    models: model ? [{ id: model, name: model, efforts: provider === 'gemini' ? [] : API_EFFORTS, defaultEffort: effort }] : [],
    acceptsOther: true,
    problem: problem ?? (key && !key.configured ? 'No API key on the computer' : null),
  }));
  return [...clis, ...apis].filter(({ provider }) => connected?.includes(provider) ?? true).sort((one, other) => Number(one.problem !== null) - Number(other.problem !== null));
}

export function selectionText(selection: Pick<Selection, 'provider'> & { model?: string | null | undefined } | null, groups: readonly ProviderGroup[] = []): string {
  if (!selection) return 'Model';
  const known = groups.find(({ provider }) => provider === selection.provider)?.models.find(({ id }) => id === selection.model);
  return known?.name ?? selection.model ?? providerName(selection.provider);
}
