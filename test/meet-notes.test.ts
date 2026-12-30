import { describe, it } from 'vitest';
import { asksToLeave, forChat, MeetingNotes, questionFor, spokenQuestions } from '../src/meet/notes.js';
import { Cast } from './cast.js';

const notes = () => new MeetingNotes({ redact: (text) => text });
const caption = (id: number, text: string) => ({ id, speaker: 'Jo', text });

describe('local Google Meet notes', () => {
  it('keeps a reusable transcript when excerpts would save fewer than 2,000 tokens', async ({ expect }) => {
    const meeting = notes();
    meeting.add(Array.from({ length: 76 }, (_, i) => caption(i, 'The team discussed the schedule for each participant and confirmed the room was large enough for everyone.')));
    meeting.add([caption(12, 'Alder starts on March 14.')]);
    const provider = new Cast(() => 'March 14.');
    for (const q of ['When does Alder start?', 'Who owns Alder?']) {
      await meeting.ask(provider, { name: 'Sam', question: q }, new AbortController().signal);
      expect(JSON.parse(provider.scenes.at(-1)!.heard).captions).toBe(meeting.transcript());
    }
  });
  it('focuses specific questions while retaining distant corrections and full recaps', async ({ expect }) => {
    const meeting = notes();
    const lines = Array.from({ length: 210 }, (_, i) => caption(i, 'For site ' + i + ', the planning team checked the updated seating chart and confirmed that the room has enough space.'));
    lines[42] = caption(42, 'The proposed date for the Alder launch is March 14.');
    lines[83] = caption(83, 'Vera is taking over from Jo as owner effective immediately.');
    lines[112] = caption(112, 'The briefing will be in Cedar Hall.');
    lines[175] = caption(175, 'Actually, make that March 19 instead.');
    lines[203] = caption(203, 'Friday works better for us.');
    meeting.add(lines);
    const provider = new Cast(() => 'March 19.');
    const ask = async (question: string | null) => {
      await meeting.ask(provider, { name: 'Sam', question }, new AbortController().signal);
      return provider.scenes.at(-1)!.heard;
    };
    const focused = await ask('What date did we agree on for Alder?');
    for (const part of ['March 14', 'March 19', 'site 41', 'site 176', 'Friday works better', '…']) expect(focused).toContain(part);
    expect(focused).not.toContain('site 100');
    expect(focused.length).toBeLessThan(2000);
    expect(await ask('Who owns the Alder launch now?')).toContain('Vera is taking over');
    expect(await ask('Where is the Alder briefing now?')).toContain('Cedar Hall');
    for (const question of [null, 'recap', 'When did we decide?', 'Who is working on Maple?', 'When did we discuss Alder and Maple?']) {
      expect(await ask(question)).toContain('site 100');
    }
    expect(meeting.transcript()).toContain('site 100');
  });
  it('accepts a direct mention or a bare name for a recap, including multiword Bot names', ({ expect }) => {
    expect(questionFor('Alpha Beta', ' @ALPHA  Beta: What did I miss?  ')).toBe('What did I miss?');
    expect(questionFor('Jo', '@Jo')).toBe('recap');
    for (const message of ['Jo recap', '@John recap', 'Ask @Jo later', '@Jo.test recap']) {
      expect(questionFor('Jo', message)).toBeNull();
    }
    expect(forChat(' @Jo, try https://example.com/abc and\nwww.example.com ')).toBe('＠Jo, try [link] and [link]');
    expect(forChat('ab'.repeat(300))).toHaveLength(450);
  });

  it('hears a question for the Bot, but not talk about it', ({ expect }) => {
    const asked = (text: string) => spokenQuestions('Chief of Staff', text);
    expect(asked('Chief of Staff, what did we decide?')).toEqual(['what did we decide?']);
    expect(asked('We agree to release. Um. Friday. Hey, chief of staff. What did we decide?')).toEqual(['What did we decide?']);
    expect(asked('Okay chief-of-staff can you give a recap')).toEqual(['can you give a recap']);
    expect(asked('Chief of Staff, who is here? Chief of Staff, any tasks?')).toEqual(['who is here?', 'any tasks?']);
    for (const text of [
      'Chief of Staff', 'The chief of staff will send it.', 'Chief of staff will send it.', 'I asked the chief of staff, and it knew.',
      'Chief of Staffing, what now?', 'Thanks, Chief of Staff.', '',
    ]) expect(asked(text), text).toEqual([]);
    expect(spokenQuestions('C++ (x)', 'C++ (x), hello')).toEqual(['hello']);
  });

  it('takes only a plain request as one to leave', ({ expect }) => {
    for (const text of ['leave', 'Leave the call.', 'please leave the meeting now', 'can you leave this call, please?', 'stop taking notes']) expect(asksToLeave(text), text).toBe(true);
    for (const text of ['who has to leave the meeting early?', 'leave the budget as it is', 'when did Jo leave the call?', 'recap']) expect(asksToLeave(text), text).toBe(false);
    expect(spokenQuestions('Sam', 'Sam leave the call.')).toEqual(['leave the call.']);
  });

  it('replaces a corrected caption, finds a specific answer, and declines questions without evidence', ({ expect }) => {
    const meeting = notes();
    expect(meeting.answer('recap')).toContain('haven’t received any captions');
    meeting.add([
      caption(1, 'We agreed to send the prototype on Sunday.'),
      caption(1, 'We agreed to send the prototype on Tuesday.'),
      caption(2, 'Sam will bring lunch.'),
      caption(3, 'Can we check the budget?'),
      caption(4, 'It was nice to see everyone.'),
    ]);
    expect(meeting.count).toBe(4);
    expect(meeting.excerpts()).not.toContain('Sunday');
    expect(meeting.excerpts()).toContain('Questions\n• Jo: Can we check the budget?');
    expect(meeting.answer('What did we decide?')).toBe('Jo: We agreed to send the prototype on Tuesday.');
    expect(meeting.answer('Any action items?')).toBe('Jo: Sam will bring lunch.');
    expect(meeting.answer('How about lunch?')).toBe('Jo: Sam will bring lunch.');
    expect(meeting.answer('What was the room number?')).toContain('couldn’t find');
    expect(meeting.recent()).toHaveLength(3);
  });

  it('separates an open question from a commitment in the model input only', async ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'I will send it by noon. Can Sam review it?')]);
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    expect(JSON.parse(provider.scenes[0]!.heard).captions).toBe('Jo: I will send it by noon.\nJo: Can Sam review it?');
    expect(meeting.transcript()).toBe('Jo: I will send it by noon. Can Sam review it?');
  });

  it('keeps decisions in the middle of a long call and bounds the model request', async ({ expect }) => {
    const meeting = notes();
    const lines = Array.from({ length: 200 }, (_, i) => caption(i, 'We decided on option ' + i + '. ' + 'more detail '.repeat(20)));
    meeting.add(lines);
    expect(meeting.excerpts()).toContain('option 98.');
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions } = JSON.parse(provider.scenes[0]!.heard);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    expect(captions).toContain('option 0.');
    expect(captions).toContain('option 199.');
  });

  it('separates tasks, decisions and questions even in one long caption, keeping the actual words for review', ({ expect }) => {
    const meeting = notes();
    const turn = 'progress on the prototype '.repeat(400) + 'we decided on Friday. I will book the room. Who will bring lunch?';
    meeting.add([caption(1, turn)]);
    expect(meeting.count).toBe(1);
    expect(meeting.transcript()).toBe('Jo: ' + turn);
    expect(meeting.recent()[0]?.length).toBeLessThan(520);
    expect(meeting.excerpts()).toContain('we decided on Friday.');
    expect(meeting.excerpts()).toContain('Follow-up\n• Jo: I will book the room.');
    expect(meeting.excerpts()).toContain('Questions\n• Jo: Who will bring lunch?');
    expect(meeting.answer('Action items?')).toBe('Jo: I will book the room.');
    expect(meeting.answer('What did we decide?')).toContain('we decided on Friday.');
    expect(meeting.answer('What about Friday?')).toContain('Friday.');
  });

  it('keeps the latest update when only one quote fits in chat', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'We agreed on Tuesday ' + 'etc '.repeat(90)), caption(2, 'We agreed on Thursday ' + 'detail '.repeat(80))]);
    const response = meeting.answer('What did we decide?');
    expect(response.length).toBeLessThanOrEqual(450);
    expect(response).toContain('Thursday');
    expect(response).not.toContain('Tuesday');
  });

  it('applies its limit to the latest words, counting revisions only once', ({ expect }) => {
    const meeting = notes();
    const long = 'a'.repeat(7_000);
    meeting.add(Array.from({ length: 100 }, () => caption(1, long)));
    expect(meeting.full).toBe(false);
    expect(meeting.count).toBe(1);
    meeting.add(Array.from({ length: 100 }, (_, i) => caption(i + 2, long)));
    expect(meeting.full).toBe(true);
    expect(meeting.count).toBeLessThan(100);
  });
});
