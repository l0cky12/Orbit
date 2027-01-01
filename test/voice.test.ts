import { describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import type { ModelRequest, Provider } from '../src/provider.js';
import { makeHome, startInProcess } from './helpers.js';
import { gate } from './cast.js';
import { delta, failing, sse, startServer, type Responder } from './model-server.js';

const says = (text: string): Provider & { requests: ModelRequest[] } => {
  const requests: ModelRequest[] = [];
  return {
    requests,
    async complete(request) {
      requests.push(request);
      return { model: 'stub', content: [{ type: 'text', text }], stopReason: 'end_turn', stopDetail: '', usage: { contextTokens: 0, outputTokens: 0 } };
    },
  };
};

const audio = (bytes: Buffer): Responder => (response) => response.writeHead(200, { 'content-type': 'audio/pcm' }).end(bytes);

async function download(url: string, token: string, body: unknown): Promise<Response> {
  return fetch(`${url}/v1/voice/speech`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

describe('the shared dictionary', () => {
  it('saves words, respells the same word, and keeps them after a restart', async ({ expect }) => {
    const home = makeHome();
    const first = await startInProcess(home);
    expect(await first.api.call('GET', '/v1/dictionary')).toEqual({ words: [] });
    expect(await first.api.call('POST', '/v1/dictionary', { words: ['type script', ' Ada   Lovelace ', 'C#', 'C'] })).toEqual({ words: ['Ada Lovelace', 'C', 'C#', 'type script'] });
    expect(await first.api.call('POST', '/v1/dictionary', { words: ['TypeScript'] })).toEqual({ words: ['Ada Lovelace', 'C', 'C#', 'TypeScript'] });
    expect(await first.api.call('DELETE', `/v1/dictionary/${encodeURIComponent('C#')}`)).toEqual({ removed: true });
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await api.call('GET', '/v1/dictionary')).toEqual({ words: ['Ada Lovelace', 'C', 'TypeScript'] });
  });

  it('refuses secrets, empty words and too many words, and saves none of them', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    await expect(api.call('POST', '/v1/dictionary', { words: ['Skydocked', '4242 4242 4242 4242'] })).rejects.toThrow('a payment card number');
    await expect(api.call('POST', '/v1/dictionary', { words: ['...'] })).rejects.toThrow('must contain a letter');
    await expect(api.call('POST', '/v1/dictionary', { words: ['one, two'] })).rejects.toThrow('must not contain a comma');
    await api.call('POST', '/v1/dictionary', { words: Array.from({ length: 500 }, (_, index) => `word${index}`) });
    await expect(api.call('POST', '/v1/dictionary', { words: ['one more'] })).rejects.toThrow('at most 500 words');
    const { words } = await api.call<{ words: string[] }>('GET', '/v1/dictionary');
    expect(words).toHaveLength(500);
    expect(words).not.toContain('one more');
  });
});

describe('the personal dictionary of the app', () => {
  it.each([['TypeScript', 'type script', 1], ['Wi-Fi', 'wifi', 1], ['ﬁle', 'FILE', 1], ['C#', 'C', 2], ['C++', 'C', 2], ['José', 'Jose', 2]])('counts %s and %s as %i, like the app does', async (one, other, count) => {
    const { api } = await startInProcess(makeHome());
    const { words } = await api.call<{ words: string[] }>('POST', '/v1/dictionary', { words: [one, other] });
    expect(words).toHaveLength(count);
  });
});

describe('transcript cleanup', () => {
  const spoken = { transcript: 'meet on monday scratch that tuesday', draft: 'Hi Ada,', words: ['Ada'], cue: 'scratch that' };

  it('uses examples and skips thinking only for default Qwen3 cleanup on Ollama', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'Meet on Tuesday.' }, 'stop'), '[DONE]'));
    const { api } = await startInProcess(makeHome({ providers: [{ kind: 'ollama', baseURL: server.url }] }));
    const selection = { provider: 'ollama', model: 'qwen3:1.7b' };
    const edit = (more: object) => api.call('POST', '/v1/voice/cleanup', { ...spoken, selection, ...more });
    expect(await edit({})).toEqual({ text: 'Meet on Tuesday.' });
    await edit({ instructions: 'Write in French.' });
    await edit({ selection: { ...selection, effort: 'high' } });
    await edit({ selection: { ...selection, model: 'qwen2.5:0.5b' } });
    const [quick, custom, explicit, other] = server.received.map(({ body }) => body);
    expect(quick).toMatchObject({ temperature: 0, reasoning_effort: 'none' });
    const messages = quick?.messages as { role: string; content: string }[];
    expect(messages.some(({ role }) => role === 'assistant')).toBe(true);
    expect(JSON.parse(messages.at(-1)!.content)).toEqual(spoken);
    expect(JSON.stringify(messages.slice(0, -1))).not.toContain('Ada');
    expect(custom?.messages).toHaveLength(2);
    expect(JSON.stringify(custom?.messages)).toContain('Write in French.');
    expect(explicit?.reasoning_effort).toBe('high');
    for (const body of [custom, other]) expect(body).not.toHaveProperty('reasoning_effort');
    for (const body of [custom, explicit, other]) expect(body).not.toHaveProperty('temperature');
  });

  it('does not retry Anthropic rate limits during cleanup', async ({ expect }) => {
    const server = await startServer(failing(429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }));
    const home = makeHome({ provider: { kind: 'fake' }, providers: [{ kind: 'anthropic', baseURL: server.url }] }, { ANTHROPIC_API_KEY: 'sk-test-key-123' });
    const { api } = await startInProcess(home);
    const selection = { provider: 'anthropic', model: 'claude-opus-5-6' };
    await expect(api.call('POST', '/v1/voice/cleanup', { ...spoken, selection })).rejects.toThrow('Claude is rate limited');
    expect(server.received).toHaveLength(1);
  });

  it('sends the transcript, the draft, the words and the cue as data, and stores nothing', async ({ expect }) => {
    const provider = says(' Meet on Tuesday. ');
    const { api } = await startInProcess(makeHome(), provider);
    expect(await api.call('POST', '/v1/voice/cleanup', spoken)).toEqual({ text: 'Meet on Tuesday.' });
    const [request] = provider.requests;
    expect(request).toMatchObject({ tools: [], allowTools: false, messages: [{ role: 'user', content: [{ type: 'text' }] }] });
    const [message] = request?.messages ?? [];
    expect(message?.content.map((block) => (block.type === 'text' ? JSON.parse(block.text) as unknown : null))).toEqual([spoken]);
    expect(request?.system).not.toContain('Ada');
    expect(await api.call('GET', '/v1/sessions')).toEqual({ sessions: [] });
  });

  it('replaces the built-in instructions with the user\'s own', async ({ expect }) => {
    const provider = says('ok');
    const { api } = await startInProcess(makeHome(), provider);
    await api.call('POST', '/v1/voice/cleanup', spoken);
    await api.call('POST', '/v1/voice/cleanup', { ...spoken, instructions: 'Write in French.' });
    const [builtIn, own] = provider.requests.map(({ system }) => system);
    expect(builtIn).toContain('Fix punctuation');
    expect(own).toContain('Write in French.');
    expect(own).not.toContain('Fix punctuation');
  });

  it('hides saved secrets, also where the draft is cut, keeps emoji whole, and accepts a word that is longer than a dictionary word', async ({ expect }) => {
    const provider = says('ok');
    const secret = `review-secret-${'7Q2M9K4X'.repeat(2_500)}8P6N`;
    const { api } = await startInProcess(makeHome({}, { REVIEW_KEY: secret }), provider);
    const word = 'long '.repeat(18).trim();
    await api.call('POST', '/v1/voice/cleanup', { transcript: 'use this', draft: `${secret} ${'a'.repeat(985)}`, words: [word] });
    await api.call('POST', '/v1/voice/cleanup', { transcript: 'and now', draft: `Key: ${secret}` });
    await api.call('POST', '/v1/voice/cleanup', { transcript: 'and then', draft: `😀${'a'.repeat(999)}` });
    const sent = JSON.stringify(provider.requests);
    expect(sent).not.toContain('8P6N');
    expect(sent).toContain('😀');
    expect(sent).toContain('Key: [redacted:REVIEW_KEY]');
    expect(sent).toContain(word);
  });

  it('fails instead of returning an empty transcript, and refuses audio', async ({ expect }) => {
    const { api } = await startInProcess(makeHome(), says('  '));
    await expect(api.call('POST', '/v1/voice/cleanup', spoken)).rejects.toThrow('sent no text');
    await expect(api.call('POST', '/v1/voice/cleanup', { ...spoken, audio: 'UklGRg==' })).rejects.toThrow('audio');
  });
});

