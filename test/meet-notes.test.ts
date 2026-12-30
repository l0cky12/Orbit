import { describe, it } from 'vitest';
import { asksForAction, asksToLeave, forChat, MeetingNotes, promisesAction, questionFor, spokenQuestions } from '../src/meet/notes.js';
import { Cast } from './cast.js';

const notes = () => new MeetingNotes({ redact: (text) => text });
const caption = (id: number, text: string) => ({ id, speaker: 'Jo', text });

describe('local Google Meet notes', () => {
  it('flags direct action requests and promises without suppressing discussion of tasks', ({ expect }) => {
    for (const request of ['Can you add this to my calendar?', 'Block an hour on my calendar', 'Push the standup to Friday', 'Please send the deck']) {
      expect(asksForAction(request), request).toBe(true);
    }
    for (const question of ['Can you share what was decided?', 'Give us an update on the launch date', 'Recap the move to Friday', 'Can you tell me who will send the deck?']) {
      expect(asksForAction(question), question).toBe(false);
    }
    for (const answer of ['Done.', 'Sure, done. Anything else?', 'I’ll invite her.', 'I have scheduled it.']) expect(promisesAction(answer), answer).toBe(true);
    for (const answer of ['I can’t find that in the captions.', 'Ana said "I’ll send the deck by Friday."', 'I can answer questions about this call.']) {
      expect(promisesAction(answer), answer).toBe(false);
    }
  });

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

  it('keeps explicit negations out of decisions and tasks without erasing the original words', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'We haven’t decided on Monday. We never agreed to that. I will not book the room.'),
      caption(2, 'Nobody agreed to launch. I’m not going to send the agenda by Monday. I will not book it by Friday.')]);
    expect(meeting.excerpts()).not.toMatch(/Decisions|Follow-up/);
    expect(meeting.excerpts()).toContain('I will not book the room.');
    expect(meeting.answer('What did we decide?')).toContain('couldn’t find');
    expect(meeting.answer('Any action items?')).toContain('couldn’t find');
    meeting.add([caption(3, 'We decided not to ship yet. I will update the team.')]);
    expect(meeting.answer('What did we decide?')).toBe('Jo: We decided not to ship yet.');
    expect(meeting.answer('Any action items?')).toBe('Jo: I will update the team.');
  });

  it('quotes an immediate correction along with a local answer but never connects unrelated discussion', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'We agreed to release on Monday. Actually, make that Tuesday instead.'),
      caption(2, 'My flight is Wednesday. Correction, Thursday.')]);
    expect(meeting.answer('What did we decide?')).toBe('Jo: We agreed to release on Monday. · Jo: Actually, make that Tuesday instead.');
  });

  it('keeps a chain of explicit corrections with the local decision it revises', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'We agreed on Monday. Actually, Tuesday instead. Correction, Friday.'),
      caption(2, 'I travel next week. Actually, Wednesday instead.')]);
    expect(meeting.answer('What did we decide?')).toBe('Jo: We agreed on Monday. · Jo: Actually, Tuesday instead. · Jo: Correction, Friday.');
  });

  it('includes the immediate correction when a question names only the topic', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'We agreed to release on Thursday.'), caption(2, 'Correction, make that Friday at noon.'),
      caption(3, 'My flight is Wednesday. Correction, Thursday.')]);
    expect(meeting.answer('When is the release?')).toBe('Jo: We agreed to release on Thursday. · Jo: Correction, make that Friday at noon.');
    expect(meeting.answer('When is the birthday?')).toContain('couldn’t find');
  });

  it('does not quote the spoken question as its own answer, even without punctuation', ({ expect }) => {
    const meeting = notes();
    meeting.add([caption(1, 'Sam, when is the release?')]);
    expect(meeting.answer('when is the release?', 'Sam')).toContain('couldn’t find');
    meeting.add([caption(2, 'The release is Thursday. Correction, Friday.'),
      caption(3, 'Sam when is the release')]);
    expect(meeting.answer('when is the release', 'Sam')).toBe('Jo: The release is Thursday. · Jo: Correction, Friday.');
    expect(meeting.transcript()).toContain('Sam when is the release');
    expect(meeting.excerpts()).toContain('Sam, when is the release?');
  });

  it('retains the last words of a long unpunctuated call even without a keyword', async ({ expect }) => {
    const meeting = notes();
    const text = 'Alder overview ' + 'background '.repeat(3200) + 'the final release date is March 19';
    meeting.add([caption(1, text)]);
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions, excerpts } = JSON.parse(provider.scenes[0]!.heard);
    expect(excerpts).toBe(true);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    expect(captions).toMatch(/Alder overview.*….*final release date is March 19/s);
    expect(meeting.transcript()).toBe('Jo: ' + text);
  });

  it('retains separate commitments and corrections inside a long uninterrupted presentation', async ({ expect }) => {
    const meeting = notes();
    const text = 'We agreed to launch in May ' + 'background '.repeat(2500) +
      'I will email the project plan ' + 'discussion '.repeat(1700) + 'actually make that June instead';
    meeting.add([caption(1, text)]);
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions, excerpts } = JSON.parse(provider.scenes[0]!.heard);
    expect(excerpts).toBe(true);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    for (const part of ['agreed to launch in May', 'will email the project plan', 'make that June instead']) {
      expect(captions).toContain(part);
      expect(meeting.excerpts()).toContain(part);
    }
    expect(meeting.transcript()).toBe('Jo: ' + text);
  });

  it('keeps a later decision in the same unpunctuated row, even after a negated cue', async ({ expect }) => {
    const meeting = notes();
    const text = 'We never agreed on green but we decided to use blue ' + 'additional context '.repeat(1800) +
      'we also agreed to hold the training on Tuesday';
    meeting.add([caption(1, text)]);
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions } = JSON.parse(provider.scenes[0]!.heard);
    const excerpts = meeting.excerpts();
    expect(excerpts).toContain('Decisions');
    for (const words of ['we decided to use blue', 'agreed to hold the training on Tuesday']) {
      expect(excerpts).toContain(words);
      expect(captions).toContain(words);
    }
    expect(meeting.answer('What did we decide?')).toContain('agreed to hold the training on Tuesday');
  });

  it('keeps decisions in the middle of a long call and bounds the model request', async ({ expect }) => {
    const meeting = notes();
    const lines = Array.from({ length: 200 }, (_, i) => caption(i, 'We decided on option ' + i + '. ' + 'more detail '.repeat(20)));
    meeting.add(lines);
    expect(meeting.excerpts()).toContain('option 98.');
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions, excerpts } = JSON.parse(provider.scenes[0]!.heard);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    expect(captions).toContain('option 0.');
    expect(captions).toContain('option 98.');
    expect(captions).toContain('option 199.');
    expect(excerpts).toBe(true);
  });

  it('preserves later corrections in chronological order in a partial recap', async ({ expect }) => {
    const meeting = notes();
    const lines = Array.from({ length: 500 }, (_, i) => caption(i, 'Routine discussion of the slides, the team and the prototype. '.repeat(2)));
    lines[72] = caption(72, 'We agreed to release on Monday.');
    lines[275] = caption(275, 'Actually, make that Tuesday instead.');
    lines[301] = caption(301, 'I will update the release calendar.');
    meeting.add(lines);
    expect(meeting.excerpts()).toContain('Jo: Actually, make that Tuesday instead.');
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions, excerpts } = JSON.parse(provider.scenes[0]!.heard);
    expect(excerpts).toBe(true);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    expect(captions).toMatch(/Jo: We agreed.*Jo: Actually, make that Tuesday instead\..*Jo: I will update/s);
    expect(meeting.transcript()).toContain('Jo: Actually, make that Tuesday instead.');
  });

  it('limits a dense recap even when each speaker supplies many separate decisions and questions', async ({ expect }) => {
    const meeting = notes();
    meeting.add(Array.from({ length: 500 }, (_, i) =>
      caption(i, 'We agreed on item ' + i + ' ' + 'after discussion '.repeat(14) + '. ' +
        'I will follow up ' + 'with the team '.repeat(16) + '. Can we review ' + 'a different approach '.repeat(12) + '?')));
    const provider = new Cast(() => 'Summary');
    await meeting.ask(provider, { name: 'Sam', question: null }, new AbortController().signal);
    const { captions, excerpts } = JSON.parse(provider.scenes[0]!.heard);
    expect(captions.length).toBeLessThanOrEqual(32_000);
    expect(excerpts).toBe(true);
    expect(captions).toContain('We agreed on item 0 ');
    expect(captions).toContain('We agreed on item 499 ');
    expect(captions).toContain('I will follow up');
    expect(captions).toContain('Can we review');
    expect(captions).toContain('…');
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
