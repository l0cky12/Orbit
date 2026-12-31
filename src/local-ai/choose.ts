import { bestGpus, type Computer } from './computer.js';

export type Recommendation = { model: string; vramBytes: number | null; requiredPlan: string | null };

const GB = 1e9;
/** What a Bot sends with its first message is about 18,500 tokens. Ollama gives a computer with less than 23 GiB of video memory 4,096. */
export const CONTEXT_TOKENS = 32_768;
/** The system and the open apps need memory too. */
const KEPT_FREE = 6 * GB;
const DISK_KEPT_FREE = 5 * GB;

/** From https://ollama.com/api/experimental/model-recommendations on 2026-12-30, for an Ollama that does not answer this question. */
export const FALLBACK: readonly Recommendation[] = [
  { model: 'glm-5.3-flash:cloud', vramBytes: null, requiredPlan: 'pro' },
  { model: 'qwen3.5:4b', vramBytes: 6 * GB, requiredPlan: null },
  { model: 'gemma4:12b', vramBytes: 11 * GB, requiredPlan: null },
  { model: 'qwen3.8:27b', vramBytes: 28 * GB, requiredPlan: null },
];

const isCloud = (model: string) => /[:-]cloud$/i.test(model);

/** The local models that this computer can hold, the largest first. Only a graphics card makes one quick enough, which `isSlow` says. */
export function localModels(recommendations: readonly Recommendation[], computer: Computer): { models: string[]; isSlow: boolean } {
  const local = recommendations.flatMap(({ model, vramBytes }) => (vramBytes && !isCloud(model) ? [{ model, vramBytes }] : []));
  const within = (room: number) => local.filter(({ vramBytes }) => vramBytes <= room).toSorted((a, b) => b.vramBytes - a.vramBytes).map(({ model }) => model);
  const quick = within(bestGpus(computer.gpus)?.memory ?? 0);
  if (quick.length > 0) return { models: quick, isSlow: false };
  // On the processor, each step up in size makes an answer slower, so only the smallest one gets a try.
  return { models: within(computer.memory - KEPT_FREE).slice(-1), isSlow: true };
}

export const hasRoom = (download: number, { freeDisk }: Pick<Computer, 'freeDisk'>) => freeDisk >= download + DISK_KEPT_FREE;

const PLANS = ['free', 'pro', 'max'];
const rankOf = (plan: string) => (PLANS.includes(plan) ? PLANS.indexOf(plan) : PLANS.indexOf('pro'));

/** Ollama lists its own first choice first. A team or an enterprise plan includes what Pro does. */
export const cloudModel = (recommendations: readonly Recommendation[], plan: string): string | null =>
  recommendations.find(({ model, requiredPlan }) => isCloud(model) && rankOf(requiredPlan ?? 'free') <= rankOf(plan))?.model ?? null;

const PREPARED = /^skydocked\/.+-(\d+)k$/;
/** Ollama takes the size of the context from the model, and the name tells it to Skydocked. */
export const preparedName = (model: string) => `skydocked/${model}-${CONTEXT_TOKENS / 1024}k`;
export function contextOf(model: string): number | undefined {
  const size = PREPARED.exec(model)?.[1];
  return size === undefined ? undefined : Number(size) * 1024;
}

export type Trial = { calledTool: boolean; promptPerSecond: number; tokensPerSecond: number };
const FIRST_MESSAGE_TOKENS = 18_500;
const LONGEST_WAIT_SECONDS = 90;
const SLOWEST_TOKENS = 8;

export const secondsToFirstWord = ({ promptPerSecond }: Trial) => Math.round(FIRST_MESSAGE_TOKENS / promptPerSecond);
export const isGoodEnough = (trial: Trial) => trial.calledTool && trial.tokensPerSecond >= SLOWEST_TOKENS && secondsToFirstWord(trial) <= LONGEST_WAIT_SECONDS;
