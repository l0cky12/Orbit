import { it } from 'vitest';
import { invitation, rundown } from '../src/meet/invitation.js';

const url = 'https://meet.google.com/abc-defg-hij';
const second = 'https://meet.google.com/xyz-abcd-efg';

it('recognizes a Meet link pasted directly after a join request without splitting other URLs', ({ expect }) => {
  for (const prefix of ['join this metting', 'Join this meeting', 'please join', 'join the call']) {
    expect(invitation(prefix + url), prefix).toEqual(['abc-defg-hij']);
  }
  for (const text of [
    'Do not join this meeting' + url, 'join this meeting' + url + ' tomorrow', '> join this metting' + url,
    'join https://example.org/meeting' + url, 'join https://example.org/?next=join' + url,
    'join this metting' + url + '/other', 'join this meeting' + url.replace('.com/', '.com.example/'),
  ]) expect(invitation(text), text).toEqual([]);
});

it('offers only distinct valid calls in immediate owner invitations', ({ expect }) => {
  for (const text of [
    url, 'join thtis metting ' + url, 'jion ' + url + '.', url + '?authuser=2#extra',
    'Team sync\nGoogle Meet joining info\nVideo call link: ' + url + '\nOr dial: +1 555 0100',
    'Please join ' + url + ' or ' + url + '/', '> ' + second + '\n\n' + url,
  ]) expect(invitation(text), text).toEqual(['abc-defg-hij']);
  expect(invitation(url + '\n' + second)).toEqual(['abc-defg-hij', 'xyz-abcd-efg']);
  for (const text of [
    'Do not join ' + url, 'don’t join ' + url, 'join tomorrow ' + url, 'join at 3pm ' + url, 'Join later ' + url,
    '> join ' + url + '\n\nhello', '“join ' + url + '”', 'What is this link? ' + url,
    'Join ' + url + ' when it starts', 'remind me to join ' + url, 'Join at noon ' + url,
    'You shouldn’t join ' + url, 'Join in half an hour ' + url, 'How to join ' + url,
    'Please summarize this invite:\nMeeting link: ' + url, 'I will join ' + url,
    'join https://example.org/' + url, 'join ' + url + '/other', 'join https://meet.google.com.evil.example/abc-defg-hij',
  ]) expect(invitation(text), text).toEqual([]);
});

it('only leaves on an explicit finish clause and a request for this call’s notes', ({ expect }) => {
  for (const text of [
    'Don’t leave, give me a recap', 'Done with the report, give me a summary', 'Are we done? give me a recap',
    'I finished the slides, what did I miss?', 'What have we done? Give me a recap', 'Catch me up on my emails', 'Write a summary',
  ]) expect(rundown(text), text).toBeUndefined();
  expect(rundown('What have I missed so far?')).toBe('peek');
  expect(rundown('Leave and give me a rundown')).toBe('finish');
  expect(rundown('done give me rundown of the metting')).toBe('finish');
});
