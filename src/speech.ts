import { z } from 'zod';
import type { ApiKeys, FoundKey, KeyOwner, KeyStatus } from './api-keys.js';
import type { Providers } from './providers.js';
import { speak, speakInParts, type HostedSpeech, type SpeechRequest } from './voice/speech.js';
import { LISTED, listVoices, SAMPLE_LINE, VoiceSamples, type HostedVoice, type VoiceSample } from './voice/voices.js';

const MAX_SOUND_CHARS = 16_777_216;
export const MAX_TRANSCRIPTION_BYTES = MAX_SOUND_CHARS + 1_024;
const ANSWERS_WITHIN_MS = 180_000;
const LONGEST_COMPLAINT = 300;

export const SpeechProviderId = z.enum(['deepgram', 'elevenlabs', 'openai', 'xai']);
export type SpeechProviderId = z.infer<typeof SpeechProviderId>;
export const Transcription = z.strictObject({ provider: SpeechProviderId, sound: z.base64().min(1).max(MAX_SOUND_CHARS) });

type SpeechService = {
  name: string;
  model: string;
  apiKeyName: string;
  url: string;
  headers: (key: string) => Record<string, string>;
  body: (wav: Blob) => Blob | FormData;
  answer: z.ZodType<string>;
};

/* xAI ignores the fields that come after the file, so the file goes last. */
const form = (fields: Record<string, string>) => (wav: Blob) => {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) body.set(name, value);
  body.set('file', wav, 'dictation.wav');
  return body;
};
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const plainText = z.object({ text: z.string() }).transform(({ text }) => text);
const deepgramText = z
  .object({ results: z.object({ channels: z.tuple([z.object({ alternatives: z.tuple([z.object({ transcript: z.string() })], z.unknown()) })], z.unknown()) }) })
  .transform(({ results }) => results.channels[0].alternatives[0].transcript);

const SERVICES: Record<SpeechProviderId, SpeechService> = {
  deepgram: {
    name: 'Deepgram',
    model: 'nova-3',
    apiKeyName: 'DEEPGRAM_API_KEY',
    url: 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&detect_language=true',
    headers: (key) => ({ authorization: `Token ${key}`, 'content-type': 'audio/wav' }),
    body: (wav) => wav,
    answer: deepgramText,
  },
  elevenlabs: {
    name: 'ElevenLabs',
    model: 'scribe_v2',
    apiKeyName: 'ELEVENLABS_API_KEY',
    url: 'https://api.elevenlabs.io/v1/speech-to-text',
    headers: (key) => ({ 'xi-api-key': key }),
    body: form({ model_id: 'scribe_v2', tag_audio_events: 'false' }),
    answer: plainText,
  },
  openai: {
    name: 'OpenAI',
    model: 'gpt-transcribe',
    apiKeyName: 'OPENAI_API_KEY',
    url: 'https://api.openai.com/v1/audio/transcriptions',
    headers: bearer,
    body: form({ model: 'gpt-transcribe', response_format: 'json' }),
    answer: plainText,
  },
  xai: {
    name: 'xAI',
    model: 'grok-voice-transcribe-2.0',
    apiKeyName: 'XAI_API_KEY',
    url: 'https://api.x.ai/v1/stt',
    headers: bearer,
    body: form({ model: 'grok-voice-transcribe-2.0' }),
    answer: plainText,
  },
};

const ownerOf = (id: SpeechProviderId): KeyOwner & { apiKeyName: string } => ({ kind: id, apiKeyName: SERVICES[id].apiKeyName });
export const SPEECH_KEY_OWNERS = SpeechProviderId.options.map(ownerOf);

export type SpeechProviderView = { id: SpeechProviderId; name: string; model: string; key: KeyStatus | null };

const Complaint = z.union([
  z.object({ error: z.object({ message: z.string() }) }).transform(({ error }) => error.message),
  z.object({ error: z.string() }).transform(({ error }) => error),
  z.object({ err_msg: z.string() }).transform(({ err_msg }) => err_msg),
  z.object({ detail: z.object({ message: z.string() }) }).transform(({ detail }) => detail.message),
]);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

