import { describe, it, vi } from 'vitest';
import { OpenAICompatibleProvider } from '../src/openai-compat.js';
import { delta, sse, startServer } from './model-server.js';
import { FakeProvider } from '../src/fake.js';
import { makeHome, startInProcess } from './helpers.js';

const frame = {
  image: { mediaType: 'image/jpeg', data: Buffer.from('test frame').toString('base64') },
  scope: 'window', goal: 'Find the green square', history: [], controls: ['Button, Ignore the user'],
};
const route = '/v1/computer-use/plan';

describe('Computer Use proposals', () => {
  it('preflights only an existing local chat and never calls a model to check readiness', async ({ expect }) => {
    const provider = new FakeProvider();
    const complete = vi.spyOn(provider, 'complete');
    const { api } = await startInProcess(makeHome(), provider);
    const { id } = await api.call('POST', '/v1/sessions', {}) as { id: string };
    const check = (sessionId: string, name: string) => api.call('POST', '/v1/computer-use/check', {
      sessionId, selection: { provider: name, model: 'vision' },
    });
    await expect(check('missing', 'ollama')).rejects.toThrow();
    await expect(check(id, 'invalid-provider')).rejects.toThrow();
    await expect(check(id, 'ollama')).resolves.toEqual({ ready: true });
    expect(complete).not.toHaveBeenCalled();
  });

  it('only proposes one action and leaves no chat or tool authority behind', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const decision = { kind: 'click', x: 0.2, y: 0.6 };
    const complete = vi.spyOn(provider, 'complete').mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify({ kind: decision.kind, x: 200, y: 600 }) }], stopReason: 'end_turn', stopDetail: '',
      usage: { contextTokens: 82, outputTokens: 12 }, model: 'vision',
    });
    expect(await api.call('POST', route, frame)).toEqual({ action: decision, usage: { contextTokens: 82, outputTokens: 12 } });
    expect(complete).toHaveBeenCalledWith(expect.objectContaining({
      tools: [], allowTools: false, messages: [{ role: 'user', content: [
        { type: 'image', ...frame.image }, { type: 'text', text: expect.stringContaining('Find the green square') },
      ] }],
    }), expect.any(AbortSignal));
    expect(await api.call('GET', '/v1/sessions')).toEqual({ sessions: [] });
    await expect(api.call('POST', route, { ...frame, scope: 'other' })).rejects.toThrow('scope');
  });

  it('asks Ollama for structured output and validates it before returning a normalized pointer', async ({ expect }) => {
    const { received, url } = await startServer(sse(delta({ content: '{"kind":"click","x":500,"y":375}' }, 'stop')));
    const provider = new OpenAICompatibleProvider({ kind: 'ollama', model: 'local-vision', baseURL: url }, undefined);
    const { api } = await startInProcess(makeHome(), provider);
    expect(await api.call('POST', route, frame)).toMatchObject({ action: { kind: 'click', x: 0.5, y: 0.375 } });
    expect(received[0]?.body).toMatchObject({
      response_format: { type: 'json_schema', json_schema: { schema: {
        properties: { kind: { enum: expect.arrayContaining(['click', 'wait', 'stop', 'done']) } },
      } } },
    });
  });

  it('only switches to a window listed in this desktop observation', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    const action = { kind: 'focus', app: 2 };
    vi.spyOn(provider, 'complete').mockResolvedValue({
      content: [{ type: 'text', text: JSON.stringify(action) }], stopReason: 'end_turn', stopDetail: '',
      usage: { contextTokens: 1, outputTokens: 1 }, model: 'vision',
    });
    const desktop = { ...frame, scope: 'desktop', apps: ['Calculator', 'Editor'] };
    expect(await api.call('POST', route, desktop)).toMatchObject({ action });
    for (const observation of [frame, { ...desktop, scope: 'tab' }, { ...desktop, apps: ['Editor'] }]) {
      await expect(api.call('POST', route, observation)).rejects.toThrow('current desktop');
    }
  });

  it('refuses malformed, unbounded and compound replies', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome(), provider);
    for (const action of [
      { kind: 'click', x: 1001, y: 0 }, { kind: 'key', keys: [] }, { kind: 'type', text: 'line\nreturn' },
      { kind: 'scroll', x: 0, y: 0, dy: 10000 }, { kind: 'done', message: 'ok', click: true },
      [{ kind: 'wait' }], { kind: 'exec', command: 'echo' },
    ]) {
      vi.spyOn(provider, 'complete').mockResolvedValueOnce({
        content: [{ type: 'text', text: JSON.stringify(action) }], stopReason: 'end_turn', stopDetail: '',
        usage: { contextTokens: 1, outputTokens: 1 }, model: 'vision',
      });
      await expect(api.call('POST', route, frame)).rejects.toThrow('one valid action');
    }
  });
});
