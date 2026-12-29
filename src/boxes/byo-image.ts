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

const PullToken = z.object({ token: z.string() });

async function pullToken(challenge: string, send: Send, signal: AbortSignal): Promise<string | null> {
  const fields = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
  if (!fields.realm?.startsWith('https://')) return null;
  const url = new URL(fields.realm);
  if (fields.service) url.searchParams.set('service', fields.service);
  if (fields.scope) url.searchParams.set('scope', fields.scope);
  const answer = await send(url, { signal });
  return PullToken.safeParse(await answer.json().catch(() => null)).data?.token ?? null;
}

/** A server that cannot download the box still costs money, so this runs before Skydocked creates one. */
export async function assertPullable(image: string, send: Send): Promise<void> {
  const [, host, path, tag] = IMAGE.exec(image) ?? [];
  const signal = AbortSignal.timeout(ANSWER_WITHIN_MS);
  const ask = (authorization?: string) =>
    send(`https://${host}/v2/${path}/manifests/${tag}`, { method: 'HEAD', headers: { accept: MANIFESTS, ...(authorization && { authorization }) }, signal });
  let answer: Response;
  try {
    answer = await ask();
    const challenge = answer.status === 401 ? answer.headers.get('www-authenticate') : null;
    const token = challenge === null ? null : await pullToken(challenge, send, signal);
    if (token !== null) answer = await ask(`Bearer ${token}`);
  } catch (error) {
    throw new ByoError('unreachable', `cannot reach ${host} to look for the box image: ${errorMessage(error)}`);
  }
  if (!answer.ok) {
    throw new ByoError('image_missing', `${image} is not public, so a cloud server cannot download it. Nothing was created. Publish the image, or set byoBoxImage in config.json.`);
  }
}
