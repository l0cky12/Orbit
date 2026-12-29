import { z } from 'zod';
import { malformed, parseJson, postJson, postStream, type ApiKey, type Reply } from '../provider.js';

const MAX_AUDIO_BYTES = 32 * 1_048_576;
const SPEAK_WITHIN_MS = 60_000;

export const SpeechRequest = z.strictObject({ provider: z.enum(['xai', 'gemini', 'elevenlabs', 'deepgram']), text: z.string().trim().min(1).max(2_000) });

const GeminiSpeech = z.object({
  steps: z.array(z.object({ type: z.string(), content: z.array(z.object({ type: z.string(), data: z.base64().optional(), mime_type: z.string().optional() })).default([]) })),
});

function rawPcm({ type, bytes }: Reply): Buffer | undefined {
  const format = type.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return ['', 'audio/pcm', 'audio/l16', 'application/octet-stream'].includes(format) ? bytes : undefined;
}

/** `streams` marks a service that answers with plain samples, which can be played before the last one arrives. */
type Speech = { path: string; body(text: string): unknown; authorize(key: string): Record<string, string>; pcm(reply: Reply): Buffer | undefined; streams?: true };

const SPEECH: Record<z.infer<typeof SpeechRequest>['provider'], Speech> = {
  xai: {
    path: '/tts',
    body: (text) => ({ text, voice_id: 'eve', language: 'auto', output_format: { codec: 'pcm', sample_rate: 24_000 } }),
    authorize: (key) => ({ authorization: `Bearer ${key}` }),
    pcm: rawPcm,
    streams: true,
  },
  gemini: {
    path: '/interactions',
    body: (text) => ({
      model: 'gemini-3.8-flash-tts',
      store: false,
      input: [{ type: 'user_input', content: [{ type: 'text', text }] }],
      response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24_000 },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    }),
    authorize: (key) => ({ 'x-goog-api-key': key }),
    pcm({ bytes }) {
      const { data } = GeminiSpeech.safeParse(parseJson(bytes.toString('utf8')));
      const audio = data?.steps.flatMap(({ type, content }) => (type === 'model_output' ? content : [])).findLast(({ type }) => type === 'audio');
      return audio?.data === undefined ? undefined : rawPcm({ type: audio.mime_type ?? '', bytes: Buffer.from(audio.data, 'base64') });
    },
  },
  elevenlabs: {
    path: '/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/stream?output_format=pcm_24000',
    body: (text) => ({ text, model_id: 'eleven_flash_v2_5' }),
    authorize: (key) => ({ 'xi-api-key': key }),
    pcm: rawPcm,
    streams: true,
  },
  deepgram: {
    path: '/v1/speak?model=aura-2-thalia-en&encoding=linear16&sample_rate=24000&container=none',
    body: (text) => ({ text }),
    authorize: (key) => ({ authorization: `Token ${key}` }),
    pcm: rawPcm,
    streams: true,
  },
};

/** Returns the spoken text as 24 kHz mono 16-bit little-endian samples. */
export async function speak(
  { baseURL, key }: { baseURL: string; key: ApiKey },
  { provider, text }: z.infer<typeof SpeechRequest>,
  signal: AbortSignal,
  request: typeof fetch,
): Promise<Buffer> {
  const { path, body, authorize, pcm } = SPEECH[provider];
  const host = new URL(baseURL).host;
  const deadline = AbortSignal.timeout(SPEAK_WITHIN_MS);
  const reply = await postJson(
    { url: `${baseURL}${path}`, key, authorize, signal: AbortSignal.any([signal, deadline]), body: body(text) },
    MAX_AUDIO_BYTES,
    request,
  ).catch((error: unknown) => {
    signal.throwIfAborted();
    if (deadline.aborted) throw new Error(`${host} did not answer in time`);
    throw error;
  });
  const samples = pcm(reply);
  if (!samples || samples.length === 0 || samples.length % 2 !== 0) throw malformed(host);
  if (samples.toString('latin1', 0, 4) === 'RIFF' && samples.toString('latin1', 8, 12) === 'WAVE') throw malformed(host);
  return samples;
}

/** The same samples in parts, as the service sends them. A failure before the first part is thrown before anything is given. */
export async function speakInParts(
  account: { baseURL: string; key: ApiKey },
  asked: z.infer<typeof SpeechRequest>,
  signal: AbortSignal,
  request: typeof fetch,
): Promise<AsyncIterable<Buffer>> {
  const { path, body, authorize, streams } = SPEECH[asked.provider];
  if (!streams) {
    const whole = await speak(account, asked, signal, request);
    return (async function* () {
      yield whole;
    })();
  }
  const { host } = new URL(account.baseURL);
  const within = AbortSignal.any([signal, AbortSignal.timeout(SPEAK_WITHIN_MS)]);
  const { type, chunks } = await postStream({ url: `${account.baseURL}${path}`, key: account.key, authorize, signal: within, body: body(asked.text) }, MAX_AUDIO_BYTES, request);
  if (rawPcm({ type, bytes: Buffer.alloc(0) }) === undefined) throw malformed(host);
  const parts = chunks[Symbol.asyncIterator]();
  const first = await parts.next();
  if (first.done || first.value.toString('latin1', 0, 4) === 'RIFF') throw malformed(host);
  return (async function* () {
    yield first.value;
    for (let part = await parts.next(); !part.done; part = await parts.next()) yield part.value;
  })();
}
