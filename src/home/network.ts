import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, connect, isIP, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { json } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { z } from 'zod';
import { PROOF_NAMESPACE, statementOf } from '../boxes/vm-proof.js';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';

const run = promisify(execFile);
const CONNECT_WITHIN_MS = 8_000;
const POLL_WITHIN_MS = 20_000;
const RETRY_MS = 2_000;
const REVOKE_WITHIN_MS = 1_000;
const MAX_CONNECTIONS = 32;

const Port = z.int().min(1).max(65_535);
const Allowed = z.strictObject({ host: z.string().min(1).max(253), port: Port, address: z.string().refine((text) => isIP(text) !== 0) });
type Allowed = z.infer<typeof Allowed>;
const NetworkFile = z.strictObject({ hosts: z.array(Allowed) });
const Place = z.object({ host: z.string().min(1).max(253), port: Port });
const Connection = Place.extend({ id: z.uuid(), vm: z.object({ of: Place, proof: z.string().max(4_000) }).optional() });
type Connection = z.infer<typeof Connection>;

export class Refused extends Error {}

/* This computer itself, the addresses that a cloud answers secrets on, and everything that is not one machine. */
const never = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16], ['224.0.0.0', 3], ['100.100.100.200', 32]] as const) never.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fe80::', 10], ['ff00::', 8], ['fd00:ec2::254', 128]] as const) never.addSubnet(net, bits, 'ipv6');
const isNever = (address: string) => never.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
const home = new BlockList();
for (const [net, bits] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]] as const) home.addSubnet(net, bits, 'ipv4');

const fileOf = (folder: string) => join(folder, 'home-network.json');

export function allowedHosts(folder: string): Allowed[] {
  const file = fileOf(folder);
  return existsSync(file) ? NetworkFile.parse(JSON.parse(readFileSync(file, 'utf8'))).hosts : [];
}

const isSame = (a: z.infer<typeof Place>, b: z.infer<typeof Place>) => a.host === b.host && a.port === b.port;

export function parsePlace(text: string): z.infer<typeof Place> {
  const wanted = `tcp://${text.toLowerCase()}`;
  const url = URL.canParse(wanted) ? new URL(wanted) : null;
  const place = Place.safeParse({ host: url?.hostname.replace(/^\[|\]$/g, ''), port: Number(url?.port) });
  if (!place.success || url?.host !== text.toLowerCase()) throw new Error('Enter a host and a port, such as 192.168.1.5:8006.');
  return place.data;
}

/** Keeps the address that the name has now, so a later change of the name cannot lead to another machine. */
export async function allowHost(folder: string, text: string): Promise<Allowed> {
  const place = parsePlace(text);
  const { address } = await lookup(place.host);
  if (isNever(address)) throw new Error(`${place.host} is ${address}, which Skydocked Home may never reach. Use the address of the host on your network.`);
  const allowed = { ...place, address };
  writePrivateJson(fileOf(folder), { hosts: [...allowedHosts(folder).filter((each) => !isSame(each, place)), allowed] });
  return allowed;
}

export function forgetHost(folder: string, text: string): boolean {
  const place = parsePlace(text);
  const hosts = allowedHosts(folder);
  const left = hosts.filter((each) => !isSame(each, place));
  if (left.length < hosts.length) writePrivateJson(fileOf(folder), { hosts: left });
  return left.length < hosts.length;
}

