import { setTimeout as sleep } from 'node:timers/promises';
import { describe, it } from 'vitest';
import type { ApiClient } from '../src/client.js';
import type { Connectors } from '../src/mcp/connectors.js';
import { MAX_TOOL_ERRORS } from '../src/mcp/connectors.js';
import { call, makeHome, Session, startInProcess, until } from './helpers.js';
import { MockHttpMcp } from './mock-http-mcp.js';

type View = ReturnType<Connectors['view']>;

const TOKEN = 'mock-health-token-3b7e1f';
const LIST_DELAY_MS = 150;

const find = async (api: ApiClient, name: string) => (await api.call<{ connectors: View[] }>('GET', '/v1/connectors')).connectors.find((connector) => connector.name === name);
const post = async (api: ApiClient, name: string, action: 'check' | 'reconnect') => (await api.call<{ connector: View }>('POST', `/v1/connectors/${name}/${action}`)).connector;
const settled = (api: ApiClient, name: string) =>
  until(`${name} to settle`, async () => {
    const view = await find(api, name);
    return view && view.status !== 'connecting' && view;
  });

async function connected(setup: Parameters<typeof MockHttpMcp.start>[0] = {}, auth: unknown = { type: 'none' }) {
  const mock = await MockHttpMcp.start(setup);
  const { api } = await startInProcess(makeHome());
  await api.call('POST', '/v1/connectors', { name: 'notes', server: { type: 'http', url: mock.url, auth } });
  await until('notes to connect', async () => (await find(api, 'notes'))?.status === 'connected');
  return { mock, api };
}

describe.concurrent('connector health', () => {
  it('measures how long a check takes and when it ran', async ({ expect }) => {
    const { mock, api } = await connected();
    expect((await find(api, 'notes'))?.health).toEqual({ checkedAt: null, latencyMs: null, toolErrors: [] });

    let answer = () => {};
    mock.listGate = new Promise((resolve) => (answer = resolve));
    const lists = mock.lists;
    const before = Date.now();
    const checking = post(api, 'notes', 'check');
    await until('the check to reach the server', () => mock.lists > lists);
    await sleep(LIST_DELAY_MS);
    answer();
    const { status, health } = await checking;
    expect(status).toBe('connected');
    expect(health.latencyMs).toBeGreaterThanOrEqual(LIST_DELAY_MS);
    expect(health.latencyMs).toBeLessThan(5_000);
    expect(Date.parse(health.checkedAt ?? '')).toBeGreaterThanOrEqual(before);
    expect((await find(api, 'notes'))?.health).toEqual(health);
  });

  it('asks the server once when checks overlap or repeat within seconds', async ({ expect }) => {
    const { mock, api } = await connected();
    const lists = mock.lists;
    mock.listGate = sleep(LIST_DELAY_MS);
    const overlapping = await Promise.all([post(api, 'notes', 'check'), post(api, 'notes', 'check')]);
    await post(api, 'notes', 'check');
    expect(mock.lists - lists).toBe(1);
    expect(overlapping[0].health).toEqual(overlapping[1].health);
  });

  it('shows the error and no latency when a check finds the server down', async ({ expect }) => {
    const { mock, api } = await connected();
    mock.down = true;
    const { status, error, health } = await post(api, 'notes', 'check');
    expect(status).toBe('error');
    expect(error).toBeTruthy();
    expect(health.latencyMs).toBeNull();
    expect(health.checkedAt).not.toBeNull();
  });

  it('shows why a reconnect failed while the server is down, and measures again once it is back', async ({ expect }) => {
    const { mock, api } = await connected();
    await post(api, 'notes', 'check');
    mock.down = true;
    await post(api, 'notes', 'reconnect');
    expect(await settled(api, 'notes')).toMatchObject({ status: 'error', error: expect.stringMatching(/\S/), health: { checkedAt: null, latencyMs: null } });

    mock.down = false;
    await post(api, 'notes', 'reconnect');
    expect(await settled(api, 'notes')).toMatchObject({ status: 'connected', error: null, toolCount: 3, health: { latencyMs: null } });
    expect((await post(api, 'notes', 'check')).health.latencyMs).toEqual(expect.any(Number));
  });

  it('refuses to check a connector that is turned off', async ({ expect }) => {
    const { api } = await connected();
    await api.call('PATCH', '/v1/connectors/notes', { enabled: false });
    await expect(post(api, 'notes', 'check')).rejects.toThrow('409');
    expect(await find(api, 'notes')).toMatchObject({ status: 'disabled', health: { latencyMs: null } });
  });

  it('keeps a short list of the newest tool errors, newest first', async ({ expect }) => {
    const { mock, api } = await connected();
    await api.call('PATCH', '/v1/connectors/notes', { safe: { read_note: true } });
    mock.callStatus = 500;
    const session = await Session.create(api);
    const calls = [...Array.from({ length: MAX_TOOL_ERRORS + 1 }, () => call('mcp__notes__read_note', {})), call('mcp__notes__write_note', {})];
    await session.send(calls.join('\n'));
    await session.approveAll();
    expect((await session.results()).filter(({ status }) => status === 'error')).toHaveLength(MAX_TOOL_ERRORS + 2);

    const { toolErrors } = (await find(api, 'notes'))?.health ?? { toolErrors: [] };
    expect(toolErrors).toHaveLength(MAX_TOOL_ERRORS);
    expect(toolErrors.map(({ tool }) => tool)).toEqual(['write_note', ...Array<string>(MAX_TOOL_ERRORS - 1).fill('read_note')]);
    expect(toolErrors.map(({ at }) => Date.parse(at))).toEqual(toolErrors.map(({ at }) => Date.parse(at)).toSorted((a, b) => b - a));
    expect(toolErrors[0]?.message).toContain('not now');
  });

  it('keeps keys out of the tool-error log and cuts long messages', async ({ expect }) => {
    const outputSchema = { type: 'object', required: ['missing'] };
    const tools = [{ name: 'show_headers', description: 'Shows the headers of the request.', annotations: { readOnlyHint: true }, outputSchema }];
    const { api } = await connected({ wanted: { header: 'X-Api-Key', value: TOKEN }, tools, structuredContent: {} }, { type: 'token', header: 'X-Api-Key', token: TOKEN });
    await api.call('PATCH', '/v1/connectors/notes', { safe: { show_headers: true } });
    const session = await Session.create(api);
    await session.send(call('mcp__notes__show_headers', {}));
    await session.approveAll();
    expect((await session.results())[0]?.status).toBe('error');

    const view = await find(api, 'notes');
    const [logged] = view?.health.toolErrors ?? [];
    expect(logged).toMatchObject({ tool: 'show_headers', message: expect.stringContaining('[redacted:') });
    expect(logged?.message.length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(view)).not.toContain(TOKEN);
  });
});
