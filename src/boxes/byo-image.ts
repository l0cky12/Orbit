import { z } from 'zod';
import { errorMessage } from '../logger.js';
import type { Send } from './byo-api.js';
import { ByoError } from './byo-types.js';

const ANSWER_WITHIN_MS = 20_000;
const IMAGE = /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\/([a-z0-9][a-z0-9._/-]*):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$/;
const MANIFESTS = [
  'application/vnd.oci.image.index.v1+json',
  'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json',
  'application/vnd.docker.distribution.manifest.v2+json',
].join(', ');

export const BoxImage = z.string().regex(IMAGE, 'must name a registry, an image and a tag, such as ghcr.io/you/orbit-box:debian13');

/** A Git repository and a branch or tag, in the form that Docker takes as a build context. */
export const BoxSource = z.string().regex(/^(?:https?|git):\/\/[\w.:@/~-]+#[\w./-]+$/, 'must name a Git repository and a branch or tag, such as https://github.com/you/skydocked.git#main');

const Token = z.string().trim().min(1);
/** The registry specification allows both names. */
const PullToken = z.union([z.object({ token: Token }).transform(({ token }) => token), z.object({ access_token: Token }).transform((answer) => answer.access_token)]);
/** A registry gives these answers for a missing image and for a private one, and does not say which. */
const MISSING_OR_PRIVATE = [401, 403, 404];

const busy = (host: string, reason: string) => new ByoError('unreachable', `${host}, which stores the box image, is busy or down. Nothing was created. Try again in a few minutes. (${reason})`);

function signInUrl(challenge: string): URL | null {
  const fields = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
  if (!fields.realm?.startsWith('https://')) return null;
  const url = new URL(fields.realm);
  if (fields.service) url.searchParams.set('service', fields.service);
  if (fields.scope) url.searchParams.set('scope', fields.scope);
  return url;
}

/** Asks for the image as someone without an account does, and returns the answer that decided it. */
async function look(image: { host: string; path: string; tag: string }, send: Send, signal: AbortSignal): Promise<Response> {
  const ask = (authorization?: string) =>
    send(`https://${image.host}/v2/${image.path}/manifests/${image.tag}`, { method: 'HEAD', headers: { accept: MANIFESTS, ...(authorization && { authorization }) }, signal });
  const first = await ask();
  const url = first.status === 401 ? signInUrl(first.headers.get('www-authenticate') ?? '') : null;
  if (url === null) return first;
  const signIn = await send(url, { signal });
  if (!signIn.ok) return signIn;
  const token = PullToken.safeParse(await signIn.json().catch(() => null)).data;
  if (token === undefined) throw busy(image.host, 'its sign-in gave no token');
  return ask(`Bearer ${token}`);
}

/** A server that cannot download the box still costs money, so this runs before Skydocked creates one. */
export async function assertPullable(image: string, send: Send): Promise<void> {
  const [, host = '', path = '', tag = ''] = IMAGE.exec(image) ?? [];
  let answer: Response;
  try {
    answer = await look({ host, path, tag }, send, AbortSignal.timeout(ANSWER_WITHIN_MS));
  } catch (error) {
    if (error instanceof ByoError) throw error;
    throw new ByoError('unreachable', `Skydocked could not reach ${host} to check the box image. Nothing was created. Check your internet connection, then try again. (${errorMessage(error)})`);
  }
  if (answer.ok) return;
  if (MISSING_OR_PRIVATE.includes(answer.status)) {
    throw new ByoError(
      'image_missing',
      `The box image is missing or private, so your cloud cannot download it. Nothing was created. Your cloud account is fine. Update Skydocked, then try again. If you set byoBoxImage in config.json, check that name. (${image})`,
    );
  }
  throw busy(host, `HTTP ${answer.status}`);
}
