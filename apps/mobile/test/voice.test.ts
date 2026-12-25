import { expect, test } from 'vitest';
import { BARS, createDictation, insertHeard, notices, type Recognizer, type RecognizerEvent } from '../src/voice/dictation';

function fakeRecognizer({ allowed = true, startFails = false } = {}) {
  const calls: string[] = [];
  let emit: ((event: RecognizerEvent) => void) | null = null;
  let answer: (allowed: boolean) => void = () => {};
  const recognizer: Recognizer = {
    requestPermission: () => new Promise((resolve) => (answer = resolve)),
    start() {
      calls.push('start');
      if (startFails) throw new Error('no recognizer');
    },
    stop: () => void calls.push('stop'),
    abort: () => void calls.push('abort'),
    listen(onEvent) {
      emit = onEvent;
      return () => (emit = null);
    },
  };
  return {
    recognizer,
    calls,
    allow: () => answer(allowed),
    emit: (event: RecognizerEvent) => emit?.(event),
    isListening: () => emit !== null,
  };
}

async function recording(options?: Parameters<typeof fakeRecognizer>[0]) {
  const fake = fakeRecognizer(options);
  const dictation = createDictation(fake.recognizer);
  const heard: string[] = [];
  dictation.connect((text) => heard.push(text));
  const started = dictation.start();
  fake.allow();
  await started;
  return { ...fake, dictation, heard, voice: () => dictation.store.get().voice };
}

test('the transcript goes after typed text with a space', () => {
  expect(insertHeard('Book a table', null, 'for two')).toEqual({ text: 'Book a table for two', cursor: 20 });
  expect(insertHeard('Book a table ', null, ' for two ')).toEqual({ text: 'Book a table for two', cursor: 20 });
  expect(insertHeard('', null, 'Hello')).toEqual({ text: 'Hello', cursor: 5 });
});

test('the transcript goes in at the cursor, and replaces a selection', () => {
  expect(insertHeard('Book table', { start: 4, end: 4 }, 'a')).toEqual({ text: 'Book a table', cursor: 6 });
  expect(insertHeard('Book a table', { start: 0, end: 0 }, 'Please')).toEqual({ text: 'Please Book a table', cursor: 6 });
  expect(insertHeard('Book a big table', { start: 7, end: 10 }, 'round')).toEqual({ text: 'Book a round table', cursor: 12 });
  expect(insertHeard('Hi', { start: 9, end: 40 }, 'there')).toEqual({ text: 'Hi there', cursor: 8 });
});

test('stopping types what was heard, and never sends it', async () => {
  const { dictation, emit, calls, heard, voice, isListening } = await recording();
  expect(voice()).toEqual({ kind: 'listening', levels: Array(BARS).fill(0) });
  emit({ kind: 'text', transcript: 'Remind me', isFinal: true });
  emit({ kind: 'text', transcript: 'to buy', isFinal: false });
  emit({ kind: 'text', transcript: 'to buy tea', isFinal: false });
  dictation.stop();
  expect(voice()).toEqual({ kind: 'finishing' });
  emit({ kind: 'end' });
  expect(calls).toEqual(['start', 'stop']);
  expect(heard).toEqual(['Remind me to buy tea']);
  expect(voice()).toEqual({ kind: 'idle', notice: null });
  expect(isListening()).toBe(false);
});

test('the waveform shows the latest levels, kept between 0 and 1', async () => {
  const { emit, voice } = await recording();
  for (const level of [0.2, 1.7, -0.3]) emit({ kind: 'level', level });
  const now = voice();
  expect(now.kind === 'listening' && now.levels.slice(-3)).toEqual([0.2, 1, 0]);
  expect(now.kind === 'listening' && now.levels.length).toBe(BARS);
});

test('cancel discards the recording', async () => {
  const { dictation, emit, calls, heard, voice, isListening } = await recording();
  emit({ kind: 'text', transcript: 'never mind', isFinal: true });
  dictation.cancel();
  emit({ kind: 'end' });
  expect(calls).toEqual(['start', 'abort']);
  expect(heard).toEqual([]);
  expect(voice()).toEqual({ kind: 'idle', notice: null });
  expect(isListening()).toBe(false);
});

test('cancel while the permission prompt is open does not record', async () => {
  const fake = fakeRecognizer();
  const dictation = createDictation(fake.recognizer);
  const started = dictation.start();
  dictation.cancel();
  fake.allow();
  await started;
  expect(fake.calls).toEqual([]);
  expect(dictation.store.get().voice).toEqual({ kind: 'idle', notice: null });
});

test('a denied permission says how to allow it and does not record', async () => {
  const { calls, voice } = await recording({ allowed: false });
  expect(calls).toEqual([]);
  expect(voice()).toEqual({ kind: 'idle', notice: notices.denied });
});

test('errors show a short message and type nothing', async () => {
  for (const [code, notice] of [
    ['no-speech', notices.silent],
    ['network', notices.offline],
    ['not-allowed', notices.denied],
    ['audio-capture', notices.busy],
    ['something-new', notices.unavailable],
  ] as const) {
    const { emit, heard, voice } = await recording();
    emit({ kind: 'error', code });
    emit({ kind: 'end' });
    expect(heard).toEqual([]);
    expect(voice()).toEqual({ kind: 'idle', notice });
  }
});

test('an error after some speech still types what was heard', async () => {
  const silent = await recording();
  silent.emit({ kind: 'text', transcript: 'call mom', isFinal: false });
  silent.emit({ kind: 'error', code: 'no-speech' });
  expect(silent.heard).toEqual(['call mom']);
  expect(silent.voice()).toEqual({ kind: 'idle', notice: null });

  const offline = await recording();
  offline.emit({ kind: 'text', transcript: 'call', isFinal: true });
  offline.emit({ kind: 'error', code: 'network' });
  expect(offline.heard).toEqual(['call']);
  expect(offline.voice()).toEqual({ kind: 'idle', notice: notices.offline });
});

test('stopping before any speech says nothing was heard', async () => {
  const { dictation, emit, heard, voice } = await recording();
  dictation.stop();
  emit({ kind: 'end' });
  expect(heard).toEqual([]);
  expect(voice()).toEqual({ kind: 'idle', notice: notices.silent });
  dictation.dismiss();
  expect(voice()).toEqual({ kind: 'idle', notice: null });
});

test('a recognizer that cannot start says so', async () => {
  const { voice, isListening } = await recording({ startFails: true });
  expect(voice()).toEqual({ kind: 'idle', notice: notices.unavailable });
  expect(isListening()).toBe(false);
});

test('leaving the chat stops the recording', async () => {
  const fake = fakeRecognizer();
  const dictation = createDictation(fake.recognizer);
  const disconnect = dictation.connect(() => {});
  const started = dictation.start();
  fake.allow();
  await started;
  disconnect();
  expect(fake.calls).toEqual(['start', 'abort']);
  expect(dictation.store.get().voice).toEqual({ kind: 'idle', notice: null });
});
