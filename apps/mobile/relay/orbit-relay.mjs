#!/usr/bin/env node
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const RELAY_PORT = 7718;

const NEVER_STARTED = 'Orbit is not running on the computer, or it has never started there.';

const FORWARDED = ['accept', 'authorization', 'content-length', 'content-type', 'last-event-id'];
const RETURNED = ['content-length', 'content-security-policy', 'content-type', 'referrer-policy', 'x-content-type-options', 'x-robots-tag'];
const SHARED_PAGE = /^\/share\/[A-Za-z0-9_-]{43}$/;
const OWN_HEADERS = { 'cache-control': 'no-store' };

export const isTailscaleAddress = (address) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(address);
const isLoopback = (address) => address === '127.0.0.1';

/** Some mobile carriers use the same range, so the name of the interface counts too. */
export const tailscaleAddress = (interfaces = networkInterfaces()) =>
  Object.entries(interfaces)
    .flatMap(([name, addresses]) => (/^(tailscale|utun)/i.test(name) ? (addresses ?? []) : []))
    .find(({ family, address }) => family === 'IPv4' && isTailscaleAddress(address))?.address;

/** It reads the file for each request, because agentd writes it again when it starts. */
function daemonAddress(home) {
  const url = new URL(JSON.parse(readFileSync(join(home, 'endpoint.json'), 'utf8')).url);
  if (url.protocol !== 'http:' || !isLoopback(url.hostname)) throw new Error('endpoint.json does not name a local daemon');
  return url;
}

/** Resolves the path the way agentd does, so that `/v1/%2e%2e/oauth/callback` does not count as a path under `/v1/`. */
function apiPath(target) {
  if (!target?.startsWith('/') || !URL.canParse(target, 'http://127.0.0.1')) return null;
  const { pathname, search } = new URL(target, 'http://127.0.0.1');
  return pathname.startsWith('/v1/') ? pathname + search : null;
}

const pick = (headers, names) => Object.fromEntries(names.flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]])));

/** Shows that the relay can read the token without sending it. The port ties the answer to this relay. */
const proofOf = (token, nonce, port) => createHmac('sha256', token).update(`${nonce}:${port}`).digest('hex');

/**
 * agentd answers only requests that name its own loopback address, so a phone cannot use it directly.
 * The relay passes on `/v1/` alone and only with a token. The sign-in page of agentd needs no token, so it must stay local.
 * The one exception is reading a Page that the user shared, where the secret in the link takes the place of the token.
 * Each request has its own connection to agentd and a known length, otherwise a body could carry a second request that uses the next caller's token.
 */
export function createRelay({ home }) {
  return createServer((incoming, outgoing) => {
    const refuse = (status, error) => {
      incoming.resume();
      outgoing.writeHead(status, { ...OWN_HEADERS, 'content-type': 'application/json' });
      outgoing.end(JSON.stringify({ error }));
    };
    const prove = (challenge, port) => {
      try {
        const proof = proofOf(readFileSync(join(home, 'token'), 'utf8').trim(), challenge, port);
        incoming.resume();
        outgoing.writeHead(200, { ...OWN_HEADERS, 'content-type': 'text/plain' }).end(proof);
      } catch {
        refuse(502, NEVER_STARTED);
      }
    };
    if (incoming.headers['transfer-encoding'] !== undefined) return refuse(411, 'send the body with a content-length');
    const nonce = /^\/identity\?nonce=([0-9a-f]{64})$/.exec(incoming.url ?? '')?.[1];
    if (nonce !== undefined && incoming.method === 'GET') return prove(nonce, incoming.socket.localPort);
    const isShare = incoming.method === 'GET' && SHARED_PAGE.test(incoming.url ?? '');
    const path = isShare ? incoming.url : apiPath(incoming.url);
    if (path === null) return refuse(404, 'there is no such endpoint');
    if (!isShare && !/^Bearer \S+$/.test(incoming.headers.authorization ?? '')) return refuse(401, 'send the token from the daemon home as a Bearer token');

    let daemon;
    try {
      daemon = daemonAddress(home);
    } catch {
      return refuse(502, NEVER_STARTED);
    }
    const upstream = request(
      { agent: false, host: daemon.hostname, port: daemon.port, method: incoming.method, path, headers: { ...pick(incoming.headers, FORWARDED), host: daemon.host } },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, { ...pick(answer.headers, RETURNED), ...OWN_HEADERS });
        outgoing.flushHeaders();
        answer.pipe(outgoing);
        answer.on('error', () => outgoing.destroy());
      },
    );
    upstream.on('error', () => {
      if (outgoing.headersSent) outgoing.destroy();
      else refuse(502, 'Orbit is not running on the computer.');
    });
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  });
}

function main() {
  const { values } = parseArgs({ options: { host: { type: 'string' }, port: { type: 'string', default: String(RELAY_PORT) }, home: { type: 'string' } } });
  const home = resolve(values.home ?? process.env.AGENTD_HOME ?? join(homedir(), '.agentd'));
  const host = values.host ?? tailscaleAddress();
  const fail = (message) => {
    console.error(message);
    process.exitCode = 1;
  };
  if (!host) return fail('This computer has no Tailscale address. Start Tailscale, then run the relay again. If Tailscale is on, give its address with --host.');
  if (!isTailscaleAddress(host) && !isLoopback(host)) return fail(`${host} is not a Tailscale address or 127.0.0.1. The relay does not open Orbit to other networks.`);

  const server = createRelay({ home });
  server.on('error', (error) => fail(`The relay cannot listen on ${host}:${values.port}: ${error.message}`));
  server.listen(Number(values.port), host, () => {
    console.log(`The Orbit relay is ready.\n\n  Address for the app:  ${host}:${server.address().port}\n  Token for the app:    in ${join(home, 'token')}\n`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
