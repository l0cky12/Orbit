import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { WebSocketServer, type WebSocket } from 'ws';
import type { SlackSettings } from '../src/connectors/slack/apps.js';
import { onFileFinished, until } from './helpers.js';

export const ACME = { team: 'Acme', team_id: 'T0ACME', user_id: 'U0SKYDOCKED', bot_id: 'B0SKYDOCKED', url: 'https://acme.slack.com/' };
export const BETA = { team: 'Beta', team_id: 'T0BETA', user_id: 'U1SKYDOCKED', bot_id: 'B1SKYDOCKED', url: 'https://beta.slack.com/' };
export const ACME_BOT = 'xoxb-mock-acme-0123456789';
export const BETA_BOT = 'xoxb-mock-beta-0123456789';
export const APP_TOKEN = 'xapp-1-A0MOCK-0123456789';
export const SECOND_APP_TOKEN = 'xapp-1-A0MOCK-9876543210';
export const OTHER_APP_TOKEN = 'xapp-1-A0OTHER-0123456789';
const APPS: Record<string, string> = { [APP_TOKEN]: 'A0MOCK', [SECOND_APP_TOKEN]: 'A0MOCK', [OTHER_APP_TOKEN]: 'A0OTHER' };
export const SIGNING_SECRET = 'mock0signing0secret0123456789abcd';

const PING_MS = 200;
const CHANNELS = [
  { id: 'C0GENERAL', name: 'general', is_member: true },
  { id: 'C0DAILY', name: 'daily', is_member: true },
  { id: 'C0ALERTS', name: 'alerts', is_member: true },
];
const USERS: Record<string, { name: string; is_bot?: boolean }> = { U0ANA: { name: 'ana', is_bot: false }, U0BO: { name: 'bo', is_bot: false }, U0ROBOT: { name: 'robot', is_bot: true }, U0VAGUE: { name: 'vague' } };
const HISTORY = [
  { ts: '1700000003.000100', user: 'U0ANA', text: 'The deploy is green' },
  { ts: '1700000002.000100', user: 'U0BO', text: 'Lunch?' },
];

type Ask = { method: string; token: string; form: Record<string, string> };

export class MockSlack {
  readonly requests: Ask[] = [];
  readonly acks: string[] = [];
  readonly sockets: WebSocket[] = [];
  readonly refusals = new Map<string, string>();
  readonly channelLists = new Map<string, typeof CHANNELS>();
  readonly channelHistory = new Map<string, { ts: string; thread_ts?: string; text: string }[]>();
  readonly dropReplies = new Set<string>();
  readonly #held = new Map<string, Promise<void>>();
  rateLimited = 0;
  isSilent = false;
  #address = '';
  #envelopes = 0;

  static async start(): Promise<MockSlack> {
    const mock = new MockSlack();
    const server = createServer((request, response) => void mock.#serve(request, response));
    const links = new WebSocketServer({ server });
    links.on('connection', (socket, request) => {
      mock.sockets.push(socket);
      socket.on('message', (data) => mock.acks.push((JSON.parse(data.toString()) as { envelope_id: string }).envelope_id));
      socket.send(JSON.stringify({ type: 'hello', num_connections: 1, connection_info: { app_id: request.url?.split('app=')[1] } }));
    });
    const pings = setInterval(() => {
      if (!mock.isSilent) for (const socket of links.clients) socket.ping();
    }, PING_MS);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.#address = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    onFileFinished(async () => {
      clearInterval(pings);
      for (const socket of links.clients) socket.terminate();
      links.close();
      server.close();
      server.closeAllConnections();
    });
    return mock;
  }

  get settings(): SlackSettings {
    return { api: `http://${this.#address}/api`, timing: { silenceMs: 2_000, firstRetryMs: 20, longestRetryMs: 100 } };
  }

  get posts() {
    return this.requests.filter(({ method }) => method === 'chat.postMessage').map(({ form }) => form);
  }

  /** Keeps the answers to a method back until the caller lets them go. */
  hold(method: string): () => void {
    let letGo = () => {};
    this.#held.set(method, new Promise((resolve) => (letGo = resolve)));
    return letGo;
  }

  /** Sends an event over the newest open connection, or over the given one, and waits until agentd has acknowledged it. */
  async emit(event: Record<string, unknown>, team = ACME.team_id, socket = this.sockets.findLast(({ readyState }) => readyState === 1)): Promise<void> {
    const envelope = `envelope-${++this.#envelopes}`;
    socket?.send(JSON.stringify({ type: 'events_api', envelope_id: envelope, accepts_response_payload: false, payload: { type: 'event_callback', team_id: team, event } }));
    await until(`the answer to ${envelope}`, () => this.acks.includes(envelope));
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const method = (request.url ?? '').replace('/api/', '');
    const token = (request.headers.authorization ?? '').replace('Bearer ', '');
    const form = Object.fromEntries(new URLSearchParams(await text(request)));
    this.requests.push({ method, token, form });
    await this.#held.get(method);
    if (this.rateLimited > 0) {
      this.rateLimited--;
      return void response.writeHead(429, { 'retry-after': '0' }).end();
    }
    if (this.dropReplies.has(method)) return void response.destroy();
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(this.#answer(method, token, form)));
  }

  #answer(method: string, token: string, form: Record<string, string>): unknown {
    const refusal = this.refusals.get(method);
    if (refusal !== undefined) return { ok: false, error: refusal };
    if (method === 'apps.connections.open') return APPS[token] ? { ok: true, url: `ws://${this.#address}/link?app=${APPS[token]}` } : { ok: false, error: 'invalid_auth' };
    const identity = { [ACME_BOT]: ACME, [BETA_BOT]: BETA }[token];
    if (!identity) return { ok: false, error: 'invalid_auth' };
    const channels = this.channelLists.get(token) ?? CHANNELS;
    const channel = form.channel?.startsWith('D') ? { id: form.channel, is_im: true } : channels.find(({ id }) => id === form.channel);
    switch (method) {
      case 'auth.test':
        return { ok: true, ...identity };
      case 'conversations.list':
        return form.cursor ? { ok: true, channels: channels.slice(2) } : { ok: true, channels: channels.slice(0, 2), response_metadata: { next_cursor: 'more' } };
      case 'conversations.info':
        return channel ? { ok: true, channel } : { ok: false, error: 'channel_not_found' };
      case 'conversations.history':
        return { ok: true, messages: this.channelHistory.get(form.channel ?? '') ?? HISTORY, has_more: false };
      case 'users.info':
        return USERS[form.user ?? ''] ? { ok: true, user: { id: form.user, ...USERS[form.user ?? ''] } } : { ok: false, error: 'user_not_found' };
      case 'users.list':
        return { ok: true, members: Object.entries(USERS).map(([id, user]) => ({ id, ...user })) };
      case 'conversations.open':
        return { ok: true, channel: { id: `D${form.users?.slice(1)}` } };
      case 'chat.postMessage':
        return { ok: true, channel: form.channel, ts: '1700000009.000100', message: { thread_ts: form.thread_ts } };
      default:
        return { ok: false, error: 'unknown_method' };
    }
  }
}
