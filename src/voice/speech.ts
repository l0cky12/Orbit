import { z } from 'zod';
import { malformed, parseJson, postJson, type Reply } from '../provider.js';
import type { Providers } from '../providers.js';

const MAX_AUDIO_BYTES = 32 * 1_048_576;

export const SpeechRequest = z.strictObject({ provider: z.enum(['xai', 'gemini']), text: z.string().trim().min(1).max(2_000) });

const GeminiSpeech = z.object({
  steps: z.array(z.object({ type: z.string(), content: z.array(z.object({ type: z.string(), data: z.base64().optional() })).default([]) })),
});

type Speech = { path: string; body(text: string): unknown; authorize(key: string): Record<string, string>; pcm(reply: Reply): Buffer | undefined };

const SPEECH: Record<z.infer<typeof SpeechRequest>['provider'], Speech> = {
  xai: {
    path: '/tts',
    body: (text) => ({ text, voice_id: 'eve', language: 'auto', output_format: { codec: 'pcm', sample_rate: 24_000 } }),
    authorize: (key) => ({ authorization: `Bearer ${key}` }),
    pcm: ({ type, bytes }) => (/^(text\/|application\/json)/i.test(type) ? undefined : bytes),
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
      return audio?.data === undefined ? undefined : Buffer.from(audio.data, 'base64');
    },
  },
};

/** Returns the spoken text as 24 kHz mono 16-bit little-endian samples. */
export async function speak(providers: Providers, { provider, text }: z.infer<typeof SpeechRequest>, signal: AbortSignal): Promise<Buffer> {
  const { path, body, authorize, pcm } = SPEECH[provider];
  const { baseURL, key } = providers.account(provider);
  const reply = await postJson({ url: `${baseURL}${path}`, key, authorize, signal, body: body(text) }, MAX_AUDIO_BYTES);
  const samples = pcm(reply);
  if (!samples || samples.length === 0 || samples.length % 2 !== 0) throw malformed(new URL(baseURL).host);
  return samples;
}
