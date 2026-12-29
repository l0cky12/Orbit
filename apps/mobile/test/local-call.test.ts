import { expect, test, vi } from 'vitest';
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
  const say = (text: string) => listener?.({ kind: 'text', text, final: true });
  return { call, audio, sendSpoken, level, say, chat, error: () => listener?.({ kind: 'error', reason: 'interrupted' }) };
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
  const { chat, call, audio, level, say, sendSpoken, error } = fixture();
  await call.start();
  for (let i = 0; i < 3; i++) level(0.05, false);
  say('Hello');
  expect(sendSpoken.mock.calls).toEqual([['Hello']]);
  const reply = (id: string) => chat.store.set({ transcript: { ...chat.store.get().transcript,
    entries: [{ kind: 'assistant', id, turnId: id, text: 'Welcome home.', model: 'fake', at: 0 }] } });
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
