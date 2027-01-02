import { z } from 'zod';
import type { Overview } from '../api/schema';
import { providerName } from '../lib/models';

const UsageCall = z.object({
  at: z.string(),
  tokens: z.number().nullable(),
  estimated: z.boolean().catch(false),
  source: z.enum(['you', 'routine', 'bot', 'unknown']).catch('unknown'),
  botId: z.string().nullish(),
  routineId: z.string().nullish(),
  routineName: z.string().nullish(),
  provider: z.string().nullish(),
  model: z.string().nullish(),
});
export type UsageCall = z.infer<typeof UsageCall>;
export const Usage = z.object({ calls: z.array(UsageCall) });

const UsageLimit = z.object({ kind: z.enum(['bot', 'routine']), id: z.string(), tokens: z.number(), used: z.number() });
export type UsageLimit = z.infer<typeof UsageLimit>;
export const UsageLimits = z.object({ limits: z.array(UsageLimit), model: z.string().nullish() });

/** Monday to Sunday, the same week as in the desktop app. */
export function usageWeek(now: Date) {
  const today = (now.getDay() + 6) % 7;
  const days = Array.from({ length: 7 }, (_, index) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - today + index));
  return { days, today, start: days[0]!.toISOString(), end: new Date(now.getTime() + 1).toISOString() };
}
export type Week = ReturnType<typeof usageWeek>;

export type Grouping = 'bot' | 'model' | 'provider' | 'routine' | 'source';
export type UsageGroup = { key: string; name: string; tokens: number };
const SOURCES = { you: 'You', routine: 'Routines', bot: 'Bot to Bot', unknown: 'Unknown' } as const;

function groupOf(call: UsageCall, by: Grouping, bots: ReadonlyMap<string, string>, overview: Overview | undefined): Omit<UsageGroup, 'tokens'> {
  const { source, botId, routineId, routineName, provider, model } = call;
  const providerLabel = () => (provider ? ([...(overview?.cli ?? []), ...(overview?.agents ?? [])].find((each) => each.provider === provider)?.name ?? providerName(provider)) : 'Unknown provider');
  switch (by) {
    case 'source':
      return { key: source, name: SOURCES[source] };
    case 'bot':
      if (!botId) return { key: 'unknown', name: 'Unknown Bot' };
      return bots.has(botId) ? { key: `bot:${botId}`, name: bots.get(botId)! } : { key: 'deleted', name: 'Deleted Bots' };
    case 'routine':
      if (source === 'bot') return { key: 'bot', name: 'Bot to Bot' };
      if (source === 'you') return { key: 'none', name: 'Not from a routine' };
      if (!routineId) return { key: 'unknown', name: 'Unknown routine' };
      return routineName ? { key: `routine:${routineId}`, name: routineName } : { key: 'deleted', name: 'Deleted routines' };
    case 'provider':
      return { key: `provider:${provider}`, name: providerLabel() };
    case 'model':
      return { key: `model:${provider}:${model}`, name: `${model || 'Unknown model'} · ${providerLabel()}` };
  }
}

export function breakdown(calls: readonly UsageCall[], week: Week, by: Grouping, bots: ReadonlyMap<string, string>, overview?: Overview) {
  const groups = new Map<string, UsageGroup>();
  const daily = week.days.map(() => 0);
  let total = 0;
  let missing = 0;
  let isEstimated = false;
  for (const call of calls) {
    const at = Date.parse(call.at);
    let day = week.days.length - 1;
    while (day >= 0 && week.days[day]!.getTime() > at) day--;
    if (day < 0 || Number.isNaN(at)) continue;
    if (call.tokens === null) {
      missing++;
      continue;
    }
    isEstimated ||= call.estimated;
    const identity = groupOf(call, by, bots, overview);
    const group = groups.get(identity.key) ?? { ...identity, tokens: 0 };
    group.tokens += call.tokens;
    groups.set(identity.key, group);
    daily[day]! += call.tokens;
    total += call.tokens;
  }
  return { total, daily, missing, isEstimated, groups: [...groups.values()].sort((one, other) => other.tokens - one.tokens) };
}

/** 1,234,567 as "1.2M". Hermes on older phones has no compact number format. */
export function compact(tokens: number): string {
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']] as const) {
    if (tokens >= size * 0.9995) return `${(tokens / size).toFixed(tokens < size * 99.95 ? 1 : 0).replace(/\.0$/, '')}${unit}`;
  }
  return String(Math.round(tokens));
}

/** Reads "3M", "500k" or "1,000,000". Null means that it is not a number of tokens. */
export function tokensIn(text: string): number | null {
  const [, digits = '', unit = ''] = /^([\d.,\s]*\d)\s*([kmb]?)$/i.exec(text.trim()) ?? [];
  const bare = digits.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(bare)) return null;
  const tokens = Math.round(Number(bare) * ({ k: 1e3, m: 1e6, b: 1e9 }[unit.toLowerCase()] ?? 1));
  return tokens > 0 && Number.isSafeInteger(tokens) ? tokens : null;
}
