import { createPrivateKey, sign, type KeyObject } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { connect, type IncomingHttpHeaders } from 'node:http2';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { z } from 'zod';
import { errorMessage, type Logger } from '../logger.js';
import type { Secrets } from '../secrets.js';
import type { Message } from './alerts.js';

const TIMEOUT_MS = 10_000;
/** Apple refuses a token that is older than an hour, and one that is replaced more often than every 20 minutes. */
const JWT_LIFE_MS = 40 * 60_000;
const HOSTS = { production: 'https://api.push.apple.com', development: 'https://api.sandbox.push.apple.com' };
const DEAD_TOKEN = ['BadDeviceToken', 'DeviceTokenNotForTopic', 'Unregistered', 'ExpiredToken'];

const AppleId = z.string().regex(/^[A-Z0-9]{10}$/, 'must have 10 capital letters and digits');
const ApnsFile = z.strictObject({
  keyFile: z.string().min(1),
  keyId: AppleId,
  teamId: AppleId,
  bundleId: z.string().min(1).default('dev.l0cky12.orbit'),
  environment: z.enum(['production', 'development']).default('production'),
});
const Failure = z.object({ reason: z.string() });

export type ApnsCredentials = Omit<z.infer<typeof ApnsFile>, 'keyFile'> & { key: KeyObject };

/** The app was deleted, or the token belongs to another build. Apple will never accept it again. */
export class DeadToken extends Error {}

function readPrivate(path: string): string {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`);
  return readFileSync(path, 'utf8');
}

/** Bad credentials leave push over APNs off. They must not stop the daemon, and the other channels still work. */
export function loadApns(home: string, secrets: Secrets, logger: Logger): Apns | null {
  const path = join(home, 'apns.json');
  if (!existsSync(path)) return null;
  try {
    const { keyFile, ...rest } = ApnsFile.parse(JSON.parse(readPrivate(path)));
    const pem = readPrivate(resolve(home, keyFile));
    /* The first and last lines are the same in every key, so they are no secret and must stay readable in a chat. */
    secrets.hide({ APNS_KEY: pem.replace(/-----[^-]+-----/g, '').trim() });
    return new Apns({ ...rest, key: createPrivateKey(pem) });
  } catch (error) {
    logger.error('push over APNs is off, because apns.json or its key file cannot be used', { reason: error instanceof SyntaxError ? 'apns.json is not valid JSON' : errorMessage(error) });
    return null;
  }
}

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export class Apns {
  readonly #credentials: ApnsCredentials;
  readonly #host: string;
  #jwt = { text: '', madeAt: -Infinity };

  constructor(credentials: ApnsCredentials, host = HOSTS[credentials.environment]) {
    this.#credentials = credentials;
    this.#host = host;
  }

  async send(token: string, { title, body, link, sessionId, collapseId }: Message, expiresAt: Date, stopped: AbortSignal): Promise<void> {
    const signal = AbortSignal.any([stopped, AbortSignal.timeout(TIMEOUT_MS)]);
    const connection = connect(this.#host);
    try {
      const request = connection.request(
        {
          ':method': 'POST',
          ':path': `/3/device/${token}`,
          authorization: `bearer ${this.#authorization()}`,
          'apns-topic': this.#credentials.bundleId,
          'apns-push-type': 'alert',
          'apns-priority': '10',
          'apns-collapse-id': collapseId,
          'apns-expiration': String(Math.floor(expiresAt.getTime() / 1_000)),
        },
        { signal },
      );
      connection.on('error', (error) => request.destroy(error));
      request.on('error', () => {});
      /* expo-notifications reads the data of a remote notification from `body`. */
      request.end(JSON.stringify({ aps: { alert: { title, body }, sound: 'default' }, body: { link, sessionId } }));
      const [headers] = (await once(request, 'response', { signal })) as [IncomingHttpHeaders];
      const status = Number(headers[':status']);
      if (status === 200) return;
      const reason = this.#reasonIn(await text(request));
      if (reason === 'ExpiredProviderToken') this.#jwt.madeAt = -Infinity;
      if (status === 410 || DEAD_TOKEN.includes(reason)) throw new DeadToken(`APNs no longer knows this iPhone (${reason})`);
      throw new Error(`APNs answered with status ${status} (${reason})`);
    } finally {
      connection.destroy();
    }
  }

  #reasonIn(reply: string): string {
    try {
      return Failure.parse(JSON.parse(reply)).reason;
    } catch {
      return 'no reason given';
    }
  }

  #authorization(): string {
    if (Date.now() - this.#jwt.madeAt > JWT_LIFE_MS) {
      const { key, keyId, teamId } = this.#credentials;
      const claims = `${encode({ alg: 'ES256', kid: keyId })}.${encode({ iss: teamId, iat: Math.floor(Date.now() / 1_000) })}`;
      const signature = sign('sha256', Buffer.from(claims), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      this.#jwt = { text: `${claims}.${signature}`, madeAt: Date.now() };
    }
    return this.#jwt.text;
  }
}
