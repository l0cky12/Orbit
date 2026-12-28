import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, it, vi } from 'vitest';
import { Diagrams, IDLE_MS, MAX_BATCHES, MAX_DRAWINGS } from '../src/pages/diagrams.js';

type Spawned = { worker: Worker; options: ConstructorParameters<typeof Worker>[1]; exited: boolean };
const spawned = vi.hoisted((): Spawned[] => []);
// The next message posted to any thread is withheld. The test then decides what happens before it is delivered.
const intercept = vi.hoisted((): { next: ((deliver: () => void) => void) | undefined } => ({ next: undefined }));

vi.mock('node:worker_threads', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:worker_threads')>();
  class Recording extends original.Worker {
    constructor(file: ConstructorParameters<typeof Worker>[0], options: ConstructorParameters<typeof Worker>[1]) {
      super(file, options);
      const entry = { worker: this, options, exited: false };
      spawned.push(entry);
      this.once('exit', () => (entry.exited = true));
    }

    override postMessage(...args: Parameters<InstanceType<typeof original.Worker>['postMessage']>) {
      const take = intercept.next;
      if (!take) return super.postMessage(...args);
      intercept.next = undefined;
      take(() => super.postMessage(...args));
    }
  }
  return { ...original, Worker: Recording };
});

const diagram = (label: string) => `graph TD\n  A[${label}] --> B[End]`;
const liveSince = (before: number) => spawned.slice(before).filter(({ exited }) => !exited).length;
const exitOf = ({ worker, exited }: Spawned) => (exited ? Promise.resolve() : once(worker, 'exit'));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SAVE = 5_000;
const many = (tag: string, count: number) => Array.from({ length: count }, (_, at) => diagram(`${tag} ${at}`));

