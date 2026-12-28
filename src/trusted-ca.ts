import { randomUUID, X509Certificate } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { Agent, EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici';

const STORE = 'trusted-ca.pem';
const MAX_CERTIFICATES = 64;
const MAX_PEM_BYTES = 32_768;
const PEM = /-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)\r?\n-----END CERTIFICATE-----/g;
const defaults = getCACertificates('default');
const listeners = new Map<string, () => void>();
let activeHome: string | undefined;
let activeCerts: string[] = [];

export class TrustedCAInputError extends Error {}

function validate(certs: string[]): string[] {
  if (!Array.isArray(certs) || certs.length > MAX_CERTIFICATES) {
    throw new TrustedCAInputError(`Supply at most ${MAX_CERTIFICATES} CA certificates.`);
  }

  const canonical = certs.map((input) => {
    if (typeof input === 'string' && Buffer.byteLength(input) <= MAX_PEM_BYTES) {
      const pem = input.trim();
      const [match, ...rest] = [...pem.matchAll(PEM)];
      if (match?.[0] === pem && rest.length === 0) {
        let certificate: X509Certificate;
        try {
          certificate = new X509Certificate(pem);
        } catch {
          throw new TrustedCAInputError('The certificate PEM is invalid.');
        }
        if (certificate.ca && certificate.raw.equals(Buffer.from(match[1] ?? '', 'base64'))) return certificate.toString();
      }
    }
    throw new TrustedCAInputError('Each entry must be one CA certificate in PEM format.');
  });
  return [...new Set(canonical)];
}

export function trustedCAs(home: string): string[] {
  let stored: string;
  try {
    stored = readFileSync(join(home, STORE), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const entries = [...stored.matchAll(PEM)].map(([pem]) => pem);
  if (entries.join('\n') !== stored.trim()) {
    throw new TrustedCAInputError('The saved CA certificate file is invalid.');
  }
  return validate(entries);
}

function writeBundle(path: string, pem: string): void {
  const draft = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(draft, pem, { mode: 0o600, flag: 'wx' });
    renameSync(draft, path);
  } finally {
    rmSync(draft, { force: true });
  }
}

function activate(certs: string[]): void {
  if (certs.length === activeCerts.length && certs.every((cert, index) => cert === activeCerts[index])) return;
  setDefaultCACertificates([...defaults, ...certs]);
  activeCerts = certs;
  const previous = getGlobalDispatcher();
  const useProxy = process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy');
  setGlobalDispatcher(useProxy ? new EnvHttpProxyAgent() : new Agent());
  // In-flight requests can finish. New requests open connections under the new trust policy.
  void previous.close().catch(() => {});
  const previousHttps = https.globalAgent;
  https.globalAgent = new https.Agent({ keepAlive: true, timeout: 5_000 });
  for (const sockets of Object.values(previousHttps.freeSockets)) {
    for (const socket of sockets ?? []) socket.destroy();
  }
}

export function initializeTrustedCAs(home: string, changed: () => void): () => void {
  activate(trustedCAs(home));
  activeHome = home;
  listeners.set(home, changed);
  return () => {
    listeners.delete(home);
    if (activeHome === home) {
      activeHome = undefined;
      activate([]);
    }
  };
}

export function setTrustedCAs(home: string, certs: string[]): void {
  const validated = validate(certs);
  const serialized = validated.join('');
  if (serialized === trustedCAs(home).join('')) return;
  writeBundle(join(home, STORE), serialized);
  if (activeHome === home) activate(validated);
  listeners.get(home)?.();
}

export function commandCABundle(home: string): string | null {
  const certs = trustedCAs(home);
  if (certs.length === 0) return null;
  const path = join(home, 'command-ca.pem');
  const ordinary = [...new Set([...getCACertificates('system'), ...defaults])];
  writeBundle(path, [...ordinary, ...certs].map((cert) => cert.trimEnd() + '\n').join(''));
  return path;
}
