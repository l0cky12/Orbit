import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DARK, LIGHT } from './style.js';

/** Light and dark drawings. Each is shown through `<img>`, where a browser runs no script and loads nothing. */
export type Drawing = { light: string; dark: string } | { problem: string };
type Drawn = { svg: string } | { problem: string };

/** The limit for a Page on show is higher, so that a Page that was saved on an idle computer still opens on a busy one. */
export const TIME_LIMIT_MS = { save: 4_000, show: 12_000 };
const START_LIMIT_MS = 30_000;
const MEMORY_LIMIT_MB = 256;
const MAX_CACHED = 200;
const TOO_COMPLEX = { problem: 'it is too complex. Use fewer nodes and arrows.' };

/** Fixed colors in a diagram are unreadable in one of the two themes. */
const withoutColors = (source: string) => source.replace(/^\s*(?:style|classDef|linkStyle)\s.*$/gm, '');
const withoutImports = (svg: string) => svg.replace(/@import url\('[^']*'\);/g, '');
const colorsOf = ({ surface, text }: typeof LIGHT) => ({ bg: surface, fg: text });
const rootStyle = (colors: typeof LIGHT) => `--bg:${colors.surface};--fg:${colors.text}`;
const imageOf = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

function themed(drawn: Drawn): Drawing {
  if ('problem' in drawn) return drawn;
  const svg = withoutImports(drawn.svg);
  return { light: imageOf(svg), dark: imageOf(svg.replace(rootStyle(LIGHT), rootStyle(DARK))) };
}

/** Edits to one Page come in bursts, so a thread that has just drawn stays for the next one. Then it is ended and gives its memory back. */
export const IDLE_MS = 3_000;
/** A thread that is reused keeps what it has built up, and the memory of a busy process grows with its age. So it is replaced after this many batches. */
export const MAX_BATCHES = 5;
/** Batches are not the same size, and a Page holds up to 40 diagrams. So a thread also draws at most this many diagrams in its life. */
export const MAX_DRAWINGS = 40;

type Job = { id: number; drawn: (next: Drawn) => void; failed: (error: NodeJS.ErrnoException) => void };

/**
 * One thread that draws diagrams. The layout of a dense diagram can take a minute, so the thread can be ended. It draws one batch
 * at a time and ends itself when a batch takes too long or fails. Otherwise the one that holds it decides when it ends.
 */
class DrawThread {
  batches = 0;
  drawings = 0;
  closed = false;
  #ready = false;
  #job: Job | null = null;
  #onReady: (() => void) | null = null;
  readonly #worker: Worker;

  constructor() {
    const file = new URL(`./diagram-worker${extname(import.meta.url)}`, import.meta.url);
    this.#worker = new Worker(file, { workerData: { colors: colorsOf(LIGHT) }, resourceLimits: { maxOldGenerationSizeMb: MEMORY_LIMIT_MB }, execArgv: [], env: {} });
    this.#worker.on('message', (message: 'ready' | { job: number; drawn: Drawn }) => {
      if (message === 'ready') {
        this.#ready = true;
        this.#onReady?.();
      } else if (message.job === this.#job?.id) this.#job.drawn(message.drawn);
    });
    this.#worker.on('error', (error: NodeJS.ErrnoException) => (this.#job ? this.#job.failed(error) : this.close()));
    // A thread that stops by itself, or whose message cannot be read, will never answer. The batch ends now, not when its timer runs out.
    this.#worker.on('exit', () => this.#stopped());
    this.#worker.on('messageerror', () => this.#stopped());
    // A batch in progress keeps the process alive through its timer. A thread that waits for the next one must not.
    // A message listener that is added later takes the thread back, so this comes last.
    this.#worker.unref();
  }

  /** Gives the diagrams up to the first one that takes too long, which is the last in the result. */
  draw(sources: string[], timeLimitMs: number): Promise<Drawn[]> {
    const id = ++this.batches;
    this.drawings += sources.length;
    const drawn: Drawn[] = [];
    let timer: NodeJS.Timeout;
    return new Promise<Drawn[]>((resolve, reject) => {
      const settle = (finish: () => void, keep = false) => {
        clearTimeout(timer);
        this.#job = null;
        this.#onReady = null;
        if (!keep) this.close();
        finish();
      };
      const giveUp = () => settle(() => resolve([...drawn, TOO_COMPLEX]));
      const start = () => {
        timer = setTimeout(giveUp, timeLimitMs);
        this.#worker.postMessage({ job: id, sources: sources.map(withoutColors) });
      };
      this.#job = {
        id,
        drawn: (next) => {
          clearTimeout(timer);
          drawn.push(next);
          if (drawn.length === sources.length) settle(() => resolve(drawn), true);
          else timer = setTimeout(giveUp, timeLimitMs);
        },
        failed: (error) => (error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? giveUp() : settle(() => reject(error))),
      };
      if (this.#ready) return start();
      timer = setTimeout(() => settle(() => reject(new Error('the thread that draws diagrams did not start'))), START_LIMIT_MS);
      this.#onReady = () => {
        clearTimeout(timer);
        start();
      };
    });
  }

  #stopped(): void {
    const job = this.#job;
    if (job) job.failed(new Error('the thread that draws diagrams stopped'));
    this.close();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    void this.#worker.terminate();
  }
}

