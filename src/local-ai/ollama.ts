import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { parseJson } from '../provider.js';
import { PlanName } from '../selection.js';
import { sendLocal } from '../voice/local-api.js';
import { CONTEXT_TOKENS, FALLBACK, type Recommendation, type Trial } from './choose.js';

const QUICK_MS = 5_000;
const REGISTRY = 'https://registry.ollama.ai/v2/library';
const RECOMMENDATIONS = 'https://ollama.com/api/experimental/model-recommendations';

const Version = z.object({ version: z.string() });
const Me = z.object({ plan: PlanName.default('free') });
const SignIn = z.object({ signin_url: z.url({ protocol: /^https$/, hostname: /(^|\.)ollama\.com$/ }) });
const Recommendations = z.object({
  recommendations: z.array(z.object({ model: z.string(), vram_bytes: z.number().optional(), required_plan: z.string().optional() })).min(1),
});
const Tags = z.object({ models: z.array(z.object({ name: z.string() })) });
const Manifest = z.object({ layers: z.array(z.object({ size: z.number() })) });
const Pull = z.object({ status: z.string().optional(), error: z.string().optional(), digest: z.string().optional(), total: z.number().optional(), completed: z.number().optional() });
const Failure = z.object({ error: z.string() });
const Chat = z.object({
  message: z.object({ tool_calls: z.array(z.object({ function: z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()) }) })).default([]) }),
  prompt_eval_count: z.number().default(0), prompt_eval_duration: z.number().default(0), eval_count: z.number().default(0), eval_duration: z.number().default(0),
});

export type Account = { signedIn: true; plan: string } | { signedIn: false; url: string | null };

const REMINDER = {
  type: 'function',
  function: {
    name: 'create_reminder', description: 'Adds a reminder.',
    parameters: { type: 'object', properties: { text: { type: 'string' }, at: { type: 'string', description: 'Local time as YYYY-MM-DDTHH:MM' } }, required: ['text', 'at'] },
  },
};
/** Long enough to measure how quickly the model reads. */
const NOTES = Array.from({ length: 60 }, (_, i) => `Note ${i + 1}: the file for topic ${i + 1} is in folder ${i % 7}.`).join('\n');

/** The Ollama server at one address. */
export class Ollama {
  readonly origin: string;

  constructor(baseURL: string) {
    this.origin = new URL(baseURL).origin;
  }

  #ask(path: string, body: unknown, signal: AbortSignal, method = body === undefined ? 'GET' : 'POST'): Promise<Response> {
    if (body === undefined) return sendLocal(`${this.origin}${path}`, { method, signal, headers: {} });
    const text = JSON.stringify(body);
    // Node gives the body of a DELETE no length by itself, and Ollama then refuses the request.
    return sendLocal(`${this.origin}${path}`, { method, signal, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }, body: text });
  }

  async #read<T>(path: string, body: unknown, schema: z.ZodType<T>, signal: AbortSignal): Promise<T> {
    const response = await this.#ask(path, body, signal);
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`Ollama refused: ${(Failure.safeParse(answer).data?.error ?? `status ${response.status}`).slice(0, 300)}`);
    return schema.parse(answer);
  }

  /** Null when nothing answers. */
  version(): Promise<string | null> {
    return this.#read('/api/version', undefined, Version, AbortSignal.timeout(QUICK_MS)).then(({ version }) => version, () => null);
  }

  /** Ollama answers a signed-out computer with the page that connects it to an account. */
  async account(signal: AbortSignal = AbortSignal.timeout(QUICK_MS * 2)): Promise<Account> {
    const response = await this.#ask('/api/me', {}, signal);
    const answer: unknown = await response.json().catch(() => null);
    if (response.ok) return { signedIn: true, plan: Me.parse(answer).plan.toLowerCase() };
    if (response.status !== 401) throw new Error('Ollama could not check your account. Try again in a moment.');
    return { signedIn: false, url: SignIn.safeParse(answer).data?.signin_url ?? null };
  }

  async models(signal: AbortSignal): Promise<string[]> {
    return (await this.#read('/api/tags', undefined, Tags, signal)).models.map(({ name }) => name);
  }

  async pull(model: string, signal: AbortSignal, onProgress: (received: number, total: number) => void): Promise<void> {
    const response = await this.#ask('/api/pull', { model }, signal);
    if (!response.ok || !response.body) throw new Error(`Ollama could not download ${model}: status ${response.status}`);
    const layers = new Map<string, { total: number; completed: number }>();
    let last: z.infer<typeof Pull> = {};
    for await (const line of createInterface({ input: Readable.fromWeb(response.body) })) {
      const part = Pull.safeParse(parseJson(line)).data;
      if (!part) continue;
      last = part;
      if (last.error) throw new Error(`Ollama could not download ${model}: ${last.error.slice(0, 300)}`);
      if (!last.digest || !last.total) continue;
      layers.set(last.digest, { total: last.total, completed: last.completed ?? 0 });
      const all = [...layers.values()];
      onProgress(all.reduce((sum, { completed }) => sum + completed, 0), all.reduce((sum, { total }) => sum + total, 0));
    }
    if (last.status !== 'success') throw new Error(`the download of ${model} stopped before the end`);
  }

  async remove(model: string): Promise<void> {
    const { ok, status } = await this.#ask('/api/delete', { model }, AbortSignal.timeout(QUICK_MS), 'DELETE');
    if (!ok && status !== 404) throw new Error(`Ollama could not delete ${model}: status ${status}`);
  }

  async try(model: string, signal: AbortSignal): Promise<Trial> {
    const messages = [{ role: 'system', content: `You help with reminders.\n${NOTES}` }, { role: 'user', content: 'Remind me to water the plants on 12 January 2027 at 18:30.' }];
    const { message, ...spent } = await this.#read('/api/chat', { model, messages, tools: [REMINDER], stream: false, options: { num_ctx: CONTEXT_TOKENS } }, Chat, signal);
    const call = message.tool_calls[0]?.function;
    const perSecond = (count: number, nanoseconds: number) => (nanoseconds > 0 ? count / (nanoseconds / 1e9) : 0);
    return {
      calledTool: call?.name === 'create_reminder' && String(call.arguments.at).startsWith('2027-01-12T18:30'),
      promptPerSecond: perSecond(spent.prompt_eval_count, spent.prompt_eval_duration),
      tokensPerSecond: perSecond(spent.eval_count, spent.eval_duration),
    };
  }
}

/** How much Ollama will download for this model, or null when its registry does not say. */
/**
 * The models that Ollama recommends today. An Ollama that just started gives an old list until it has reached ollama.com, so its server is not asked.
 * The route is marked as experimental, so an answer that does not fit counts as none.
 */
export async function recommendedModels(): Promise<readonly Recommendation[]> {
  try {
    const { recommendations } = Recommendations.parse(await (await fetch(RECOMMENDATIONS, { signal: AbortSignal.timeout(QUICK_MS) })).json());
    return recommendations.map(({ model, vram_bytes, required_plan }) => ({ model, vramBytes: vram_bytes ?? null, requiredPlan: required_plan ?? null }));
  } catch {
    return FALLBACK;
  }
}

export async function downloadSize(model: string, signal: AbortSignal = AbortSignal.timeout(QUICK_MS)): Promise<number | null> {
  const [name, tag = 'latest'] = model.split(':');
  try {
    const { layers } = Manifest.parse(await (await fetch(`${REGISTRY}/${name}/manifests/${tag}`, { signal })).json());
    return layers.reduce((sum, { size }) => sum + size, 0);
  } catch {
    return null;
  }
}
