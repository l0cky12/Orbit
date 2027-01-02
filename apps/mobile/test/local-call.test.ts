import { expect, test, vi } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { addEvents } from '../src/state/transcript';
import { createChat } from '../src/state/chat';
import { createUnsent } from '../src/state/connection';
import { activity, createCall, type CallAudio, type Input } from '../src/voice/call';
import { memoryVault } from './helpers';

function fixture(result: Awaited<ReturnType<CallAudio['start']>> = 'ready', permission = async () => true) {
  const chat = createChat({ sessionId: 'c', client: {} as Parameters<typeof createChat>[0]['client'], unsent: createUnsent(memoryVault()) });
  const sendSpoken = vi.fn(() => 'mine');
  let listener: ((event: Input) => void) | undefined;
  const audio = {
    start: vi.fn(async () => result),
    speak: vi.fn<(text: string) => Promise<void>>(async () => {}),
    interrupt: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    addListener(_name: 'input', handle: (event: Input) => void) {
      listener = handle;
      return { remove: () => { listener = undefined; } };
    },
  };
  const call = createCall(audio, permission, { store: chat.store, sendSpoken });
  const level = (rms: number, playing = true) => listener?.({ kind: 'level', rms, ms: 20, playing });
  const say = (text: string, final = true) => listener?.({ kind: 'text', text, final });
  const noSpeech = () => listener?.({ kind: 'noSpeech' });
  const deliver = (...events: Record<string, unknown>[]) => {
    const before = chat.store.get().transcript;
    const batch = events.map((event, index) => AgentEvent.parse({ turnId: 'mine', seq: before.lastSeq + index + 1, at: new Date(0).toISOString(), ...event }));
    chat.store.set({ transcript: addEvents(before, batch) });
  };
  return { call, audio, sendSpoken, level, say, chat, deliver, noSpeech, error: () => listener?.({ kind: 'error', reason: 'interrupted' }) };
}

test('local test speaks without sending, rejects echo, and stops on sustained speech', async () => {
  const { call, audio, level, say, sendSpoken } = fixture();
  await call.start(true);
  expect(audio.speak).toHaveBeenCalledOnce();
  [0.012, 0.035, 0.012, 0.019].forEach(x => level(x));
  say('This is a local voice test');
  expect(audio.interrupt).not.toHaveBeenCalled();
  expect(audio.speak).toHaveBeenCalledOnce();
  [0.05, 0.06, 0.07, 0.05].forEach(x => level(x));
  expect(audio.interrupt).not.toHaveBeenCalled();
  say('Please', false);
  expect(audio.interrupt).toHaveBeenCalledOnce();
  say('Please stop');
  expect(audio.speak).toHaveBeenCalledTimes(2);
  expect(sendSpoken).not.toHaveBeenCalled();
  call.end();
  call.end();
  say('late');
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(audio.speak).toHaveBeenCalledTimes(2);
});

test('only recognized text enters chat and only a matching committed reply plays', async () => {
  const { deliver, call, audio, level, say, sendSpoken, error } = fixture();
  await call.start();
  for (let i = 0; i < 3; i++) level(0.05, false);
  say('Hello');
  expect(sendSpoken.mock.calls).toEqual([['Hello']]);
  const reply = (turnId: string) => deliver(
    { kind: 'assistant_message', turnId, model: 'fake', content: [{ type: 'text', text: 'Welcome home.' }] },
    { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
  );
  reply('other');
  expect(audio.speak).not.toHaveBeenCalled();
  reply('mine');
  reply('mine');
  expect(audio.speak).toHaveBeenCalledExactlyOnceWith('Welcome home.');
  for (let i = 0; i < 3; i++) level(0.05);
  say('Welcome home');
  expect(sendSpoken).toHaveBeenCalledOnce();
  error();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(call.store.get().active).toBe(false);
});

test.each(['failed', 'cancelled', 'completed', 'chat_cancel'])('a silent %s ends only the matching wait', async (status) => {
  const { call, audio, level, say, deliver } = fixture();
  await call.start();
  for (let i = 0; i < 3; i++) level(0.06, false);
  say('Hello');
  deliver({ kind: 'turn_started', text: 'Hello' }, { kind: 'turn_ended', turnId: 'other', status: 'failed', reason: 'other' });
  expect(call.store.get()).toMatchObject({ status: 'Waiting for reply', notice: null });
  deliver(status === 'chat_cancel' ? { kind: 'chat_cancel' } : { kind: 'turn_ended', status, reason: 'test' });
  expect(call.store.get()).toMatchObject({ active: true, status: 'Listening', notice: expect.stringMatching(
    status === 'failed' ? /failed/i : status === 'completed' ? /without a spoken reply/i : /cancelled/i,
  ) });
  expect(audio.speak).not.toHaveBeenCalled();
  call.end();
});

test.each(Array.from({ length: 32 }, (_, i) => i))('speaks only the final reply for tool event partition %i', async mask => {
  const { call, audio, level, say, deliver } = fixture();
  await call.start();
  for (let i = 0; i < 3; i++) level(0.06, false);
  say('Write it');
  const events = [
    { kind: 'turn_started', text: 'Write it' },
    { kind: 'assistant_message', model: 'fake', content: [{ type: 'text', text: 'On it.' }, { type: 'tool_use' }] },
    { kind: 'tool_call', callId: 'c', tool: 'write_file', input: {}, access: 'safe' },
    { kind: 'tool_result', callId: 'c', status: 'ok', output: 'written' },
    { kind: 'assistant_message', model: 'fake', content: [{ type: 'text', text: 'Done.' }] },
    { kind: 'turn_ended', status: 'completed', reason: '' },
  ];
  let start = 0;
  for (let i = 0; i < events.length; i++) {
    if (i === events.length - 1 || (mask & (1 << i))) {
      expect(audio.speak).not.toHaveBeenCalled();
      deliver(...events.slice(start, i + 1));
      start = i + 1;
    }
  }
  deliver({ kind: 'turn_ended', turnId: 'other', status: 'failed', reason: '' });
  expect(audio.speak).toHaveBeenCalledExactlyOnceWith('Done.');
  call.end();
});

test('permission denial, missing local recognition and late permission never fall back', async () => {
  const denied = fixture('ready', async () => false);
  await denied.call.start();
  expect(denied.audio.start).not.toHaveBeenCalled();
  expect(denied.call.store.get().notice).toMatch(/Settings/);
  const missing = fixture('unavailable');
  await missing.call.start();
  expect(missing.call.store.get().notice).toMatch(/will not switch/);
  expect(missing.audio.stop).toHaveBeenCalledOnce();
  const late = fixture();
  const pending = late.call.start();
  late.call.end();
  await pending;
  expect(late.audio.start).not.toHaveBeenCalled();
});

test('a recognizer restart without a final discards previous voice activity', async () => {
  const { call, level, say, sendSpoken, noSpeech } = fixture();
  await call.start();
  for (let i = 0; i < 3; i++) level(0.06, false);
  noSpeech();
  level(0.06, false);
  say('Noise');
  expect(sendSpoken).not.toHaveBeenCalled();
  call.end();
});

test('a loud impact without words does not cut off playback or send a turn', async () => {
  const { call, level, say, audio, noSpeech, sendSpoken } = fixture();
  await call.start();
  [0.45, 0.25, 0.12, 0.08, 0.04, 0.01].forEach(x => level(x));
  say('...', false);
  noSpeech();
  expect(audio.interrupt).not.toHaveBeenCalled();
  expect(sendSpoken).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) level(0.06);
  say('Stop');
  expect(audio.interrupt).toHaveBeenCalledOnce();
  expect(sendSpoken).toHaveBeenCalledWith('Stop');
  call.end();
});

