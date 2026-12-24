#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

export const RELAY_PORT = 7718;

const FORWARDED = ['accept', 'authorization', 'content-length', 'content-type', 'last-event-id'];
const RETURNED = ['cache-control', 'content-length', 'content-type'];

export const isTailscaleAddress = (address) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(address);
const isLoopback = (address) => address === '127.0.0.1';

export const tailscaleAddress = (interfaces = networkInterfaces()) =>
  Object.values(interfaces)
    .flatMap((addresses) => addresses ?? [])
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

/**
 * agentd answers only requests that name its own loopback address, so a phone cannot use it directly.
 * The relay passes on `/v1/` alone and only with a token. The sign-in page of agentd needs no token, so it must stay local.
 */
export function createRelay({ home }) {
  return createServer((incoming, outgoing) => {
    const refuse = (status, error) => {
      incoming.resume();
      outgoing.writeHead(status, { 'content-type': 'application/json', 'x-orbit-relay': '1' });
      outgoing.end(JSON.stringify({ error }));
    };
    const path = apiPath(incoming.url);
    if (path === null) return refuse(404, 'there is no such endpoint');
    if (!/^Bearer \S+$/.test(incoming.headers.authorization ?? '')) return refuse(401, 'send the token from the daemon home as a Bearer token');

    let daemon;
    try {
      daemon = daemonAddress(home);
    } catch {
      return refuse(502, 'Orbit is not running on the computer, or it has never started there.');
    }
    const upstream = request(
      { host: daemon.hostname, port: daemon.port, method: incoming.method, path, headers: { ...pick(incoming.headers, FORWARDED), host: daemon.host } },
      (answer) => {
        outgoing.writeHead(answer.statusCode ?? 502, { ...pick(answer.headers, RETURNED), 'x-orbit-relay': '1' });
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
  if (!host) return fail('This computer has no Tailscale address. Start Tailscale, then run the relay again.');
  if (!isTailscaleAddress(host) && !isLoopback(host)) return fail(`${host} is not a Tailscale address or 127.0.0.1. The relay does not open Orbit to other networks.`);

  const server = createRelay({ home });
  server.on('error', (error) => fail(`The relay cannot listen on ${host}:${values.port}: ${error.message}`));
  server.listen(Number(values.port), host, () => {
    console.log(`The Orbit relay is ready.\n\n  Address for the app:  ${host}:${server.address().port}\n  Token for the app:    in ${join(home, 'token')}\n`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
