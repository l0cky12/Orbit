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

/**
 * Draws in a thread that can be ended, because the layout of a dense diagram can take a minute. It gives the diagrams up to
 * the first one that takes too long, which is the last in the result.
 */
function drawInWorker(sources: string[], timeLimitMs: number): Promise<Drawn[]> {
  const file = new URL(`./diagram-worker${extname(import.meta.url)}`, import.meta.url);
  const worker = new Worker(file, {
    workerData: { sources: sources.map(withoutColors), colors: colorsOf(LIGHT) },
    resourceLimits: { maxOldGenerationSizeMb: MEMORY_LIMIT_MB },
    execArgv: [],
    env: {},
  });
  const drawn: Drawn[] = [];
  let timer: NodeJS.Timeout;
  return new Promise<Drawn[]>((resolve, reject) => {
    const giveUp = () => resolve([...drawn, TOO_COMPLEX]);
    timer = setTimeout(() => reject(new Error('the thread that draws diagrams did not start')), START_LIMIT_MS);
    worker.on('message', (next: Drawn | 'ready') => {
      clearTimeout(timer);
      if (next !== 'ready') drawn.push(next);
      if (drawn.length === sources.length) resolve(drawn);
      else timer = setTimeout(giveUp, timeLimitMs);
    });
    worker.once('error', (error: NodeJS.ErrnoException) => (error.code === 'ERR_WORKER_OUT_OF_MEMORY' ? giveUp() : reject(error)));
  }).finally(() => {
    clearTimeout(timer);
    void worker.terminate();
  });
}

export class Diagrams {
  readonly #cache = new Map<string, Drawing>();
  #last: Promise<unknown> = Promise.resolve();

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
      const drawn = (await drawInWorker(missing, timeLimitMs)).map(themed);
      for (const [index, drawing] of drawn.entries()) {
        const source = missing[index] ?? '';
        drawings.set(source, drawing);
        if ('light' in drawing) this.#keep(source, drawing);
      }
      missing = missing.slice(drawn.length);
    }
    return drawings;
  }

  #keep(source: string, drawing: Drawing): void {
    if (this.#cache.size >= MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value ?? '');
    this.#cache.set(source, drawing);
  }
}