test('a single spike after a final cannot interrupt the next reply', async () => {
  const { call, level, say, audio } = fixture();
  await call.start(true);
  for (let i = 0; i < 3; i++) level(0.06, false);
  say('Hello');
  level(0.06);
  expect(audio.interrupt).not.toHaveBeenCalled();
  call.end();
});

test('a partial matching playback blocks echo interruption until the words diverge', async () => {
  const { call, level, say, audio } = fixture();
  await call.start(true);
  say('This is a local', false);
  for (let i = 0; i < 3; i++) level(0.06);
  expect(audio.interrupt).not.toHaveBeenCalled();
  say('Please stop', false);
  expect(audio.interrupt).toHaveBeenCalledOnce();
  call.end();
});

test('echo is matched at capture even when the final arrives late, then a fresh repeat is allowed', async () => {
  const { call, level, say, audio } = fixture();
  const now = vi.spyOn(Date, 'now').mockReturnValue(5000);
  try {
    await call.start(true);
    for (let i = 0; i < 3; i++) level(0.06);
    level(0, false);
    now.mockReturnValue(8000);
    say('THIS is a local voice test!');
    expect(audio.speak).toHaveBeenCalledOnce();
    for (let i = 0; i < 3; i++) level(0.06, false);
    say('This is a local voice test');
    expect(audio.speak).toHaveBeenCalledTimes(2);
  } finally {
    now.mockRestore();
    call.end();
  }
});

test('a microphone without any sound says so until it gives sound', async () => {
  const { call, level } = fixture();
  await call.start();
  for (let i = 0; i < 249; i++) level(0, false);
  expect(call.store.get().status).toBe('Listening');
  level(0, false);
  expect(call.store.get().status).toBe('No sound from your microphone');
  level(0.004, false);
  expect(call.store.get().status).toBe('Listening');
  for (let i = 0; i < 300; i++) level(0.004, false);
  expect(call.store.get().status).toBe('Listening');
});

test('the background ends a call, but not while the phone asks for permission', async () => {
  let allow!: () => void;
  const { call, audio } = fixture('ready', () => new Promise(resolve => { allow = () => resolve(true); }));
  const opening = call.start();
  call.background();
  allow();
  await opening;
  expect(audio.start).toHaveBeenCalledOnce();
  expect(call.store.get().status).toBe('Listening');
  call.background();
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(call.store.get().active).toBe(false);
});

test('hang-up while native startup is pending discards its completion and removes listeners', async () => {
  const { call, audio, level, say } = fixture();
  let ready!: () => void;
  audio.start.mockReturnValueOnce(new Promise(resolve => { ready = () => resolve('ready'); }));
  const opening = call.start(true);
  await Promise.resolve();
  expect(audio.start).toHaveBeenCalledOnce();
  call.end();
  ready();
  await opening;
  for (let i = 0; i < 3; i++) level(0.06);
  say('late');
  expect(audio.stop).toHaveBeenCalledOnce();
  expect(audio.speak).not.toHaveBeenCalled();
  expect(audio.interrupt).not.toHaveBeenCalled();
  expect(call.store.get().active).toBe(false);
});

test('compare gates on the same synthetic 20 ms speaker residuals and voice onset', () => {
  const residuals = [0.008, 0.026, 0.018, 0.031, 0.03, 0.01];
  const voice = [0.048, 0.052, 0.047, 0.065];
  function run(hold: number) {
    const gate = activity(0.025, hold);
    const falseFrames = residuals.filter(x => gate(x, 20)).length;
    const delay = 20 * (1 + voice.findIndex(x => gate(x, 20)));
    return { falseFrames, delay };
  }
  expect(run(20)).toEqual({ falseFrames: 3, delay: 20 });
  expect(run(60)).toEqual({ falseFrames: 0, delay: 60 });
});
