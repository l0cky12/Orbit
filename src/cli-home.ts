import { existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { z } from 'zod';
import { nextAfter, type CronPattern } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Account, createPrivate, DeviceToken, homeOrigin, initHome, loadAccount, readSession, sessionPath } from './home/account.js';
import { allowedHosts, allowHost, forgetHost, runConnector } from './home/network.js';

async function password(): Promise<string> {
  const terminal = Boolean(process.stdin.isTTY);
  const output = new Writable({ write: (_, __, done) => done() });
  const lines = createInterface({ input: process.stdin, output, terminal });
  lines.once('SIGINT', () => lines.close());
  if (terminal) process.stderr.write('Password: ');
  try {
    const line = await lines[Symbol.asyncIterator]().next();
    if (line.done || !line.value) throw new Error('Enter a password at the prompt or on standard input.');
    return line.value;
  } finally {
    lines.close();
    if (terminal) process.stderr.write('\n');
  }
}

const Login = z.object({ account: Account, token: DeviceToken });
const Identity = z.object({ account: Account });
const SignedOut = z.object({ ok: z.literal(true) });
const Failure = z.object({ error: z.string() });

async function loginProblem(response: Response) {
  const failure = Failure.safeParse(await response.json().catch(() => null));
  switch (failure.data?.error) {
    case 'no_plan': return 'Choose a plan in Skydocked Cloud before you sign in to Home.';
    case 'quota_reached': return 'Skydocked Home needs one free box. Check your plan in Skydocked Cloud.';
    case 'payment_due': return 'Update your payment details in Skydocked Cloud before you set up Home.';
    case 'box_suspended': return 'Your plan no longer covers this workspace. Skydocked Cloud has kept your files.';
    case 'home_starting': return 'Skydocked Cloud is starting your workspace. Try signing in again in a minute.';
    case 'home_failed':
    case 'home_unavailable': return 'Your Skydocked Cloud workspace is unavailable. Try signing in again in a minute.';
    default: return `Skydocked Home returned HTTP ${response.status}.`;
  }
}

async function contact(server: string, path: string, options: RequestInit): Promise<unknown> {
  const response = await fetch(`${server}/v1/home/${path}`, { ...options, redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (response.status === 401 && path === 'session') return { ok: true };
  if (response.status === 401) throw new Error(path === 'login' ? 'Incorrect email or password.' : 'Run agentctl home logout, then sign in again.');
  if (response.status === 429) throw new Error('Too many sign-in attempts. Try again later.');
  if (!response.ok && path === 'login') throw new Error(await loginProblem(response));
  if (!response.ok) throw new Error(`Skydocked Home returned HTTP ${response.status}.`);
  return response.json().catch(() => {
    throw new Error('Skydocked Home did not return valid JSON.');
  });
}

function restoreLocal(home: string) {
  const file = join(home, 'agentd.sqlite');
  const missing = new Error('This directory has no paused Skydocked Home move.');
  if (!existsSync(file)) throw missing;
  const lock = lockHome(home);
  try {
    const db = openDatabase(file);
    try {
      db.transaction(() => {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'home_departure'").get()
          || !db.prepare('DELETE FROM home_departure').run().changes) throw missing;
        // The retired server may already have run everything due since the move.
        const now = new Date();
        db.prepare('UPDATE routines SET paused = 1, next_run_at = NULL, updated_at = ?').run(now.toISOString());
        const upcoming = db.prepare('UPDATE cron_jobs SET next_run_at = ? WHERE id = ?');
        const jobs = db.prepare<[], CronPattern & { id: string }>('SELECT id, expression, timezone FROM cron_jobs WHERE next_run_at IS NOT NULL').all();
        for (const job of jobs) upcoming.run(nextAfter(job, now), job.id);
      }).immediate();
    } finally {
      db.close();
    }
  } finally {
    lock.close();
  }
  return 'Restored the local copy as it was at the move. Routines are paused. Cron jobs start at their next future occurrence.';
}

const NETWORK_USAGE = 'Usage: agentctl home network <allow <host:port>|forget <host:port>|list|run>';

async function networkCommand(home: string, [action, place, ...more]: string[]): Promise<string> {
  const isAlone = place === undefined;
  if (more.length > 0 || (action === 'allow' || action === 'forget' ? isAlone : !isAlone)) throw new Error(NETWORK_USAGE);
  switch (action) {
    case 'allow': {
      const { host, port, address } = await allowHost(home, place!);
      return `Skydocked Home may now reach ${host}:${port}${address === host ? '' : ` at ${address}`}, and the VMs that Skydocked makes there.`;
    }
    case 'forget':
      if (!forgetHost(home, place!)) throw new Error(`${place} is not in the list.`);
      return `Skydocked Home can no longer reach ${place}.`;
    case 'list':
      return allowedHosts(home).map(({ host, port, address }) => `${host}:${port}${address === host ? '' : ` (${address})`}`).join('\n') || 'Skydocked Home may reach nothing on this network.';
    case 'run': {
      const session = readSession(home);
      if (!session) throw new Error('Run agentctl home login first.');
      const stop = new AbortController();
      for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => stop.abort());
      await runConnector({ folder: home, ...session, signal: stop.signal, log: (line) => void process.stdout.write(`${line}\n`) });
      return 'Disconnected.';
    }
    default: throw new Error(NETWORK_USAGE);
  }
}

