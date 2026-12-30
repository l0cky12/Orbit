import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from '../src/db.js';
import { EventLog, type AgentEvent, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import { call, closeLater, makeHome, Session, startInProcess } from './helpers.js';
import { FakeProvider } from '../src/fake.js';

const SECRET = 'dummy-secret-value-123';
const chat = { kind: 'chat' } as const;
const usage = { contextTokens: 1, outputTokens: 1 };
const created = (origin: object = chat): EventBody => ({ kind: 'session_created', title: 'chat', origin: origin as never, selection: { provider: 'fake', model: 'default' } });
const segment = (summary: { text: string; through: number } | null): EventBody => ({ kind: 'segment_started', system: 'system', tools: [], summary });
const started = (turnId: string, text = `ask ${turnId}`): EventBody => ({ kind: 'turn_started', turnId, text, context: '' });
const ended = (turnId: string): EventBody => ({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
const answer = (turnId: string, text = `reply ${turnId}`): EventBody => ({
  kind: 'assistant_message',
  turnId,
  content: [{ type: 'thinking', thinking: `thought ${turnId}`, signature: `sig ${turnId}` }, { type: 'text', text }],
  stopReason: 'end_turn',
  usage,
  model: 'fake',
});
const finished = (turnId: string, text?: string): EventBody[] => [started(turnId), answer(turnId, text), ended(turnId)];

function countingDb(db: Db) {
  const counter = { rows: 0 };
  const prepare = db.prepare.bind(db) as (sql: string) => { all: (...args: unknown[]) => unknown[] };
  (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    statement.all = (...args) => {
      const rows = all(...args);
      counter.rows += rows.length;
      return rows;
    };
    return statement;
  };
  return counter;
}

function setup(known: Record<string, string> = {}) {
  const db = closeLater(openDatabase(join(makeHome().path, 'agentd.sqlite')));
  const counter = countingDb(db);
  const writer = new EventLog(db, new Secrets({}));
  const secrets = new Secrets(known);
  const log = new EventLog(db, secrets);
  const through = (id: string, turnId: string) => {
    const event = log.read(id).find((other) => other.kind === 'turn_ended' && other.turnId === turnId);
    if (!event) throw new Error(`no end for ${turnId}`);
    return event.seq;
  };
  const rowsOf = <T>(work: () => T) => {
    counter.rows = 0;
    const value = work();
    return { value, rows: counter.rows };
  };
  /** An ordinary chat of `turns` finished turns, a summary of all of them, then one open turn. */
  const summarized = (id: string, turns = 6, origin: object = chat) => {
    writer.append(id, [created(origin), segment(null), ...Array.from({ length: turns }, (_, i) => finished(`t${i}`)).flat()]);
    writer.append(id, [segment({ text: 'so far', through: through(id, `t${turns - 1}`) }), started('open')]);
  };
  return { db, writer, secrets, log, through, rowsOf, summarized };
}

const total = (log: EventLog, id: string) => log.read(id).length;
const thinking = (events: AgentEvent[]) => events.filter((event) => event.kind === 'assistant_message').flatMap((event) => event.content.filter((block) => block.type === 'thinking'));

describe('stepReader', () => {
  it('reads the whole history once, then only what is newer than the summarized turns', ({ expect }) => {
    const { writer, log, rowsOf, summarized } = setup();
    summarized('s', 6);
    const all = total(log, 's');
    const step = log.stepReader('s');
    const first = rowsOf(step);
    expect(first.rows).toBe(all);
    expect(first.value).toEqual(log.read('s'));

    writer.append('s', [{ kind: 'assistant_message', turnId: 'open', content: [{ type: 'tool_use', id: 'c1', name: 'read_file', input: {} }], stopReason: 'tool_use', usage, model: 'fake' }]);
    const second = rowsOf(step);
    expect(second.rows).toBe(3);
    expect(second.value).toEqual(log.read('s'));

    writer.append('s', [{ kind: 'tool_call', turnId: 'open', callId: 'c1', tool: 'read_file', input: {}, access: 'safe' }, { kind: 'tool_result', turnId: 'open', callId: 'c1', status: 'ok', output: 'x' }]);
    const third = rowsOf(step);
    expect(third.rows).toBe(5);
    expect(third.value).toEqual(log.read('s'));
  });

  it('keeps full history, including tool ids and ordering, identical to a full read at every step', ({ expect }) => {
    const { writer, log, summarized } = setup();
    summarized('s', 4);
    const step = log.stepReader('s');
    const bodies: EventBody[][] = [
      [{ kind: 'assistant_message', turnId: 'open', content: [{ type: 'tool_use', id: 'c1', name: 'write_file', input: { path: 'a' } }], stopReason: 'tool_use', usage, model: 'fake' }],
      [{ kind: 'tool_call', turnId: 'open', callId: 'c1', tool: 'write_file', input: { path: 'a' }, access: 'needs_approval' }, { kind: 'waiting_approval', turnId: 'open', callId: 'c1', reason: 'write' }],
      [{ kind: 'approval_decided', turnId: 'open', callId: 'c1', decision: 'approve', note: '' }, { kind: 'tool_started', turnId: 'open', callId: 'c1' }],
      [{ kind: 'tool_result', turnId: 'open', callId: 'c1', status: 'ok', output: 'done' }],
      [answer('open'), ended('open')],
    ];
    expect(step()).toEqual(log.read('s'));
    for (const body of bodies) {
      writer.append('s', body);
      expect(step()).toEqual(log.read('s'));
    }
  });

  it('does not reuse anything for a chat with no summary', ({ expect }) => {
    const { writer, log, rowsOf } = setup();
    writer.append('s', [created(), segment(null), ...finished('a'), started('open')]);
    const step = log.stepReader('s');
    step();
    writer.append('s', [answer('open')]);
    const again = rowsOf(step);
    expect(again.rows).toBe(total(log, 's'));
    expect(again.value).toEqual(log.read('s'));
  });

  describe('rejects histories it cannot prove are settled', () => {
    const cases: Array<[string, (ctx: ReturnType<typeof setup>) => void]> = [
      ['a scheduled session', ({ summarized }) => summarized('s', 3, { kind: 'cron', jobId: 'daily', scheduledFor: '2026-01-01T00:00:00Z' })],
      ['a subagent session', ({ summarized }) => summarized('s', 3, { kind: 'subagent', parentSessionId: 'p', parentCallId: 'c' })],
      [
        'a summary that ends in the middle of a turn',
        ({ writer, log }) => {
          writer.append('s', [created(), segment(null), ...finished('a'), started('b'), answer('b')]);
          const mid = log.read('s').find((event) => event.kind === 'assistant_message' && event.turnId === 'b')?.seq ?? 0;
          writer.append('s', [segment({ text: 'so far', through: mid }), ended('b')]);
        },
      ],
      [
        'a summary through a sequence number that does not exist',
        ({ writer }) => writer.append('s', [created(), segment(null), ...finished('a'), segment({ text: 'so far', through: 99_999 }), started('open')]),
      ],
      [
        'a summary that names itself',
        ({ writer, log }) => {
          writer.append('s', [created(), segment(null), ...finished('a')]);
          const next = Math.max(...log.read('s').map((event) => event.seq)) + 1;
          writer.append('s', [segment({ text: 'so far', through: next }), started('open')]);
        },
      ],
      [
        'a turn that is still open before the summary',
        ({ writer, log }) => {
          writer.append('s', [created(), segment(null), started('a'), started('b'), answer('b'), ended('b')]);
          writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
        },
      ],
      [
        'a last segment without a summary',
        ({ writer, through }) => {
          writer.append('s', [created(), segment(null), ...finished('a')]);
          writer.append('s', [segment({ text: 'so far', through: through('s', 'a') }), segment(null), started('open')]);
        },
      ],
    ];
    it.each(cases)('%s', (_name, build) => {
      const ctx = setup();
      build(ctx);
      const step = ctx.log.stepReader('s');
      step();
      ctx.writer.append('s', [answer('open')]);
      const again = ctx.rowsOf(step);
      expect(again.rows).toBe(total(ctx.log, 's'));
      expect(again.value).toEqual(ctx.log.read('s'));
    });
  });

  describe('when redaction changes', () => {
    it('reads everything again after a value is hidden that an earlier row holds', ({ expect }) => {
      const { writer, log, secrets, rowsOf } = setup();
      writer.append('s', [created(), segment(null), ...finished('t0', `the key is ${SECRET}`), ...finished('t1')]);
      writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
      const step = log.stepReader('s');
      step();
      writer.append('s', [answer('open')]);
      expect(rowsOf(step).rows).toBe(3);
      secrets.hide({ KEY: SECRET });
      const after = rowsOf(step);
      expect(after.rows).toBe(total(log, 's'));
      expect(after.value).toEqual(log.read('s'));
    });

    it('removes thinking from every earlier event when a stored value in the prefix becomes hidden', ({ expect }) => {
      const { writer, log, secrets } = setup();
      writer.append('s', [created(), segment(null), ...finished('t0', `the key is ${SECRET}`), ...finished('t1')]);
      writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
      const step = log.stepReader('s');
      expect(thinking(step())).toHaveLength(2);
      writer.append('s', [answer('open')]);
      expect(thinking(step())).toHaveLength(3);
      secrets.hide({ KEY: SECRET });
      const events = step();
      expect(events).toEqual(log.read('s'));
      expect(thinking(events)).toHaveLength(0);
    });

    it('removes thinking everywhere when only a newer row holds a value that is already hidden', ({ expect }) => {
      const { writer, log } = setup({ KEY: SECRET });
      writer.append('s', [created(), segment(null), ...finished('t0'), ...finished('t1')]);
      writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
      const step = log.stepReader('s');
      expect(thinking(step())).toHaveLength(2);
      writer.append('s', [answer('open', `the key is ${SECRET}`)]);
      const events = step();
      expect(events).toEqual(log.read('s'));
      expect(thinking(events)).toHaveLength(0);
      expect(JSON.stringify(events)).not.toContain(SECRET);
      expect(thinking(step())).toHaveLength(0);
    });

    it('never keeps a prefix that the first read had to redact', ({ expect }) => {
      const { writer, log, rowsOf } = setup({ KEY: SECRET });
      writer.append('s', [created(), segment(null), ...finished('t0', `the key is ${SECRET}`)]);
      writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
      const step = log.stepReader('s');
      const first = step();
      expect(thinking(first)).toHaveLength(0);
      writer.append('s', [answer('open')]);
      const again = rowsOf(step);
      expect(again.rows).toBe(total(log, 's'));
      expect(again.value).toEqual(log.read('s'));
    });

    it('follows a rotating value that appears in the kept turns', ({ expect }) => {
      const { writer, log, secrets, rowsOf } = setup();
      secrets.hideRotating('TOKEN', ['dummy-token-aaaaaaaaaa']);
      writer.append('s', [created(), segment(null), ...finished('t0', 'old dummy-token-bbbbbbbbbb here'), ...finished('t1')]);
      writer.append('s', [segment({ text: 'so far', through: log.read('s').at(-1)?.seq ?? 0 }), started('open')]);
      const step = log.stepReader('s');
      expect(JSON.stringify(step())).toContain('dummy-token-bbbbbbbbbb');
      writer.append('s', [answer('open')]);
      expect(rowsOf(step).rows).toBe(3);
      secrets.hideRotating('TOKEN', ['dummy-token-bbbbbbbbbb']);
      const events = step();
      expect(JSON.stringify(events)).not.toContain('dummy-token-bbbbbbbbbb');
      expect(events).toEqual(log.read('s'));
      expect(thinking(events)).toHaveLength(0);
    });

    it('rebuilds the kept turns under the new redaction and reuses them afterwards', ({ expect }) => {
      const { writer, log, secrets, rowsOf, summarized } = setup();
      summarized('s', 4);
      const step = log.stepReader('s');
      step();
      secrets.hide({ OTHER: 'dummy-other-value-456' });
      writer.append('s', [answer('open')]);
      const rebuilt = rowsOf(step);
      expect(rebuilt.rows).toBe(total(log, 's'));
      writer.append('s', [ended('open')]);
      const reused = rowsOf(step);
      expect(reused.rows).toBeLessThan(total(log, 's'));
      expect(reused.value).toEqual(log.read('s'));
    });
  });

  it('hands out fresh arrays and frozen kept events, so a caller cannot change what later steps see', ({ expect }) => {
    const { writer, log, summarized } = setup();
    summarized('s', 4);
    const step = log.stepReader('s');
    const first = step();
    writer.append('s', [answer('open')]);
    const second = step();
    expect(second).not.toBe(first);
    const [head] = second;
    expect(Object.isFrozen(head)).toBe(true);
    expect(() => {
      (head as { title: string }).title = 'changed';
    }).toThrow(TypeError);
    const origin = head?.kind === 'session_created' ? head.origin : undefined;
    expect(Object.isFrozen(origin)).toBe(true);
    second.length = 0;
    writer.append('s', [ended('open')]);
    expect(step()).toEqual(log.read('s'));
  });

  it.for([1, 2, 4, 16])('drops %i rolled-back turns before their sequence numbers are reused', (turns, { expect }) => {
    const { writer, log, through } = setup();
    const step = log.stepReader('s');
    const history = [created(), segment(null), ...Array.from({ length: turns }, (_, i) => finished('t' + i)).flat()];
    let seen = 0;
    expect(() =>
      log.transaction(() => {
        writer.append('s', history);
        writer.append('s', [segment({ text: 'so far', through: through('s', 't' + (turns - 1)) }), started('open')]);
        seen = step().length;
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect(seen).toBe(history.length + 2);
    expect(log.read('s')).toEqual([]);
    expect(step()).toEqual([]);

    writer.append('s', [created(), segment(null), started('other'), answer('other')]);
    const rebuilt = step();
    expect(rebuilt).toEqual(log.read('s'));
    expect(rebuilt).toHaveLength(4);
  });

  it.for([1, 2, 4, 16])('forgets rolled-back rows after %i summarized turns', (turns, { expect }) => {
    const { writer, log, summarized } = setup();
    summarized('s', turns);
    const step = log.stepReader('s');
    step();
    expect(() =>
      log.transaction(() => {
        writer.append('s', [answer('open'), ended('open')]);
        expect(step()).toEqual(log.read('s'));
        throw new Error('roll back');
      }),
    ).toThrow('roll back');
    expect(step()).toEqual(log.read('s'));
    writer.append('s', [answer('open', 'other reply')]);
    expect(step()).toEqual(log.read('s'));
  });

  it('keeps no state between readers', ({ expect }) => {
    const { writer, log, rowsOf, summarized } = setup();
    summarized('s', 4);
    log.stepReader('s')();
    writer.append('s', [answer('open')]);
    const fresh = rowsOf(log.stepReader('s'));
    expect(fresh.rows).toBe(total(log, 's'));
  });
});

describe('Engine advance with a summarized chat', () => {
  const script = async (reader: 'step' | 'full') => {
    const spy = reader === 'full' ? vi.spyOn(EventLog.prototype, 'stepReader').mockImplementation(function (this: EventLog, id: string) { return () => this.read(id); }) : undefined;
    try {
      const home = makeHome({ compactAtTokens: 1_500 });
      const provider = new FakeProvider();
      const { api } = await startInProcess(home, provider);
      const session = await Session.create(api);
      await session.send(`the launch code word is heron ${'filler '.repeat(1_500)}END`);
      await session.send('recall heron');
      await session.send([call('read_file', { path: 'a.txt' }), call('read_file', { path: 'b.txt' }), call('write_file', { path: 'a.txt', content: 'x' }), call('read_file', { path: 'a.txt' })].join('\n'));
      expect((await session.view()).status).toBe('waiting_approval');
      await session.decideNext('approve');
      const events = await session.events();
      const ids = new Map<string, string>();
      const normalized = (value: unknown) =>
        JSON.stringify(value, (_, part: unknown) => typeof part === 'string' ? part.replaceAll(home.path, '<home>') : part)
          .replaceAll(session.id, '<session>')
          .replace(/Current time: [^\\"]*/g, 'Current time: <now>')
          .replace(/fake_[0-9a-f]{24}/g, (id) => ids.get(id) ?? (ids.set(id, `call_${ids.size}`), `call_${ids.size - 1}`));
      return { requests: normalized(provider.requests), kinds: events.map((event) => event.kind), summaries: events.filter((event) => event.kind === 'segment_started' && event.summary).length };
    } finally {
      spy?.mockRestore();
    }
  };

  it('sends the model the same requests as reading the whole log at every step', async ({ expect }) => {
    const full = await script('full');
    const step = await script('step');
    expect(step.summaries).toBeGreaterThan(0);
    expect(step.kinds.filter((kind) => kind === 'approval_decided')).toHaveLength(1);
    expect(step.kinds).toEqual(full.kinds);
    expect(JSON.parse(step.requests)).toEqual(JSON.parse(full.requests));
  });
});
