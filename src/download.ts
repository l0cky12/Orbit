import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** One file of a known release. Another file than this one is never opened. */
export type Release = { url: string; sha256: string } | { url: string; sha512: string };

export type Progress = (received: number, total: number | null) => void;

/** A connection can end without a word, and then the progress would stand still for ever. */
const SILENT_MS = 60_000;

/** Saves a file and checks it. The caller removes the file when this fails. */
export async function download(release: Release, to: string, signal: AbortSignal, onProgress?: Progress, silentMs = SILENT_MS): Promise<void> {
  const silent = new AbortController();
  const timer = setTimeout(() => silent.abort(), silentMs);
  try {
    await save(release, to, AbortSignal.any([signal, silent.signal]), (received, total) => {
      timer.refresh();
      onProgress?.(received, total);
    });
  } catch (error) {
    if (silent.signal.aborted && !signal.aborted) throw new Error(`the download from ${new URL(release.url).host} stopped. Check your connection, then try again`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function save(release: Release, to: string, signal: AbortSignal, onProgress: Progress): Promise<void> {
  const response = await fetch(release.url, { signal, redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`the download from ${new URL(release.url).host} was refused with status ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  const total = Number.isSafeInteger(length) && length > 0 ? length : null;
  const [algorithm, encoding, expected] = 'sha256' in release ? (['sha256', 'hex', release.sha256] as const) : (['sha512', 'base64', release.sha512] as const);
  const digest = createHash(algorithm);
  let received = 0;
  const measure = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      digest.update(chunk);
      received += chunk.length;
      onProgress(received, total);
      done(null, chunk);
    },
  });
  await pipeline(response.body, measure, createWriteStream(to, { mode: 0o600 }), { signal });
  if (digest.digest(encoding) !== expected) throw new Error(`the file from ${new URL(release.url).host} is not the expected one, so Skydocked did not use it`);
}