describe('the thread that draws diagrams', () => {
  it('draws a burst of edits in one thread and gives the same drawings as a new thread each time', async ({ expect }) => {
    const before = spawned.length;
    const burst = new Diagrams();
    const edits = Array.from({ length: 5 }, (_, at) => diagram(`Edit ${at}`));
    const reused = [];
    for (const edit of edits) reused.push((await burst.draw([edit], SAVE)).get(edit));
    expect(spawned.length - before).toBe(1);
    for (const [at, edit] of edits.entries()) expect((await new Diagrams().draw([edit], SAVE)).get(edit)).toEqual(reused[at]);
  });

  it('keeps the limits of a thread that is started for one batch', async ({ expect }) => {
    const before = spawned.length;
    await new Diagrams().draw([diagram('Limits')], SAVE);
    const { options } = spawned[before] ?? expect.unreachable();
    expect(options).toMatchObject({ resourceLimits: { maxOldGenerationSizeMb: 256 }, env: {}, execArgv: [] });
  });

  it('never shares a thread between two instances, and keeps their drawings apart', async ({ expect }) => {
    const before = spawned.length;
    const [first, second] = [new Diagrams(), new Diagrams()];
    const own = (tag: string) => Array.from({ length: 3 }, (_, at) => diagram(`${tag} ${at}`));
    const [one, two] = [own('First'), own('Second')];
    const [a, b] = await Promise.all([first.draw(one, SAVE), second.draw(two, SAVE)]);
    const [a2, b2] = await Promise.all([first.draw([...one, diagram('First more')], SAVE), second.draw([...two, diagram('Second more')], SAVE)]);
    expect(spawned.length - before).toBe(2);
    for (const source of one) expect(b.has(source) || b2.has(source)).toBe(false);
    for (const source of two) expect(a.has(source) || a2.has(source)).toBe(false);
    const reference = new Diagrams();
    for (const [drawn, sources] of [[a2, [...one, diagram('First more')]], [b2, [...two, diagram('Second more')]]] as const) {
      const alone = await reference.draw(sources, SAVE);
      for (const source of sources) expect(drawn.get(source)).toEqual(alone.get(source));
    }
  });

  it('ends the thread when nothing arrives for a while, and starts a new one for the next edit', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw([diagram('Idle one')], SAVE);
    const first = spawned[before] ?? expect.unreachable();
    await wait(IDLE_MS / 2);
    expect(first.exited).toBe(false);
    await diagrams.draw([diagram('Idle two')], SAVE);
    expect(spawned.length - before).toBe(1);
    await Promise.race([exitOf(first), wait(IDLE_MS + 1_000)]);
    expect(first.exited).toBe(true);
    expect(liveSince(before)).toBe(0);
    await diagrams.draw([diagram('Idle three')], SAVE);
    expect(spawned.length - before).toBe(2);
  });

  it('ends a thread as soon as it has drawn its share, and never gives it more than that', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw(many('First', MAX_DRAWINGS - 10), SAVE);
    const first = spawned[before] ?? expect.unreachable();
    expect(first.exited).toBe(false);
    await diagrams.draw(many('Second', 10), SAVE);
    expect(spawned.length - before).toBe(1);
    await Promise.race([exitOf(first), wait(IDLE_MS / 2)]);
    expect(first.exited).toBe(true);
    await diagrams.draw([diagram('Third')], SAVE);
    expect(spawned.length - before).toBe(2);
    await diagrams.draw(many('Fourth', MAX_DRAWINGS), SAVE);
    expect(spawned.length - before).toBe(3);
    await Promise.all(spawned.slice(before + 1).map(exitOf));
    expect(liveSince(before)).toBe(0);
  });

  it('does not reuse a thread for a batch that would take it past its share', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw(many('Big', MAX_DRAWINGS - 5), SAVE);
    const first = spawned[before] ?? expect.unreachable();
    const drawn = await diagrams.draw(many('Next', 6), SAVE);
    expect(drawn.size).toBe(6);
    await exitOf(first);
    expect(spawned.length - before).toBe(2);
    expect(liveSince(before)).toBe(1);
  });

  it('replaces a thread that has drawn many batches', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    for (let at = 0; at < MAX_BATCHES; at++) await diagrams.draw([diagram(`Batch ${at}`)], SAVE);
    expect(spawned.length - before).toBe(1);
    const old = spawned[before] ?? expect.unreachable();
    await diagrams.draw([diagram('One more')], SAVE);
    await exitOf(old);
    expect(spawned.length - before).toBe(2);
  });

  it('ends a thread that takes too long, and the next edits draw as before', async ({ expect }) => {
    const before = spawned.length;
    const nodes = (name: string) => Array.from({ length: 30 }, (_, at) => name + at).join(' & ');
    const dense = `graph TD\n${nodes('A')} --> ${nodes('B')}`;
    const diagrams = new Diagrams();
    await diagrams.draw([diagram('Before')], SAVE);
    const warm = spawned[before] ?? expect.unreachable();
    const drawn = await diagrams.draw([diagram('Fast'), dense, diagram('After')], 1_000);
    expect(drawn.get(dense)).toEqual({ problem: expect.stringContaining('too complex') });
    expect(drawn.get(diagram('After'))).toHaveProperty('light');
    await exitOf(warm);
    for (const label of ['Next', 'Again']) expect((await diagrams.draw([diagram(label)], SAVE)).get(diagram(label))).toHaveProperty('light');
    expect(liveSince(before)).toBe(1);
    expect(spawned.length - before).toBe(2);
  });

  it('draws the diagram after one that cannot be drawn, in the same thread', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    const drawn = await diagrams.draw(['gantt', diagram('Fine')], SAVE);
    expect(drawn.get('gantt')).toHaveProperty('problem');
    expect(drawn.get(diagram('Fine'))).toHaveProperty('light');
    expect((await diagrams.draw([diagram('Next')], SAVE)).get(diagram('Next'))).toHaveProperty('light');
    expect(spawned.length - before).toBe(1);
  });

  it('drops a drawing that belongs to another batch', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw([diagram('Stale one')], SAVE);
    const { worker } = spawned[before] ?? expect.unreachable();
    const forged = { svg: '<svg>forged</svg>' };
    worker.emit('message', { job: 1, drawn: forged });
    const withheld = new Promise<() => void>((resolve) => (intercept.next = resolve));
    const pending = diagrams.draw([diagram('Stale two')], SAVE);
    const deliver = await withheld;
    worker.emit('message', { job: 1, drawn: forged });
    worker.emit('message', { job: 99, drawn: forged });
    deliver();
    const drawn = (await pending).get(diagram('Stale two'));
    worker.emit('message', { job: 2, drawn: forged });
    expect(JSON.stringify(drawn)).not.toContain(Buffer.from('<svg>forged</svg>').toString('base64'));
    expect(drawn).toHaveProperty('light');
    expect((await diagrams.draw([diagram('Stale three')], SAVE)).get(diagram('Stale three'))).toHaveProperty('light');
    expect(spawned.length - before).toBe(1);
  });

  it('ends a batch at once when its thread stops, and draws the next batch in a new thread', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw([diagram('Warm')], SAVE);
    const { worker } = spawned[before] ?? expect.unreachable();
    intercept.next = () => void worker.terminate();
    await expect(diagrams.draw([diagram('Stopped')], 20_000)).rejects.toThrow('stopped');
    expect(intercept.next).toBeUndefined();
    expect((await diagrams.draw([diagram('After stop')], SAVE)).get(diagram('After stop'))).toHaveProperty('light');
    expect(spawned.length - before).toBe(2);
    expect(liveSince(before)).toBe(1);
  });

  it('ends a batch at once when a message from its thread cannot be read', async ({ expect }) => {
    const before = spawned.length;
    const diagrams = new Diagrams();
    await diagrams.draw([diagram('Warm')], SAVE);
    const first = spawned[before] ?? expect.unreachable();
    intercept.next = () => first.worker.emit('messageerror', new Error('cannot be read'));
    await expect(diagrams.draw([diagram('Unreadable')], 20_000)).rejects.toThrow('stopped');
    expect(intercept.next).toBeUndefined();
    await exitOf(first);
    expect((await diagrams.draw([diagram('After error')], SAVE)).get(diagram('After error'))).toHaveProperty('light');
    expect(spawned.length - before).toBe(2);
  });

  it('lets the process exit while a thread waits for the next edit', async ({ expect }) => {
    // The child times itself from its last drawing to the end of its work, so starting the process is not in the number.
    const script = `const { Diagrams } = await import(${JSON.stringify(join(import.meta.dirname, '../dist/pages/diagrams.js'))});
const diagrams = new Diagrams();
for (const label of ['one', 'two']) await diagrams.draw(['graph TD\\nA[' + label + '] --> B'], 5000);
const drawn = performance.now();
process.once('beforeExit', () => console.log(performance.now() - drawn));`;
    const { exit, waited } = await new Promise<{ exit: number | null; waited: number }>((resolve) => {
      let out = '';
      const child = execFile(process.execPath, ['--input-type=module', '-e', script], { timeout: 60_000 });
      child.stdout?.on('data', (chunk: string) => (out += chunk));
      child.on('exit', (code) => resolve({ exit: code, waited: out.trim() ? Number(out) : Number.NaN }));
    });
    expect(exit).toBe(0);
    expect(waited).toBeLessThan(IDLE_MS / 2);
  });
});