/** The fingerprint of the key that signed the proof. Only the maker of a VM had its private key, so Home cannot prove this for another machine. */
async function provenKey({ of, proof }: NonNullable<Connection['vm']>): Promise<string> {
  const folder = mkdtempSync(join(tmpdir(), 'skydocked-proof-'));
  try {
    const file = join(folder, 'proof');
    writeFileSync(file, proof, { mode: 0o600 });
    const check = run('ssh-keygen', ['-Y', 'check-novalidate', '-n', PROOF_NAMESPACE, '-s', file], { timeout: CONNECT_WITHIN_MS });
    check.child.stdin?.on('error', () => {}).end(statementOf(of));
    const found = /\b(SHA256:[\w+/]{43})/.exec((await check).stdout)?.[1];
    if (found) return found;
  } catch {
    // Every failure below has the same meaning: nothing is proven.
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  throw new Refused('the proof of this VM is not valid');
}

/** The key that the machine shows now. A machine could repeat the key of another one, and then the ssh of Home ends the connection, because it checks the signature too. */
async function keyAt(address: string, port: number): Promise<string | undefined> {
  const { stdout } = await run('ssh-keyscan', ['-T', '5', '-t', 'ed25519', '-p', String(port), address], { timeout: CONNECT_WITHIN_MS });
  if (!stdout.trim()) return undefined;
  const print = run('ssh-keygen', ['-l', '-f', '-'], { timeout: CONNECT_WITHIN_MS });
  print.child.stdin?.on('error', () => {}).end(stdout);
  return /\b(SHA256:[\w+/]{43})/.exec((await print).stdout)?.[1];
}

/** The address to open, or a refusal. Home names the destination, but only what the owner allowed here decides. */
export async function permit(hosts: readonly Allowed[], { host, port, vm }: Connection): Promise<{ address: string; by: Allowed }> {
  const by = hosts.find((each) => isSame(each, vm?.of ?? { host, port }));
  if (!by) throw new Refused(`${vm?.of.host ?? host}:${vm?.of.port ?? port} is not allowed on this computer`);
  if (!vm) {
    const { address } = await lookup(host);
    if (address !== by.address) throw new Refused(`${host} is now ${address} and was ${by.address}. Allow it again if that is right`);
    return { address, by };
  }
  if (isIP(host) !== 4 || !home.check(host)) throw new Refused(`${host} is not an address on a private network`);
  if (port !== 22 && (port < 20_000 || port > 29_999)) throw new Refused(`${port} is not a port that Skydocked gives to a VM`);
  const proven = await provenKey(vm);
  const held = await keyAt(host, port).catch(() => undefined);
  if (held === undefined) throw new Error('the VM does not answer yet');
  if (held !== proven) throw new Refused(`${host}:${port} is not a VM that Skydocked made`);
  return { address: host, by };
}

type Options = { folder: string; server: string; token: string; signal: AbortSignal; log: (line: string) => void };

/** Runs on a computer in the network of the owner, and only connects outwards. */
export async function runConnector({ folder, server, token, signal, log }: Options): Promise<void> {
  const base = `${server}/v1/home/network/${randomUUID()}`;
  const open = new Map<Socket, Allowed>();
  let relays = 0;
  const ask = async (method: string, url: string, { body, withinMs }: { body?: Readable; withinMs?: number } = {}): Promise<IncomingMessage> => {
    const send = url.startsWith('https:') ? httpsRequest : httpRequest;
    const signals = withinMs === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(withinMs)]);
    const outgoing = send(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, signal: signals });
    const answered = once(outgoing, 'response') as Promise<[IncomingMessage]>;
    if (body) pipeline(body, outgoing).catch(() => outgoing.destroy());
    else outgoing.end();
    return (await answered)[0];
  };
  const relay = async (connection: Connection) => {
    const url = `${base}/${connection.id}`;
    let near: Socket | undefined;
    relays++;
    try {
      const { address, by } = await permit(allowedHosts(folder), connection);
      near = connect({ host: address, port: connection.port, allowHalfOpen: true });
      open.set(near, by);
      await once(near, 'connect', { signal: AbortSignal.any([signal, AbortSignal.timeout(CONNECT_WITHIN_MS)]) });
      const socket = near;
      await Promise.all([ask('POST', url, { body: socket }).then((reply) => reply.resume()), ask('GET', url).then((reply) => pipeline(reply, socket))]);
    } catch (error) {
      if (error instanceof Refused) log(`Refused: ${error.message}.`);
    } finally {
      relays--;
      near?.destroy();
      if (near) open.delete(near);
      await ask('DELETE', url, { withinMs: CONNECT_WITHIN_MS }).then((reply) => reply.resume(), () => {});
    }
  };
  /* Taking a host off the list also ends what is open to it and to its VMs. */
  const revoking = setInterval(() => {
    const hosts = allowedHosts(folder);
    for (const [socket, by] of open) if (!hosts.some((each) => isSame(each, by) && each.address === by.address)) socket.destroy();
  }, REVOKE_WITHIN_MS);
  let said = '';
  const say = (line: string) => {
    if (line !== said) log((said = line));
  };
  try {
    while (!signal.aborted) {
      try {
        const reply = await ask('GET', `${base}/next`, { withinMs: POLL_WITHIN_MS });
        const { statusCode: status } = reply;
        if (status === 200) {
          const connection = Connection.safeParse(await json(reply));
          if (connection.success && relays < MAX_CONNECTIONS) void relay(connection.data);
          continue;
        }
        reply.resume();
        if (status === 204) {
          say('Connected to Skydocked Home.');
          continue;
        }
        if (status === 401) throw new Refused('Run agentctl home logout, then sign in again.');
        say(status === 404 ? 'This Skydocked Home is too old for private hosts. Waiting for its update.'
          : status === 409 ? 'Another computer already connects this Home to a network. Waiting for it to stop.'
          : `Skydocked Home answered ${status}. Trying again.`);
      } catch (error) {
        if (error instanceof Refused) throw error;
        if (!signal.aborted) say(`Cannot reach Skydocked Home: ${errorMessage(error)}. Trying again.`);
      }
      await sleep(RETRY_MS, undefined, { signal }).catch(() => {});
    }
  } finally {
    clearInterval(revoking);
    for (const socket of open.keys()) socket.destroy();
  }
}
