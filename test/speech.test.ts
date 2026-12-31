import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { startDaemon } from '../src/daemon.js';
import type { SpeechProviderView } from '../src/speech.js';
import { type Home, makeHome, onFileFinished } from './helpers.js';
import { startServer } from './model-server.js';

const keyOf = (id: string) => `dummy-${id}-key-0001`;
const SOUND = Buffer.from('RIFF not really a recording');
const NAMES = { deepgram: 'DEEPGRAM_API_KEY', elevenlabs: 'ELEVENLABS_API_KEY', openai: 'OPENAI_API_KEY', xai: 'XAI_API_KEY' };
const IDS = Object.keys(NAMES) as (keyof typeof NAMES)[];
const heard = (id: string, text: string) => (id === 'deepgram' ? { results: { channels: [{ alternatives: [{ transcript: text }] }] } } : { text });

async function start(home: Home, answer: (request: Request) => Response | Promise<Response>) {
  const asked: Request[] = [];
  const speechFetch = async (url: string | URL | Request, init?: RequestInit) => {
    const request = new Request(url, init);
    asked.push(request.clone());
    return answer(request);
  };
  const daemon = await startDaemon(home.path, { speechFetch });
  onFileFinished(() => daemon.stop().catch(() => {}));
  const api = new ApiClient(daemon.url, daemon.token);
  const transcribe = (provider: string) => api.call<{ text: string }>('POST', '/v1/transcriptions', { provider, sound: SOUND.toString('base64') });
  const save = (id: string) => api.call<SpeechProviderView>('PUT', `/v1/speech-providers/${id}/key`, { value: keyOf(id) });
  return { api, asked, transcribe, save };
}

const partsOf = async (request: Request) => {
  const form = await request.formData();
  const file = form.get('file') as File;
  return { names: [...form.keys()], model: form.get('model') ?? form.get('model_id'), sound: Buffer.from(await file.arrayBuffer()) };
};

describe('speech providers', () => {
  it('sends the recording and the saved key to each provider, and answers with the text alone', async ({ expect }) => {
    const { asked, transcribe, save } = await start(makeHome(), (request) => Response.json(heard(IDS.find((id) => request.url.includes(id === 'xai' ? 'x.ai' : id)) ?? '', 'hello there')));
    for (const id of IDS) {
      await save(id);
      expect(await transcribe(id)).toEqual({ text: 'hello there' });
    }
    expect(asked.map(({ redirect }) => redirect)).toEqual(IDS.map(() => 'manual'));
    const [deepgram, elevenlabs, openai, xai] = asked as [Request, Request, Request, Request];
    expect(deepgram.url).toBe('https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&detect_language=true');
    expect(deepgram.headers.get('authorization')).toBe(`Token ${keyOf('deepgram')}`);
    expect(deepgram.headers.get('content-type')).toBe('audio/wav');
    expect(Buffer.from(await deepgram.arrayBuffer())).toEqual(SOUND);
    expect(elevenlabs.url).toBe('https://api.elevenlabs.io/v1/speech-to-text');
    expect(elevenlabs.headers.get('xi-api-key')).toBe(keyOf('elevenlabs'));
    expect(await partsOf(elevenlabs)).toMatchObject({ model: 'scribe_v2', sound: SOUND });
    expect(openai.url).toBe('https://api.openai.com/v1/audio/transcriptions');
    expect(openai.headers.get('authorization')).toBe(`Bearer ${keyOf('openai')}`);
    expect(await partsOf(openai)).toMatchObject({ model: 'gpt-transcribe', sound: SOUND });
    expect(xai.url).toBe('https://api.x.ai/v1/stt');
    expect(xai.headers.get('authorization')).toBe(`Bearer ${keyOf('xai')}`);
    expect(await partsOf(xai)).toEqual({ names: ['model', 'file'], model: 'grok-voice-transcribe-2.0', sound: SOUND });
  });

  it('keeps each key encrypted, never shows it, and shares the OpenAI and xAI keys with the chat models', async ({ expect }) => {
    const { url } = await startServer();
    const models = ['anthropic', 'gemini', 'ollama', 'openai', 'openrouter', 'xai'].map((kind) => ({ kind, baseURL: url }));
    const home = makeHome({ providers: models }, { GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const { api, save } = await start(home, () => Response.json({}));
    const saved = () => JSON.parse(readFileSync(join(home.path, 'secrets.json'), 'utf8')) as Record<string, string>;
    for (const id of IDS) {
      const view = await save(id);
      expect(view).toMatchObject({ id, key: { name: NAMES[id], configured: true, source: 'provider-keys.enc' } });
      expect(JSON.stringify(view)).not.toContain(keyOf(id));
      expect(readFileSync(join(home.path, 'provider-keys.enc'), 'utf8')).not.toContain(keyOf(id));
    }
    expect(saved()).toEqual({ GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const chat = await api.call<{ api: { provider: string; key: { configured: boolean } | null }[] }>('GET', '/v1/providers');
    expect(chat.api.filter(({ provider, key }) => ['openai', 'xai'].includes(provider) && key?.configured)).toHaveLength(2);
    for (const id of IDS) await api.call('DELETE', `/v1/speech-providers/${id}/key`);
    expect(saved()).toEqual({ GOOGLE_OAUTH_CLIENT_ID: 'dummy-client-id' });
    const { providers } = await api.call<{ providers: SpeechProviderView[] }>('GET', '/v1/speech-providers');
    expect(providers.map(({ id, key }) => [id, key?.configured])).toEqual(IDS.map((id) => [id, false]));
  });

  it('sends nothing without a key', async ({ expect }) => {
    const { asked, transcribe } = await start(makeHome(), () => Response.json({ text: 'never' }));
    await expect(transcribe('deepgram')).rejects.toThrow('Deepgram has no API key');
    await expect(transcribe('someone-else')).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it.for([
    ['a refused key', () => Response.json({ err_code: 'INVALID_AUTH', err_msg: 'Invalid credentials.' }, { status: 401 }), 'refused the API key'],
    ['a used up account', () => new Response('', { status: 429 }), 'no credit left'],
    ['a complaint, without the key in it', () => Response.json({ err_msg: `bad sound for ${keyOf('deepgram')}` }, { status: 400 }), 'answered 400: bad sound for [key]'],
    ['an answer that is not JSON', () => new Response('<html>'), 'answered without a text'],
    ['a redirect, which it does not follow', () => new Response('', { status: 307, headers: { location: 'https://example.com' } }), 'answered 307'],
    ['a lost connection', () => Promise.reject(new TypeError('fetch failed')), 'cannot be reached'],
  ] as const)('explains %s', async ([, answer, reason], { expect }) => {
    const { transcribe, save } = await start(makeHome(), answer);
    await save('deepgram');
    await expect(transcribe('deepgram')).rejects.toThrow(reason);
  });
});
