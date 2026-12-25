import { createHash } from 'node:crypto';
import { extname } from 'node:path';
import { Worker } from 'node:worker_threads';

/** Light and dark drawings. Each is shown through `<img>`, where a browser runs no script and loads nothing. */
export type Drawing = { light: string; dark: string } | { problem: string };

const COLORS = { light: { bg: '#fcfcfc', fg: '#1c1c1c' }, dark: { bg: '#121212', fg: '#f5f5f5' } };
const TIME_LIMIT_MS = 5_000;
const MEMORY_LIMIT_MB = 256;
const MAX_CACHED = 200;
const TOO_COMPLEX = 'the diagrams on this Page took too long to draw. Use fewer nodes and arrows.';

/** Fixed colors in a diagram are unreadable in one of the two themes. */
const withoutColors = (source: string) => source.replace(/^\s*(?:style|classDef|linkStyle)\s.*$/gm, '');
const withoutImports = (svg: string) => svg.replace(/@import url\('[^']*'\);/g, '');
const keyOf = (source: string) => createHash('sha256').update(source).digest('hex');
const rootColors = ({ bg, fg }: typeof COLORS.light) => `--bg:${bg};--fg:${fg}`;
const imageOf = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

type Drawn = { svg: string } | { problem: string };

/** The layout of a dense diagram can take a minute, so it runs in a thread that can be ended. */
function drawInWorker(sources: string[], timeLimitMs: number): Promise<Drawn[]> {
  const file = new URL(`./diagram-worker${extname(import.meta.url)}`, import.meta.url);
  const worker = new Worker(file, { workerData: { sources, colors: COLORS.light }, resourceLimits: { maxOldGenerationSizeMb: MEMORY_LIMIT_MB }, execArgv: [], env: {} });
  return new Promise((resolve) => {
    const failed = () => sources.map(() => ({ problem: TOO_COMPLEX }));
    const timer = setTimeout(() => resolve(failed()), timeLimitMs);
    worker.once('message', resolve);
    worker.once('error', () => resolve(failed()));
    worker.once('exit', () => clearTimeout(timer));
  }).finally(() => worker.terminate()) as Promise<Drawn[]>;
}

export class Diagrams {
  readonly #cache = new Map<string, Drawing>();
  readonly #timeLimitMs: number;

  constructor(timeLimitMs = TIME_LIMIT_MS) {
    this.#timeLimitMs = timeLimitMs;
  }

  async draw(sources: readonly string[]): Promise<ReadonlyMap<string, Drawing>> {
    const found = new Map(sources.map((source) => [source, this.#cache.get(keyOf(source))]));
    const missing = [...found].flatMap(([source, drawing]) => (drawing ? [] : [source]));
    const drawn = missing.length > 0 ? await drawInWorker(missing.map(withoutColors), this.#timeLimitMs) : [];
    for (const [index, source] of missing.entries()) {
      const result = drawn[index] ?? { problem: TOO_COMPLEX };
      const drawing = 'svg' in result ? themed(withoutImports(result.svg)) : result;
      found.set(source, drawing);
      if ('light' in drawing) this.#keep(keyOf(source), drawing);
    }
    return found as Map<string, Drawing>;
  }

  #keep(key: string, drawing: Drawing): void {
    if (this.#cache.size >= MAX_CACHED) this.#cache.delete(this.#cache.keys().next().value ?? '');
    this.#cache.set(key, drawing);
  }
}

const themed = (svg: string): Drawing => ({
  light: imageOf(svg),
  dark: imageOf(svg.replace(rootColors(COLORS.light), rootColors(COLORS.dark))),
});