function refusalOf(name: string, status: number, answer: string, key: string): Error {
  if (status === 401 || status === 403) return new Error(`${name} refused the API key. Check it in Settings.`);
  if (status === 429) return new Error(`${name} is limiting requests or the account has no credit left. Try again later.`);
  const complaint = Complaint.safeParse(parseJson(answer)).data;
  return new Error(`${name} answered ${status}${complaint ? `: ${complaint.replaceAll(key, '[key]').slice(0, LONGEST_COMPLAINT)}` : ''}`);
}

export class SpeechProviders {
  readonly #keys: ApiKeys;
  readonly #fetch: typeof fetch;
  readonly #samples: VoiceSamples;

  constructor(keys: ApiKeys, home: string, request: typeof fetch = fetch) {
    this.#keys = keys;
    this.#samples = new VoiceSamples(home);
    this.#fetch = request;
  }

  async overview(): Promise<SpeechProviderView[]> {
    await this.#keys.ready();
    return SpeechProviderId.options.map((id) => this.view(id));
  }

  view(id: SpeechProviderId): SpeechProviderView {
    const { name, model } = SERVICES[id];
    return { id, name, model, key: this.#keys.status(ownerOf(id)) };
  }

  async changeKey(id: SpeechProviderId, value: string | null): Promise<void> {
    const { apiKeyName } = SERVICES[id];
    await (value === null ? this.#keys.remove(apiKeyName) : this.#keys.save(apiKeyName, value));
  }

  speak(providers: Providers, asked: z.infer<typeof SpeechRequest>, signal: AbortSignal): Promise<Buffer> {
    return speak(this.#accountOf(providers, asked.provider), asked, signal, this.#fetch);
  }

  speakInParts(providers: Providers, asked: z.infer<typeof SpeechRequest>, signal: AbortSignal): Promise<AsyncIterable<Buffer>> {
    return speakInParts(this.#accountOf(providers, asked.provider), asked, signal, this.#fetch);
  }

  /** The user can stop a sample early. The request goes on, so that the next Play has the sound and costs nothing. */
  sample(providers: Providers, { provider, voice }: VoiceSample): Promise<Buffer> {
    return this.#samples.get({ provider, voice }, async () => this.speak(providers, { provider, voice, text: SAMPLE_LINE }, new AbortController().signal));
  }

  /** The voices of each account that has a key. A provider that does not answer is left out. */
  async voices(providers: Providers): Promise<Partial<Record<HostedSpeech, HostedVoice[]>>> {
    const lists = await Promise.all(LISTED.map(async (provider) => {
      try {
        return [[provider, await listVoices(provider, this.#accountOf(providers, provider), this.#fetch)]] as const;
      } catch {
        return [];
      }
    }));
    return Object.fromEntries(lists.flat());
  }

  #accountOf(providers: Providers, provider: HostedSpeech) {
    if (provider === 'xai' || provider === 'gemini') return providers.account(provider);
    return { baseURL: new URL(SERVICES[provider].url).origin, key: this.#keyFor(provider) };
  }

  #keyFor(id: SpeechProviderId): FoundKey {
    const key = this.#keys.find(ownerOf(id));
    if (!key) throw new Error(`${SERVICES[id].name} has no API key. Add one under Settings, Voice.`);
    return key;
  }

  async transcribe({ provider, sound }: z.infer<typeof Transcription>, signal: AbortSignal): Promise<{ text: string }> {
    const { name, url, headers, body, answer } = SERVICES[provider];
    const { value: key } = this.#keyFor(provider);
    const wav = new Blob([Buffer.from(sound, 'base64')], { type: 'audio/wav' });
    const late = AbortSignal.timeout(ANSWERS_WITHIN_MS);
    const lost = (error: unknown) => {
      signal.throwIfAborted();
      throw new Error(late.aborted ? `${name} did not answer in time` : `${name} cannot be reached. Check the internet connection.`, { cause: error });
    };
    const response = await this.#fetch(url, { method: 'POST', headers: headers(key), body: body(wav), redirect: 'manual', signal: AbortSignal.any([signal, late]) }).catch(lost);
    const text = await response.text().catch(lost);
    if (!response.ok) throw refusalOf(name, response.status, text, key);
    const heard = answer.safeParse(parseJson(text));
    if (!heard.success) throw new Error(`${name} answered without a text`);
    return { text: heard.data };
  }
}
