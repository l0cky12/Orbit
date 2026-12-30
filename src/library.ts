import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { extname, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate } from 'node:timers/promises';
import { errorMessage } from './logger.js';
import { hasCode, readUpTo, type Workspace, type WorkspaceFile } from './workspace.js';

const WALK_LIMITS = { entries: 5_000, depth: 20 };
const LIST_BATCH_TURNS = 4;
const MAX_TEXT_BYTES = 262_144;
const MAX_IMAGE_BYTES = 8_388_608;
const MAX_VIDEO_DECODERS = 2;
const MAX_THUMBNAIL_OUTPUT = 128 * 1024;

const UNKNOWN_TYPE = 'application/octet-stream';
const TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.css': 'text/css',
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.gif': 'image/gif',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.m4a': 'audio/mp4',
  '.md': 'text/markdown',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webp': 'image/webp',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.zip': 'application/zip',
};

export type LibraryFile = { path: string; type: string; size: number; modifiedAt: string };
export type Thumbnail = { data: string | null; duration: number | null };
const NO_THUMBNAIL: Thumbnail = { data: null, duration: null };
type Listing = { files: LibraryFile[]; truncated: boolean };
export type Preview = { kind: 'text'; text: string; truncated: boolean } | { kind: 'image'; data: string } | { kind: 'none'; reason: 'too_large' | 'not_supported' };

/* The size when the file was opened. The stream never holds more, and holds less only if the file was cut short. */
export type FileContent = { size: number; stream: Readable };

export class LibraryError extends Error {
  readonly kind: 'refused' | 'missing';
  constructor(kind: LibraryError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

/* Node puts U+FFFD where a name is not UTF-8. Such a path can lead to a different file, so it is left out. */
const isHidden = (name: string) => name.startsWith('.') || name === 'node_modules' || name.includes('\uFFFD');
const typeOf = (path: string) => TYPES[extname(path).toLowerCase()] ?? UNKNOWN_TYPE;
const describe = ({ path, size, modifiedAt }: WorkspaceFile): LibraryFile => ({ path, type: typeOf(path), size, modifiedAt: modifiedAt.toISOString() });

/* Null when the bytes are not text. A character that the size limit cut in half is dropped. */
function decode(bytes: Buffer, truncated: boolean): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated });
  } catch {
    return null;
  }
}

async function videoThumbnail(fd: number, format: 'mov' | 'matroska'): Promise<Thumbnail> {
  const child = spawn('ffmpeg', [
    '-nostdin', '-hide_banner', '-nostats', '-threads', '1', '-filter_threads', '1',
    '-protocol_whitelist', 'fd', '-f', format, '-i', 'fd:',
    '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=112:112:force_original_aspect_ratio=decrease',
    '-threads', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', 'pipe:1',
  ], {
    stdio: [fd, 'pipe', 'pipe'], windowsHide: true, timeout: 4_000, killSignal: 'SIGKILL',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
  });
  const image: Buffer[] = [];
  const log: Buffer[] = [];
  let bytes = 0;
  function capture(chunks: Buffer[], chunk: Buffer) {
    bytes += chunk.length;
    if (bytes <= MAX_THUMBNAIL_OUTPUT) chunks.push(chunk);
    else child.kill('SIGKILL');
  }
  child.stdout?.on('data', (chunk: Buffer) => capture(image, chunk));
  child.stderr?.on('data', (chunk: Buffer) => capture(log, chunk));
  const [code] = await once(child, 'close');
  if (code !== 0 || bytes > MAX_THUMBNAIL_OUTPUT || !image.length) return NO_THUMBNAIL;
  const time = /^  Duration: (\d+):(\d+):(\d+(?:\.\d+)?),/m.exec(Buffer.concat(log).toString());
  const duration = time ? Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) : null;
  return { data: Buffer.concat(image).toString('base64'), duration };
}

export class Library {
  readonly #workspace: Workspace;
  #pendingList: Promise<Listing> | undefined;
  #decoders = 0;
  #missingFfmpeg = false;

  constructor(workspace: Workspace) {
    this.#workspace = workspace;
  }

  async list(): Promise<Listing> {
    if (!this.#pendingList) {
      this.#pendingList = this.#walk();
      return this.#pendingList;
    }
    const { files, truncated } = await this.#pendingList;
    return { files: files.map((file) => ({ ...file })), truncated };
  }

  async #walk() {
    // New HTTP connections can arrive one per poll. Give a burst a few turns without a fixed delay.
    for (let i = 0; i < LIST_BATCH_TURNS; i++) await setImmediate();
    // A refresh must never join a walk that may already have passed a changed file.
    this.#pendingList = undefined;
    const { files, truncated } = await this.#workspace.files(WALK_LIMITS, isHidden);
    files.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime() || a.path.localeCompare(b.path));
    return { files: files.map(describe), truncated };
  }

  async preview(path: string, binaryImage = false): Promise<{ file: LibraryFile; preview: Preview } | { content: FileContent }> {
    const { file, size, modifiedAt } = await this.#at(path, () => this.#workspace.open(path));
    try {
      const described = describe({ path, size, modifiedAt });
      const isImage = described.type.startsWith('image/');
      const { bytes, truncated } = await readUpTo(file, isImage ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES, size);
      if (isImage && binaryImage && !truncated && bytes.length === size) {
        const header = Buffer.from(JSON.stringify(described) + '\n');
        return { content: { size: header.length + size, stream: Readable.from([header, bytes]) } };
      }
      if (isImage) return { file: described, preview: truncated ? { kind: 'none', reason: 'too_large' } : { kind: 'image', data: bytes.toString('base64') } };
      const text = decode(bytes, truncated);
      return { file: described, preview: text === null ? { kind: 'none', reason: 'not_supported' } : { kind: 'text', text, truncated } };
    } finally {
      await file.close();
    }
  }

  async thumbnail(path: string): Promise<Thumbnail> {
    const { file } = await this.#at(path, () => this.#workspace.open(path));
    try {
      const type = typeOf(path);
      if (!type.startsWith('video/') || this.#missingFfmpeg || this.#decoders >= MAX_VIDEO_DECODERS) return NO_THUMBNAIL;
      this.#decoders++;
      try {
        return await videoThumbnail(file.fd, type === 'video/webm' ? 'matroska' : 'mov');
      } catch (error) {
        if (hasCode(error, 'ENOENT')) this.#missingFfmpeg = true;
        return NO_THUMBNAIL;
      } finally {
        this.#decoders--;
      }
    } finally {
      await file.close();
    }
  }

  async content(path: string): Promise<FileContent> {
    const { file, size } = await this.#at(path, () => this.#workspace.open(path));
    if (size > 0) return { size, stream: file.createReadStream({ end: size - 1, highWaterMark: 512 * 1024 }) };
    await file.close();
    return { size, stream: Readable.from([]) };
  }

  async remove(path: string): Promise<void> {
    await this.#at(path, () => this.#workspace.removeFile(path));
  }

  /* A link inside the workspace is refused too: deleting it would delete the file it points to. */
  async #at<T>(path: string, work: () => Promise<T>): Promise<T> {
    try {
      if (this.#workspace.resolve(path) !== resolve(this.#workspace.root, path)) throw new Error(`${path} goes through a symbolic link`);
      return await work();
    } catch (error) {
      const causes = [error, error instanceof Error ? error.cause : null];
      if (causes.some((cause) => hasCode(cause, 'ENOENT') || hasCode(cause, 'ENOTDIR'))) throw new LibraryError('missing', `there is no file ${path}`);
      throw new LibraryError('refused', errorMessage(error));
    }
  }
}
