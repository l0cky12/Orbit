import { describe, it, vi } from 'vitest';
import { readConfigFile } from '../src/config.js';
import { LocalSpeech, transcribeLocal } from '../src/meet/local-speech.js';
import { MeetingNotes } from '../src/meet/notes.js';
import { gate } from './cast.js';
import { makeHome } from './helpers.js';

const live = {
  state: 'live' as const, enabled: false, chat: false, messages: [], people: 2, shortcut: false,
  captions: [], overflow: false, listening: true,
};
const leave = { clicked: true, captions: [], overflow: false, listening: true };
const logger = () => ({ info: vi.fn(), error: vi.fn() });

describe('local speech in the automatic private tab', () => {
  it('requires explicitly configured local paths and the private browser', ({ expect }) => {
    const base = { meetGuestWindow: '/chrome', meetGuestElectron: '/electron' };
    const meetGuestSpeech = { program: '/whisper-cli', model: '/model' };
    for (const browser of [
      { meetGuestSpeech },
      { ...base, meetGuestSpeech: { ...meetGuestSpeech, model: 'model' } },
      { ...base, meetGuestSpeech: { ...meetGuestSpeech, program: 'whisper-cli' } },
    ]) expect(() => readConfigFile(makeHome({ browser }).path)).toThrow('meetGuestSpeech');
    const browser = { ...base, meetGuestSpeech };
    expect(readConfigFile(makeHome({ browser }).path).browser).toMatchObject(browser);
  });

  it('accepts no audio before admission, without consent, or while captions work', ({ expect }) => {
    const recognize = vi.fn(async () => 'Unexpected');
    const speech = new LocalSpeech(recognize, logger());
    for (const view of [
      { state: 'opening' as const }, { state: 'waiting' as const },
      { ...live, listening: false }, { ...live, enabled: true },
    ]) {
      const result = speech.read({ ...view, pcm: 'private' });
      expect(result).not.toHaveProperty('pcm');
      expect(result).not.toHaveProperty('localSpeech');
    }
    expect(recognize).not.toHaveBeenCalled();
  });

  it('flushes final words in order and keeps them distinct from a Meet row', async ({ expect }) => {
    const speech = new LocalSpeech(async pcm => pcm, logger());
    expect(speech.read({ ...live, pcm: 'We agreed on Friday.' })).toMatchObject({ enabled: true, localSpeech: 'active' });
    const result = await speech.finish({ ...leave, pcm: 'Joe will send the checklist.' });
    expect(result.captions.map(line => line.id)).toEqual([-1, -2]);
    expect(result).not.toHaveProperty('pcm');
    const notes = new MeetingNotes({ redact: text => text });
    notes.add([{ id: 1, speaker: 'Jo', text: 'Ready.' }, ...result.captions]);
    expect(notes.transcript()).toBe('Jo: Ready.\nWe agreed on Friday.\nJoe will send the checklist.');
  });

  it('discards late answers on hold, revocation, resumed captions and lost controls', async ({ expect }) => {
    for (const next of [{ state: 'waiting' as const }, { state: 'gone' as const }, { ...live, listening: false }, { ...live, enabled: true }]) {
      const pending = gate();
      const recognize = vi.fn<(pcm: string, signal: AbortSignal) => Promise<string>>(async () => {
        await pending.opened;
        return 'Old words';
      });
      const speech = new LocalSpeech(recognize, logger());
      speech.read({ ...live, pcm: 'private' });
      await Promise.resolve();
      speech.read(next);
      expect(recognize.mock.calls[0]?.[1].aborted).toBe(true);
      pending.open();
      expect((await speech.finish(leave)).captions).toEqual([]);
    }
  });

  it('bounds the queue and reports errors without audio or recognizer output', async ({ expect }) => {
    const log = logger();
    const speech = new LocalSpeech(async () => { throw new Error('private'); }, log);
    for (let i = 0; i < 3; i++) speech.read({ ...live, pcm: 'private' });
    expect(speech.read(live)).toMatchObject({ enabled: false, localSpeech: 'failed' });
    expect((await speech.finish(leave)).captions).toEqual([]);
    expect(log.error).toHaveBeenCalled();
    expect(JSON.stringify(log.error.mock.calls)).not.toContain('private');
  });

  it('rejects malformed and oversized chunks before launching any process', async ({ expect }) => {
    const run = (pcm: string) => transcribeLocal({ program: '/missing', model: '/missing' }, '/tmp', pcm, new AbortController().signal);
    await expect(run('YQ==')).rejects.toThrow('Invalid speech segment');
    await expect(run('A'.repeat(400001))).rejects.toThrow('Oversized speech segment');
  });
});
