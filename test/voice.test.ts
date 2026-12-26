import { describe, expect, it } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import type { ModelRequest, Provider } from '../src/provider.js';
import { makeHome, startInProcess } from './helpers.js';
import { failing, startServer, type Responder } from './model-server.js';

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
    await expect(api.call('POST', '/v1/dictionary', { words: ['Orbit', '4242 4242 4242 4242'] })).rejects.toThrow('a payment card number');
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
  const homeOf = (provider: object, key: Record<string, string>) => makeHome({ provider: { kind: 'fake' }, providers: [provider] }, key);

  it('asks xAI for raw samples and passes them on', async ({ expect }) => {
    const server = await startServer(audio(samples));
    const { daemon } = await startInProcess(homeOf({ kind: 'xai', baseURL: server.url }, { XAI_API_KEY: 'xai-test-key-123' }));
    const response = await download(daemon.url, daemon.token, { provider: 'xai', text: 'Hello.' });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(samples);
    expect(server.received).toMatchObject([{ url: '/v1/tts', headers: { authorization: 'Bearer xai-test-key-123' }, body: { text: 'Hello.', output_format: { codec: 'pcm', sample_rate: 24_000 } } }]);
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
    const reply = { steps: [{ type: 'thought' }, { type: 'model_output', content: [{ type: 'audio', data: samples.toString('base64') }] }] };
    const server = await startServer(failing(200, reply));
    const { daemon } = await startInProcess(homeOf({ kind: 'gemini', baseURL: server.url }, { GEMINI_API_KEY: 'gemini-test-key-123' }));
    const response = await download(daemon.url, daemon.token, { provider: 'gemini', text: 'Hello.' });
    expect(Buffer.from(await response.arrayBuffer())).toEqual(samples);
    expect(server.received).toMatchObject([{ url: '/v1/interactions', headers: { 'x-goog-api-key': 'gemini-test-key-123' }, body: { store: false, input: [{ content: [{ text: 'Hello.' }] }] } }]);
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
