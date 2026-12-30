import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { getJson, type ApiKey } from '../provider.js';
import { HostedSpeech, VoiceId } from './speech.js';

/** app/src/core/voice/voices.ts says the same line with the voices of this computer. */
export const SAMPLE_LINE = 'Hello, how are you today? How may I help you?';
export const VoiceSample = z.strictObject({ provider: HostedSpeech, voice: VoiceId });
export type VoiceSample = z.infer<typeof VoiceSample>;

/** Keeps the sound of each hosted voice, because a provider charges for every request. */
export class VoiceSamples {
  readonly #folder: string;
  readonly #making = new Map<string, Promise<Buffer>>();

  constructor(home: string) {
    this.#folder = join(home, 'voice-samples');
  }

  get(sample: VoiceSample, make: () => Promise<Buffer>): Promise<Buffer> {
    const name = createHash('sha256').update(JSON.stringify([sample.provider, sample.voice, SAMPLE_LINE])).digest('hex');
    const path = join(this.#folder, `${name}.pcm`);
    try {
      return Promise.resolve(readFileSync(path));
    } catch {
      // Nobody has played it yet.
    }
    const making = this.#making.get(name) ?? make().then((sound) => {
      this.#save(path, sound);
      return sound;
    }).finally(() => this.#making.delete(name));
    this.#making.set(name, making);
    return making;
  }

  #save(path: string, sound: Buffer) {
    const unfinished = `${path}.${randomUUID()}`;
    try {
      mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
      writeFileSync(unfinished, sound, { mode: 0o600 });
      renameSync(unfinished, path);
    } catch {
      // A full disk must not keep a sound from the user that they already paid for.
    }
  }
}

export type HostedVoice = { id: string; name: string };
type Account = { baseURL: string; key: ApiKey };

const LIST_WITHIN_MS = 10_000;
const XaiVoices = z.object({ voices: z.array(z.object({ voice_id: z.string(), name: z.string() })) });
const ElevenLabsVoices = z.object({
  voices: z.array(z.object({ voice_id: z.string(), name: z.string().nullish() })),
  has_more: z.boolean().default(false),
  next_page_token: z.string().nullish(),
});

/** These two give an account voices of its own. The app has the lists of the others. */
export const LISTED = ['xai', 'elevenlabs'] as const;

export async function listVoices(provider: (typeof LISTED)[number], { baseURL, key }: Account, request: typeof fetch): Promise<HostedVoice[]> {
  const signal = AbortSignal.timeout(LIST_WITHIN_MS);
  if (provider === 'xai') {
    const { voices } = await getJson({ url: `${baseURL}/tts/voices`, key, authorize: (value) => ({ authorization: `Bearer ${value}` }), signal }, XaiVoices, request);
    return voices.map(({ voice_id: id, name }) => ({ id, name }));
  }
  const found: HostedVoice[] = [];
  const seen = new Set<string>();
  let next = '';
  for (;;) {
    signal.throwIfAborted();
    const url = `${baseURL}/v2/voices?page_size=100&include_total_count=false${next && `&next_page_token=${encodeURIComponent(next)}`}`;
    const answer = await getJson({ url, key, authorize: (value) => ({ 'xi-api-key': value }), signal }, ElevenLabsVoices, request);
    // ElevenLabs writes its own description behind the name, as in "Roger - Laid-Back, Casual, Resonant".
    found.push(...answer.voices.map(({ voice_id: id, name }) => ({ id, name: name?.split(' - ')[0]?.trim() || id })));
    if (!answer.has_more) return found;
    next = answer.next_page_token ?? '';
    if (!next.trim() || seen.has(next)) throw new Error('ElevenLabs returned a missing or repeated page token before the voice list was complete.');
    seen.add(next);
  }
}
