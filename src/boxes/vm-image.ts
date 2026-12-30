import { fetch } from 'undici';
import { BoxError } from './types.js';

/** What a VM starts from when the user names no image. */
export const DEBIAN = { folder: 'https://cloud.debian.org/images/cloud/trixie/latest', name: 'debian-13-generic-amd64' };
/** Enough for 3 GB at 2 Mbit/s. */
export const DOWNLOAD_WITHIN_MS = 4 * 60 * 60_000;

export type Download = { url: string; sha512: string };

export async function debianImage(ending: 'tar.xz' | 'raw' | 'qcow2'): Promise<Download> {
  const file = `${DEBIAN.name}.${ending}`;
  const sums = await fetch(`${DEBIAN.folder}/SHA512SUMS`, { signal: AbortSignal.timeout(30_000) })
    .then(async (response) => (response.ok && response.url.startsWith('https:') ? await response.text() : ''))
    .catch(() => '');
  const sha512 = sums.split('\n').map((line) => /^([0-9a-f]{128}) [ *](\S+)$/.exec(line.trim())).find((match) => match?.[2] === file)?.[1];
  if (!sha512) throw new BoxError('image_missing', 'Cannot read the checksum of the Debian image from cloud.debian.org. Check the internet connection of this computer, then try again.');
  return { url: `${DEBIAN.folder}/${file}`, sha512 };
}

const last = new Map<string, Promise<unknown>>();

/** Computers that are made together on one host wait for each other, so they share one download. */
export function inTurn<Result>(host: string, work: () => Promise<Result>): Promise<Result> {
  const turn = (last.get(host) ?? Promise.resolve()).then(work, work);
  last.set(host, turn);
  return turn;
}
