import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Duplex, PassThrough } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { addOpenHandler, hasToken } from './http.js';

/** `egress` lends a Bot the internet connection of a desktop. `network` leads to the private hosts that a connector on the network of the owner allows. */
type Kind = 'egress' | 'network';
const prefixOf = (kind: Kind) => `/v1/home/${kind}/`;
const POLL_MS = 10_000;
const LEASE_MS = 15_000;
const MAX_TUNNELS = 32;
const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const POLL_PATH = new RegExp(`^/v1/home/(?:egress|network)/${UUID}/next$`);
const TUNNEL_PATH = new RegExp(`^/v1/home/(?:egress|network)/${UUID}/${UUID}$`);
const routes = new Map<string, HomeRoute>();

/** `vm` shows a connector that Skydocked made the VM at this address, on a host that the connector allows. */
export type Destination = { host: string; port: number; vm?: { of: { host: string; port: number }; proof: string } };
export type Dial = (destination: Destination) => Duplex;
type Poll = { response: ServerResponse; timer: NodeJS.Timeout };
type Tunnel = {
  destination: Destination;
  toDesktop: PassThrough;
  fromDesktop: PassThrough;
  stream: Duplex;
  download: boolean;
  upload: boolean;
  taken: boolean;
  pending: NodeJS.Timeout;
};

export function homeRouteFor(home: string): HomeRoute | undefined {
  return routes.get(home);
}

export function startHomeRoute(home: string): HomeRoute {
  const route = new HomeRoute('egress', () => isRouteAllowed(home), () => routes.delete(home));
  routes.set(home, route);
  return route;
}

/** The connector decides what it allows, so nothing on Home turns this on. */
export const startNetworkRoute = () => new HomeRoute('network', () => true, () => {});

function isRouteAllowed(home: string): boolean {
  try {
    return JSON.parse(readFileSync(join(home, 'permissions.json'), 'utf8'))?.routeThroughComputer === true;
  } catch {
    return false;
  }
}

function reply(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { 'cache-control': 'no-store', 'content-type': 'application/json' });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

export function isHomeEgress(method: string, path: string): boolean {
  return (method === 'GET' && POLL_PATH.test(path))
    || (['GET', 'POST', 'DELETE'].includes(method) && TUNNEL_PATH.test(path));
}

export class HomeRoute {
  readonly #kind: Kind;
  readonly #enabled: () => boolean;
  readonly #unregister: () => void;
  readonly #tunnels = new Map<string, Tunnel>();
  #desktop: string | undefined;
  #poll: Poll | undefined;
  #lease?: NodeJS.Timeout;

  constructor(kind: Kind, enabled: () => boolean, unregister: () => void) {
    this.#kind = kind;
    this.#enabled = enabled;
    this.#unregister = unregister;
  }

  active(): 'home' | 'direct' {
    if (!this.#enabled()) this.#disconnect();
    return this.#desktop ? 'home' : 'direct';
  }

  #disconnect(): void {
    clearTimeout(this.#lease);
    this.#desktop = undefined;
    this.#answerPoll(204);
    for (const { stream } of this.#tunnels.values()) stream.destroy();
    this.#tunnels.clear();
  }

  close(): void {
    this.#disconnect();
    this.#unregister();
  }

  dial = (destination: Destination): Duplex | undefined => {
    if (this.active() !== 'home') return undefined;
    if (this.#tunnels.size >= MAX_TUNNELS) throw new Error('Too many connections through this computer');
    const id = randomUUID();
    const toDesktop = new PassThrough();
    const fromDesktop = new PassThrough();
    const stream = Duplex.from({ readable: fromDesktop, writable: toDesktop });
    const pending = setTimeout(() => stream.destroy(), LEASE_MS);
    stream.once('close', () => {
      clearTimeout(pending);
      this.#tunnels.delete(id);
    });
    this.#tunnels.set(id, { destination, toDesktop, fromDesktop, stream, download: false, upload: false, taken: false, pending });
    this.#dispatch();
    return stream;
  };

  #answerPoll(status: number, body?: unknown): void {
    const poll = this.#poll;
    if (!poll) return;
    this.#poll = undefined;
    clearTimeout(poll.timer);
    reply(poll.response, status, body);
  }

  #dispatch(): void {
    if (!this.#poll) return;
    for (const [id, tunnel] of this.#tunnels) {
      // Claim each connection once. A lost response must never cause a replay.
      if (tunnel.download) continue;
      tunnel.download = true;
      this.#answerPoll(200, { id, ...tunnel.destination });
      return;
    }
  }

  attach(server: Server, token: string): void {
    addOpenHandler(server, async (request, response) => {
      if (!request.url?.startsWith(prefixOf(this.#kind)) || !isHomeEgress(request.method ?? '', request.url)) return false;
      if (!hasToken(request, token)) reply(response, 401);
      else await this.answer(request, response);
      return true;
    });
  }

  async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const [desktop, id] = request.url!.slice(prefixOf(this.#kind).length).split('/');
    if (!this.#enabled()) {
      this.#disconnect();
      return reply(response, 204);
    }
    if (id === 'next' && desktop) {
      if (this.#desktop && this.#desktop !== desktop) return reply(response, 409);
      if (this.#poll) return reply(response, 409);
      this.#desktop = desktop;
      clearTimeout(this.#lease);
      this.#lease = setTimeout(() => this.#disconnect(), LEASE_MS);
      const poll = { response, timer: setTimeout(() => this.#answerPoll(204), POLL_MS) };
      this.#poll = poll;
      response.once('close', () => {
        clearTimeout(poll.timer);
        if (this.#poll === poll) {
          this.#poll = undefined;
          this.#disconnect();
        }
      });
      this.#dispatch();
      return;
    }
    const tunnel = desktop === this.#desktop && id ? this.#tunnels.get(id) : undefined;
    if (!tunnel?.download) return reply(response, 404);
    if (request.method === 'DELETE') {
      tunnel.stream.destroy();
      return reply(response, 204);
    }
    if (request.method === 'GET') {
      // Only one downstream is allowed to take ownership of the stream.
      if (tunnel.taken) return reply(response, 409);
      tunnel.taken = true;
      clearTimeout(tunnel.pending);
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.flushHeaders();
      await pipeline(tunnel.toDesktop, response).catch(() => tunnel.stream.destroy());
      return;
    }
    if (tunnel.upload) return reply(response, 409);
    tunnel.upload = true;
    await pipeline(request, tunnel.fromDesktop).catch(() => tunnel.stream.destroy());
    if (!response.destroyed) reply(response, 204);
  }
}