export async function homeCommand(home: string, args: string[], serverRetired = false): Promise<string> {
  const [command, first, second] = args;
  if (command === 'restore') {
    if (args.length !== 1 || !serverRetired) throw new Error('Retire the server permanently before running agentctl home restore --server-retired.');
    return restoreLocal(home);
  }
  if (command === 'init') {
    if (!first || args.length > 3 || (second !== undefined && !/^\d{1,5}$/.test(second))) throw new Error('Usage: agentctl home init <email> [port]');
    const { account, port } = await initHome(home, first, await password(), second === undefined ? undefined : Number(second));
    return `Created Skydocked Home for ${account.email}. Restart agentd to listen on 127.0.0.1:${port}.`;
  }
  if (command === 'sync-devices' || command === 'revoke-sync') {
    const list = command === 'sync-devices';
    if (list ? args.length !== 1 : args.length !== 2 || !first || !/^[a-f0-9]{16}$/.test(first)) {
      throw new Error('Usage: agentctl home sync-devices or agentctl home revoke-sync <device ID>');
    }
    // The running gateway caches grants. Only operate on the stopped
    // server under its exclusive daemon lock, never on the CLI session.
    const lock = lockHome(home);
    try {
      const owner = loadAccount(home);
      if (!owner) throw new Error('Run this command on the private Home server.');
      const grants = owner.syncGrants();
      if (list) return grants.map(([id, expires]) => id.slice(0, 16) + ' expires ' + new Date(expires).toISOString()).join('\n') || 'No active sync devices.';
      const matches = grants.filter(([id]) => id.slice(0, 16) === first);
      const grant = matches[0];
      if (!grant || matches.length !== 1) throw new Error('No unique active sync device with that ID. Check agentctl home sync-devices.');
      owner.revoke(grant[0], true);
      return `Revoked sync device ${first}.`;
    } finally {
      lock.close();
    }
  }
  if (command === 'network') return networkCommand(home, args.slice(1));
  const session = readSession(home);
  if (command === 'login') {
    if (!first || !second || args.length !== 3) throw new Error('Usage: agentctl home login <server> <email>');
    if (session) throw new Error('Run agentctl home logout before signing in again.');
    const server = homeOrigin(first);
    const reply = await contact(server, 'login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: second, password: await password() }),
    });
    const login = Login.safeParse(reply);
    if (!login.success || login.data.account.email !== second.trim().toLowerCase()) throw new Error('Unexpected Skydocked Home sign-in response.');
    createPrivate(home, sessionPath(home), { server, token: login.data.token });
    return `Signed in to ${server} as ${login.data.account.email}.`;
  }
  if ((command !== 'status' && command !== 'logout') || args.length !== 1) throw new Error('Usage: agentctl home <init|login|status|logout|restore|sync-devices|revoke-sync|network>');
  if (!session) return 'Not signed in to Skydocked Home.';
  const headers = { authorization: `Bearer ${session.token}` };
  if (command === 'status') {
    const reply = await contact(session.server, 'account', { method: 'GET', headers });
    const identity = Identity.safeParse(reply);
    if (!identity.success) throw new Error('Unexpected Skydocked Home account response.');
    return `Signed in to ${session.server} as ${identity.data.account.email}.`;
  }
  unlinkSync(sessionPath(home));
  const reply = await contact(session.server, 'session', { method: 'DELETE', headers }).catch(() => null);
  if (!SignedOut.safeParse(reply).success) throw new Error('Signed out locally. Skydocked Home did not confirm that it revoked this device.');
  return 'Signed out of Skydocked Home.';
}