export class Diagrams {
  readonly #cache = new Map<string, Drawing>();
  #last: Promise<unknown> = Promise.resolve();
  #idle: DrawThread | null = null;
  #idleTimer: NodeJS.Timeout | undefined;

  /** Only misses need the worker queue. Empty and fully cached Pages can return immediately. */
  draw(sources: readonly string[], timeLimitMs: number): Promise<ReadonlyMap<string, Drawing>> {
    const drawings = new Map<string, Drawing>();
    for (const source of sources) {
      const known = this.#cache.get(source);
      if (!known) {
        // Recheck all sources when our turn arrives. Earlier calls may have added or evicted drawings.
        const drawing = this.#last.then(() => this.#draw(sources, timeLimitMs));
        this.#last = drawing.catch(() => {});
        return drawing;
      }
      drawings.set(source, known);
    }
    return Promise.resolve(drawings);
  }

  async #draw(sources: readonly string[], timeLimitMs: number): Promise<ReadonlyMap<string, Drawing>> {
    const drawings = new Map<string, Drawing>();
    let missing: string[] = [];
    for (const source of new Set(sources)) {
      const known = this.#cache.get(source);
      if (known) drawings.set(source, known);
      else missing.push(source);
    }
    while (missing.length > 0) {
      const drawn = (await this.#drawBatch(missing, timeLimitMs)).map(themed);
      for (const [index, drawing] of drawn.entries()) {
        const source = missing[index] ?? '';
        drawings.set(source, drawing);
        if ('light' in drawing) this.#keep(source, drawing);
      }
      missing = missing.slice(drawn.length);
    }
    return drawings;
  }

  /** Edits come in bursts, so the thread waits for the next batch of this instance, and for no other. */
  async #drawBatch(sources: string[], timeLimitMs: number): Promise<Drawn[]> {
    clearTimeout(this.#idleTimer);
    const idle = this.#idle;
    this.#idle = null;
    const thread = idle && !idle.closed && idle.drawings + sources.length <= MAX_DRAWINGS ? idle : new DrawThread();
    if (thread !== idle) idle?.close();
    const drawn = await thread.draw(sources, timeLimitMs);
    if (!thread.closed && thread.batches < MAX_BATCHES && thread.drawings < MAX_DRAWINGS) {
      this.#idle = thread;
      this.#idleTimer = setTimeout(() => this.#release(), IDLE_MS).unref();
    } else thread.close();
    return drawn;
  }

  #release(): void {
    this.#idle?.close();
    this.#idle = null;
  }

  #keep(source: string, drawing: Drawing): void {
    if (this.#cache.size >= MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value ?? '');
    this.#cache.set(source, drawing);
  }
}
