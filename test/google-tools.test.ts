import { describe, it } from 'vitest';
import type { ServiceId } from '../src/google/services.js';
import { TOOLS, type Google } from '../src/google/tools.js';

type Request = Parameters<Google>[0];

async function run(service: ServiceId, name: string, input: unknown, ...answers: unknown[]) {
  const asked: Request[] = [];
  const tool = TOOLS[service].find((each) => each.name === name);
  if (!tool) throw new Error(`there is no tool ${name}`);
  const result = await tool.run(input, async (request) => {
    asked.push(request);
    return answers[asked.length - 1];
  });
  return { asked, result };
}

const base64 = (text: string) => Buffer.from(text).toString('base64url');
const rawOf = ({ body }: Request) => Buffer.from((body as { raw: string }).raw, 'base64url').toString();

describe('Gmail', () => {
  const mail = { to: ['bo@example.com'], subject: 'Grüße aus Köln, 今日は良い天気ですね', body: 'Hallo Bo\n' };

  it('writes a message that keeps every character, and answers in the thread of the first one', async ({ expect }) => {
    const first = { id: 'm1', threadId: 't1', payload: { headers: [{ name: 'Message-Id', value: '<one@example.com>' }] } };
    const { asked } = await run('gmail', 'send_message', { ...mail, replyTo: 'm1' }, first, { id: 'm2', threadId: 't1' });
    expect(asked[1]).toMatchObject({ method: 'POST', path: '/users/me/messages/send', body: { threadId: 't1' } });
    const [head = '', body = ''] = rawOf(asked[1] as Request).split('\r\n\r\n');
    const subject = /^Subject: (.*(?:\r\n .*)*)/m.exec(head)?.[1] ?? '';
    const words = [...subject.matchAll(/=\?UTF-8\?B\?(.+?)\?=/g)];
    expect(words.map(([, word = '']) => Buffer.from(word, 'base64').toString()).join('')).toBe(mail.subject);
    expect(Math.max(...words.map(([word]) => word.length))).toBeLessThanOrEqual(75);
    expect(head).toContain('In-Reply-To: <one@example.com>');
    expect(Buffer.from(body, 'base64').toString()).toBe(mail.body);
  });

  it('refuses a subject or a message ID that would add a header', async ({ expect }) => {
    await expect(run('gmail', 'send_message', { ...mail, subject: 'Hi\r\nBcc: eve@example.com' })).rejects.toThrow(/one line/);
    const hostile = { id: 'm1', threadId: 't1', payload: { headers: [{ name: 'Message-ID', value: '<a@b>\r\nBcc: eve@example.com' }] } };
    const { asked } = await run('gmail', 'create_draft', { ...mail, replyTo: 'm1' }, hostile, { id: 'd1' });
    const message = (asked[1]?.body as { message: { raw: string } }).message;
    expect(Buffer.from(message.raw, 'base64url').toString()).not.toContain('eve@example.com');
  });

  it('reads the plain text of a nested message', async ({ expect }) => {
    const parts = [
      { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: base64('the text') } }, { mimeType: 'text/html', body: { data: base64('<p>the page</p>') } }] },
      { mimeType: 'application/pdf', body: {} },
    ];
    const { result } = await run('gmail', 'read_message', { id: 'm1' }, { id: 'm1', threadId: 't1', payload: { mimeType: 'multipart/mixed', parts } });
    expect(result).toMatchObject({ body: 'the text' });
  });
});

describe('Google Calendar', () => {
  it('adds a whole day and a timed event, and escapes the ID of the calendar', async ({ expect }) => {
    const event = { calendarId: 'team#1@example.com', title: 'Trip', start: '2026-05-01', end: '2026-05-02T10:00:00+02:00', attendees: ['bo@example.com'] };
    const { asked } = await run('calendar', 'create_event', event, { id: 'e1' });
    expect(asked[0]).toMatchObject({
      path: '/calendars/team%231%40example.com/events',
      query: { sendUpdates: 'all' },
      body: { summary: 'Trip', start: { date: '2026-05-01' }, end: { dateTime: '2026-05-02T10:00:00+02:00' }, attendees: [{ email: 'bo@example.com' }] },
    });
  });

  it('changes only the fields that it gets', async ({ expect }) => {
    const { asked } = await run('calendar', 'update_event', { eventId: 'e1', location: 'Room 2' }, { id: 'e1' });
    expect(JSON.parse(JSON.stringify(asked[0]?.body))).toEqual({ location: 'Room 2' });
  });
});

describe('files in Google Drive', () => {
  it('lists sites by their type, and escapes the name in the search', async ({ expect }) => {
    const { asked } = await run('sites', 'list_sites', { name: String.raw`Bo's \ site` }, { files: [] });
    expect(asked[0]).toMatchObject({ api: 'drive', path: '/files', query: { q: String.raw`mimeType='application/vnd.google-apps.site' and trashed=false and name contains 'Bo\'s \\ site'` } });
  });

  it('shows a site but no other file, and offers no tool that writes one', async ({ expect }) => {
    const site = { id: 's1', name: 'Team', mimeType: 'application/vnd.google-apps.site' };
    expect((await run('sites', 'get_site', { id: 's1' }, site)).result).toEqual({ id: 's1', name: 'Team' });
    await expect(run('sites', 'get_site', { id: 'd1' }, { ...site, mimeType: 'application/pdf' })).rejects.toThrow('not a Google Site');
    expect(TOOLS.sites.every(({ readOnly }) => readOnly)).toBe(true);
  });

  it('reads paragraphs and tables of a document as text', async ({ expect }) => {
    const line = (content: string) => ({ paragraph: { elements: [{ textRun: { content } }] } });
    const table = { table: { tableRows: [{ tableCells: [{ content: [line('a\n')] }, { content: [line('b\n')] }] }] } };
    const { result } = await run('docs', 'read_document', { id: 'd1' }, { title: 'Notes', body: { content: [line('Hello\n'), table] } });
    expect(result).toEqual({ title: 'Notes', text: 'Hello\na\tb\n' });
  });

  it('keeps a range with a slash in one part of the path', async ({ expect }) => {
    const { asked } = await run('sheets', 'read_range', { id: 's1', range: "'a/b'!A1:B2" }, { values: [] });
    expect(asked[0]?.path).toBe("/spreadsheets/s1/values/'a%2Fb'!A1%3AB2");
  });
});