describe('hosted speech', () => {
  const samples = Buffer.from([1, 0, 2, 0]);
  const KEYS = { XAI_API_KEY: 'xai-test-key-123', GEMINI_API_KEY: 'gemini-test-key-123', ELEVENLABS_API_KEY: 'eleven-test-key-123', DEEPGRAM_API_KEY: 'deepgram-test-key' };
  const homeOf = (provider: object, key: Record<string, string>) => makeHome({ provider: { kind: 'fake' }, providers: [provider] }, key);

  const mockSpeech = async (answer: (request: Request) => Response, keys: Record<string, string> = {}) => {
    const asked: Request[] = [];
    const speechFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      asked.push(request);
      return answer(request);
    };
    const { daemon, api } = await startInProcess(makeHome({}, keys), new FakeProvider(), { speechFetch });
    const ask = (provider: string, text = 'Hello.') => download(daemon.url, daemon.token, { provider, text });
    return { api, ask, asked, daemon, url: daemon.url, token: daemon.token };
  };

  it('asks xAI for raw samples and passes them on', async ({ expect }) => {
    const server = await startServer(audio(samples));
    const { daemon } = await startInProcess(homeOf({ kind: 'xai', baseURL: server.url }, { XAI_API_KEY: 'xai-test-key-123' }));
    const response = await download(daemon.url, daemon.token, { provider: 'xai', text: 'Hello.' });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(samples);
    expect(server.received).toMatchObject([{
      url: '/v1/tts',
      headers: { authorization: 'Bearer xai-test-key-123' },
      body: { text: 'Hello.', voice_id: 'eve', language: 'auto', output_format: { codec: 'pcm', sample_rate: 24_000 } },
    }]);
  });

  it.for([
    ['xai', 'rex', 'https://api.x.ai/v1/tts', { voice_id: 'rex' }],
    ['gemini', 'Puck', 'https://generativelanguage.googleapis.com/v1beta/interactions', { generation_config: { speech_config: [{ voice: 'Puck' }] } }],
    ['elevenlabs', 'CwhRBWXzGAHq8TQ4Fs17', 'https://api.elevenlabs.io/v1/text-to-speech/CwhRBWXzGAHq8TQ4Fs17/stream?output_format=pcm_24000', {}],
    ['deepgram', 'aura-2-draco-en', 'https://api.deepgram.com/v1/speak?model=aura-2-draco-en&encoding=linear16&sample_rate=24000&container=none', {}],
  ] as const)('asks %s for the voice of the Bot, and refuses one that would change the address', async ([provider, voice, url, body], { expect }) => {
    const { daemon, asked } = await mockSpeech(() => new Response(samples), KEYS);
    await download(daemon.url, daemon.token, { provider, voice, text: 'Hello.' });
    expect(asked[0]?.url).toBe(url);
    expect(await asked[0]?.json()).toMatchObject(body);
    const response = await download(daemon.url, daemon.token, { provider, voice: '../../v1/user?x=', text: 'Hello.' });
    expect(response.status).toBe(400);
    expect(asked).toHaveLength(1);
  });

  it('pays for the sample of a voice once, also when two plays overlap and after a restart', async ({ expect }) => {
    const home = makeHome({}, KEYS);
    const asked: string[] = [];
    const speechFetch: typeof fetch = async (input) => {
      asked.push(new Request(input).url);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return new Response(samples);
    };
    const first = await startInProcess(home, new FakeProvider(), { speechFetch });
    const play = async ({ url, token }: { url: string; token: string }, voice: string) => {
      const response = await fetch(`${url}/v1/voice/sample`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ provider: 'deepgram', voice }) });
      return Buffer.from(await response.arrayBuffer());
    };
    expect(await Promise.all([play(first.daemon, 'aura-2-draco-en'), play(first.daemon, 'aura-2-draco-en')])).toEqual([samples, samples]);
    await play(first.daemon, 'aura-2-draco-en');
    expect(asked).toHaveLength(1);
    await play(first.daemon, 'aura-2-luna-en');
    expect(asked).toHaveLength(2);
    await first.daemon.stop();
    const second = await startInProcess(home, new FakeProvider(), { speechFetch });
    expect(await play(second.daemon, 'aura-2-draco-en')).toEqual(samples);
    expect(asked).toHaveLength(2);
  });

  it('does not keep a sample that failed', async ({ expect }) => {
    let working = false;
    const { api, daemon, asked } = await mockSpeech(() => (working ? new Response(samples) : Response.json({ error: 'busy' }, { status: 503 })), KEYS);
    const body = { provider: 'xai', voice: 'ara' };
    await expect(api.call('POST', '/v1/voice/sample', body)).rejects.toThrow('503');
    working = true;
    const response = await fetch(`${daemon.url}/v1/voice/sample`, { method: 'POST', headers: { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.status).toBe(200);
    expect(asked).toHaveLength(2);
  });

  it('lists the voices of each account with a key, by their own names, and leaves out one that does not answer', async ({ expect }) => {
    const elevenlabs = (page: string | null) => (page
      ? { voices: [{ voice_id: 'mine', name: 'My clone' }], has_more: false, next_page_token: null }
      : { voices: [{ voice_id: 'CwhRBWXzGAHq8TQ4Fs17', name: 'Roger - Laid-Back, Casual, Resonant' }], has_more: true, next_page_token: 'two' });
    const { api, asked } = await mockSpeech(({ url }) => {
      if (url.includes('x.ai')) return Response.json({ error: 'down' }, { status: 500 });
      return Response.json(elevenlabs(new URL(url).searchParams.get('next_page_token')));
    }, KEYS);
    expect(await api.call('GET', '/v1/voice/voices')).toEqual({ voices: { elevenlabs: [{ id: 'CwhRBWXzGAHq8TQ4Fs17', name: 'Roger' }, { id: 'mine', name: 'My clone' }] } });
    expect(asked.map(({ method, url }) => [method, new URL(url).pathname]).sort()).toEqual([['GET', '/v1/tts/voices'], ['GET', '/v2/voices'], ['GET', '/v2/voices']]);
    const without = await mockSpeech(() => Response.json({}));
    expect(await without.api.call('GET', '/v1/voice/voices')).toEqual({ voices: {} });
    expect(without.asked).toEqual([]);
  });

  it('speaks with the default account of a chat provider, whose status says that it has a key', async ({ expect }) => {
    const { api, ask, asked } = await mockSpeech(({ url }) => (url.endsWith('/voices') ? Response.json({ voices: [{ voice_id: 'eve', name: 'Eve' }] }) : new Response(samples)));
    const { id } = await api.call<{ id: string }>('POST', '/v1/providers/xai/accounts', { action: 'add', label: 'Work', value: 'xai-work-key-1234' });
    await api.call('POST', '/v1/providers/xai/accounts', { action: 'default', id });
    const { api: chat } = await api.call<{ api: { provider: string; key: { configured: boolean } }[] }>('GET', '/v1/providers');
    expect(chat.find(({ provider }) => provider === 'xai')?.key.configured).toBe(true);
    expect((await ask('xai')).status).toBe(200);
    expect(await api.call('GET', '/v1/voice/voices')).toEqual({ voices: { xai: [{ id: 'eve', name: 'Eve' }] } });
    expect(asked.map(({ headers }) => headers.get('authorization'))).toEqual(['Bearer xai-work-key-1234', 'Bearer xai-work-key-1234']);
  });

  it('does not pass an error page on as samples', async ({ expect }) => {
    const page: Responder = (response) => response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<p>Sorry</p>');
    const server = await startServer(page);
    const { api } = await startInProcess(homeOf({ kind: 'xai', baseURL: server.url }, { XAI_API_KEY: 'xai-test-key-123' }));
    await expect(api.call('POST', '/v1/voice/speech', { provider: 'xai', text: 'Hello' })).rejects.toThrow('sent a malformed reply');
  });

  it('hides a saved secret that a model server repeats in its error', async ({ expect }) => {
    const server = await startServer(failing(500, { error: { message: 'cannot use other-secret-456' } }));
    const { api } = await startInProcess(homeOf({ kind: 'xai', baseURL: server.url }, { XAI_API_KEY: 'xai-test-key-123', OTHER_KEY: 'other-secret-456' }));
    await expect(api.call('POST', '/v1/voice/speech', { provider: 'xai', text: 'Hello.' })).rejects.toThrow('cannot use [redacted:OTHER_KEY]');
  });

  it('reads the samples out of a Gemini reply', async ({ expect }) => {
    const reply = { steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'audio', mime_type: 'audio/l16', data: samples.toString('base64') }] }] };
    const { ask, asked } = await mockSpeech(() => Response.json(reply), { GEMINI_API_KEY: 'gemini-test-key-123' });
    const response = await ask('gemini');
    expect(Buffer.from(await response.arrayBuffer())).toEqual(samples);
    expect(asked).toHaveLength(1);
    const [request] = asked as [Request];
    expect(request.url).toBe('https://generativelanguage.googleapis.com/v1beta/interactions');
    expect(request.headers.get('x-goog-api-key')).toBe('gemini-test-key-123');
    expect(await request.json()).toEqual({
      model: 'gemini-3.8-flash-tts',
      store: false,
      input: [{ type: 'user_input', content: [{ type: 'text', text: 'Hello.' }] }],
      response_format: { type: 'audio', mime_type: 'audio/l16', sample_rate: 24_000 },
      generation_config: { speech_config: [{ voice: 'Kore' }] },
    });
  });

  it.for([
    {
      provider: 'elevenlabs',
      url: 'https://api.elevenlabs.io/v1/text-to-speech/JBFqnCBsd6RMkjVDRZzb/stream?output_format=pcm_24000',
      authHeader: 'xi-api-key',
      prefix: '',
      contentType: 'application/octet-stream',
      body: { text: 'Hello.', model_id: 'eleven_flash_v2_5' },
    },
    {
      provider: 'deepgram',
      url: 'https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=linear16&sample_rate=24000&container=none',
      authHeader: 'authorization',
      prefix: 'Token ',
      contentType: 'audio/l16;rate=24000',
      body: { text: 'Hello.' },
    },
  ])('returns headerless PCM from $provider using a key saved for speech', async ({ provider, url, authHeader, prefix, contentType, body }, { expect }) => {
    const key = `test-${provider}-key`;
    const { api, ask, asked } = await mockSpeech(() => new Response(samples, { headers: { 'content-type': contentType } }));
    const save = await api.call('PUT', `/v1/speech-providers/${provider}/key`, { value: key });
    expect(JSON.stringify(save)).not.toContain(key);
    const response = await ask(provider);
    expect(response.status).toBe(200);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(samples);
    expect(asked).toHaveLength(1);
    const [request] = asked as [Request];
    expect(request).toMatchObject({ url, method: 'POST', redirect: 'manual' });
    expect(request.headers.get(authHeader)).toBe(prefix + key);
    expect(await request.json()).toEqual(body);
    await api.call('DELETE', `/v1/speech-providers/${provider}/key`);
    expect((await ask(provider)).status).toBe(502);
    expect(asked).toHaveLength(1);
  });

  it.for([
    [401, 'rejected the API key'],
    [402, 'insufficient credits'],
    [429, 'is limiting requests'],
    [307, 'failed with HTTP 307'],
  ] as const)('reports HTTP %i and redacts credentials', async ([status, complaint], { expect }) => {
    const key = 'eleven-test-key-123';
    const { ask, asked } = await mockSpeech(
      () => Response.json({ error: { message: `key ${key}` } }, { status, headers: { 'retry-after': key, location: 'https://elsewhere.invalid/' } }),
      { ELEVENLABS_API_KEY: key },
    );
    const response = await ask('elevenlabs', `Hello, ${key}.`);
    expect(response.status).toBe(502);
    const result = await response.text();
    expect(result).toContain(complaint);
    expect(result).not.toContain(key);
    expect(asked).toHaveLength(1);
    const [request] = asked as [Request];
    expect(request.redirect).toBe('manual');
    expect(await request.json()).toMatchObject({ text: 'Hello, [redacted:ELEVENLABS_API_KEY].' });
  });

  it('cuts off an audio response that stalls after sending samples', async ({ expect, onTestFinished }) => {
    const deadline = new AbortController();
    const { ask, asked } = await mockSpeech((request) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(samples);
        request.signal.addEventListener('abort', () => controller.error(request.signal.reason), { once: true });
      },
      pull() {
        deadline.abort(new Error('local test deadline'));
      },
    }), { headers: { 'content-type': 'audio/l16;rate=24000' } }), { DEEPGRAM_API_KEY: 'deepgram-test-key' });
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === 60_000 ? deadline.signal : timeout(ms));
    onTestFinished(() => spy.mockRestore());
    const response = await ask('deepgram');
    expect(response.status).toBe(502);
    expect(await response.text()).toContain('did not answer in time');
    expect(asked).toHaveLength(1);
    expect(asked[0]?.signal.aborted).toBe(true);
  });

  it.for([
    ['a mislabeled WAV container', 'application/octet-stream', Buffer.from('RIFF0000WAVEfmt ')],
    ['an incomplete sample', 'audio/l16;rate=24000', Buffer.from([1])],
  ] as const)('refuses %s instead of passing it off as PCM', async ([, contentType, bytes], { expect }) => {
    const { ask } = await mockSpeech(() => new Response(bytes, { headers: { 'content-type': contentType } }), { DEEPGRAM_API_KEY: 'deepgram-test-key' });
    const response = await ask('deepgram');
    expect(response.status).toBe(502);
    expect(await response.text()).toContain('sent a malformed reply');
  });

  it('passes the sound of a service on while it still arrives', async ({ expect }) => {
    const held = gate();
    const { url, token, asked } = await mockSpeech(() => new Response(new ReadableStream({
      async start(controller) {
        controller.enqueue(samples);
        await held.opened;
        controller.enqueue(samples);
        controller.close();
      },
    }), { headers: { 'content-type': 'audio/l16;rate=24000' } }), { DEEPGRAM_API_KEY: 'deepgram-test-key' });
    const ask = (provider: string) => fetch(`${url}/v1/voice/speech?stream=1`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ provider, text: 'Hello.', ...(provider === 'deepgram' && { voice: 'aura-2-zeus-en' }) }),
    });
    const response = await ask('deepgram');
    expect(asked[0]?.url).toBe('https://api.deepgram.com/v1/speak?model=aura-2-zeus-en&encoding=linear16&sample_rate=24000&container=none');
    const reader = response.body!.getReader();
    expect(Buffer.from((await reader.read()).value!)).toEqual(samples);
    held.open();
    expect(Buffer.from((await reader.read()).value!)).toEqual(samples);
    expect((await reader.read()).done).toBe(true);
    expect((await ask('elevenlabs')).status).toBe(502);
  });

  it('rejects an unsupported playback provider without using its transcription key', async ({ expect }) => {
    const { ask, asked } = await mockSpeech(() => new Response(samples), { OPENAI_API_KEY: 'openai-test-key' });
    expect((await ask('openai')).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('says what is wrong when the key is missing, the reply has no audio, or the server refuses', async ({ expect }) => {
    const server = await startServer(failing(200, { steps: [] }), failing(429, { error: { message: 'slow down' } }));
    const { api } = await startInProcess(homeOf({ kind: 'gemini', baseURL: server.url }, { GEMINI_API_KEY: 'gemini-test-key-123' }));
    const ask = (provider: string) => api.call('POST', '/v1/voice/speech', { provider, text: 'Hello.' });
    await expect(ask('xai')).rejects.toThrow('xai has no API key');
    await expect(ask('gemini')).rejects.toThrow('sent a malformed reply');
    await expect(ask('gemini')).rejects.toThrow('is limiting requests: slow down');
  });
});

it('asks the chosen model for a cleanup', async ({ expect }) => {
  const { api } = await startInProcess(makeHome(), new FakeProvider());
  await expect(api.call('POST', '/v1/voice/cleanup', { transcript: 'hello', selection: { provider: 'xai', model: 'grok-test' } })).rejects.toThrow('xai has no API key');
});
