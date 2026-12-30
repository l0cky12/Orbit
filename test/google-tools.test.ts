import { describe, it } from 'vitest';
import { scopesOf, ServiceId } from '../src/google/services.js';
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
  it.for([
    ['date', '2026-05-01', '2026-05-02'],
    ['dateTime', '2026-05-01T10:00:00+02:00', '2026-05-02T10:00:00+02:00'],
  ] as const)('adds an event with two %s endpoints and escapes the calendar ID', async ([kind, start, end], { expect }) => {
    const event = { calendarId: 'team#1@example.com', title: 'Trip', start, end, attendees: ['bo@example.com'] };
    const { asked } = await run('calendar', 'create_event', event, { id: 'e1' });
    const other = kind === 'date' ? 'dateTime' : 'date';
    expect(asked).toMatchObject([{
      method: 'POST',
      path: '/calendars/team%231%40example.com/events',
      query: { sendUpdates: 'all' },
      body: { summary: 'Trip', start: { [kind]: start, [other]: null }, end: { [kind]: end, [other]: null }, attendees: [{ email: 'bo@example.com' }] },
    }]);
  });

  it.for([
    ['create_event', { title: 'Trip', start: '2026-05-01', end: '2026-05-02T10:00:00+02:00' }],
    ['update_event', { eventId: 'e1', start: '2026-05-01T10:00:00+02:00', end: '2026-05-02' }],
  ] as const)('rejects mixed date and timestamp endpoints before dispatch of %s', async ([operation, event], { expect }) => {
    const tool = TOOLS.calendar.find(({ name }) => name === operation)!;
    const asked: Request[] = [];
    const submit = async () => tool.run(event, async (request) => {
      asked.push(request);
      return { id: 'e1' };
    });
    await expect(submit()).rejects.toThrow(/start and end must both be dates or both be timestamps/i);
    expect(asked).toEqual([]);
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

  it('sums only complete numeric columns without sending the cells back', async ({ expect }) => {
    const input = { id: 's1', range: 'Orders!B2:B1001', aggregate: 'sum' };
    const values = Array.from({ length: 1000 }, (_, i) => [1000 + i]);
    const { asked, result } = await run('sheets', 'read_range', input, { values });
    expect(asked[0]?.query).toEqual({ valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' });
    expect(result).toEqual({ range: input.range, rows: 1000, sum: 1499500 });
    for (const bad of [[[1]], [[1], []], [[1, 2], [3]], [['1,200'], [3]], [[1], [0.5]], [[1], [Number.MAX_SAFE_INTEGER]]]) {
      await expect(run('sheets', 'read_range', { ...input, range: 'B1:B2' }, { values: bad })).rejects.toThrow(/without aggregate/);
    }
    await expect(run('sheets', 'read_range', { ...input, range: 'B1:C2' }, { values: [[1], [2]] })).rejects.toThrow(/single column/);
  });
});

describe('Google service access', () => {
  it('registers each service with its own scopes and requests the shared Drive scope once', ({ expect }) => {
    const auth = 'https://www.googleapis.com/auth/';
    const metadata = `${auth}drive.metadata.readonly`;
    expect(ServiceId.options.slice(-5)).toEqual(['sites', 'drive', 'tasks', 'slides', 'contacts']);
    expect(scopesOf(['drive'])).toEqual([metadata]);
    expect(scopesOf(['tasks'])).toEqual([`${auth}tasks`]);
    expect(scopesOf(['slides'])).toEqual([`${auth}presentations`, metadata]);
    expect(scopesOf(['contacts'])).toEqual([`${auth}contacts.readonly`]);
    expect(scopesOf(['drive', 'sites', 'slides'])).toEqual([metadata, `${auth}presentations`]);
  });

  it('flags every task and presentation change as a write', ({ expect }) => {
    const tools = [...TOOLS.drive, ...TOOLS.tasks, ...TOOLS.slides, ...TOOLS.contacts];
    expect(tools.filter(({ readOnly }) => !readOnly).map(({ name }) => name).sort()).toEqual(['add_text_slide', 'complete_task', 'create_presentation', 'create_task']);
  });

  it('rejects unsafe file, presentation, list and task IDs', async ({ expect }) => {
    await expect(run('drive', 'get_file_metadata', { id: '..' })).rejects.toThrow('must be an ID');
    await expect(run('slides', 'add_text_slide', { id: 'p1:batchUpdate', text: 'Hi' })).rejects.toThrow('must be an ID');
    await expect(run('tasks', 'list_tasks', { listId: '../lists' }, {})).rejects.toThrow();
    await expect(run('tasks', 'complete_task', { taskId: 't1?fields=*' })).rejects.toThrow('must be an ID');
  });
});

describe('Google Drive metadata', () => {
  const file = { id: 'a_1', name: "Bo's notes", mimeType: 'application/pdf', webViewLink: 'https://example.com/notes' };

  it('lists files of any type and escapes a name search', async ({ expect }) => {
    const listed = await run('drive', 'find_files', {}, {});
    expect(listed.asked[0]).toMatchObject({ api: 'drive', path: '/files', query: { q: 'trashed=false', pageSize: 10, includeItemsFromAllDrives: true } });
    expect(listed.result).toEqual({ files: [] });
    const { asked, result } = await run('drive', 'find_files', { name: "Bo's", limit: 4 }, { files: [{ ...file, permissions: [] }] });
    expect(asked[0]?.query).toMatchObject({ q: String.raw`trashed=false and name contains 'Bo\'s'`, pageSize: 4, fields: expect.stringContaining('mimeType') });
    expect(result).toEqual({ files: [file] });
  });

  it('fetches metadata without downloading the file or exposing extra fields', async ({ expect }) => {
    const { asked, result } = await run('drive', 'get_file_metadata', { id: file.id, alt: 'media' }, { ...file, contentHints: { thumbnail: {} } });
    expect(asked).toEqual([{ api: 'drive', path: '/files/a_1', query: { supportsAllDrives: true, fields: expect.stringContaining('mimeType,id,name') } }]);
    expect(result).toEqual(file);
  });
});

describe('Google Tasks', () => {
  const list = { id: 'work=', title: 'Work' };
  const task = { id: 't-1', title: 'Call Bo', notes: 'After lunch', due: '2026-05-01T00:00:00Z', status: 'needsAction' };

  it('lists task lists and uses their IDs to list tasks, including completed tasks on request', async ({ expect }) => {
    const lists = await run('tasks', 'list_task_lists', { limit: 2 }, { items: [{ ...list, etag: 'x' }] });
    expect(lists.asked[0]).toEqual({ api: 'tasks', path: '/users/@me/lists', query: { maxResults: 2, fields: 'items(id,title)' } });
    expect(lists.result).toEqual({ items: [list] });
    const { asked, result } = await run('tasks', 'list_tasks', { listId: list.id, limit: 3, includeCompleted: true }, { items: [{ ...task, etag: 'y' }] });
    expect(asked[0]).toMatchObject({ api: 'tasks', path: '/lists/work%3D/tasks', query: { showCompleted: true, showHidden: true, maxResults: 3 } });
    expect(result).toEqual({ items: [task] });
  });

  it('defaults to open tasks in the main list and accepts an empty list', async ({ expect }) => {
    const { asked, result } = await run('tasks', 'list_tasks', {}, {});
    expect(asked[0]).toMatchObject({ path: '/lists/%40default/tasks', query: { showCompleted: false, showHidden: false } });
    expect(result).toEqual({ items: [] });
  });

  it('creates a task with its scheduled date in UTC', async ({ expect }) => {
    const { asked, result } = await run('tasks', 'create_task', { listId: 'work', title: task.title, notes: task.notes, due: '2026-05-01' }, task);
    expect(asked[0]).toMatchObject({ api: 'tasks', method: 'POST', path: '/lists/work/tasks' });
    expect(asked[0]?.body).toEqual({ title: task.title, notes: task.notes, due: task.due });
    expect(result).toEqual(task);
    await expect(run('tasks', 'create_task', { title: task.title, due: '2026-02-30' }, task)).rejects.toThrow();
  });

  it('changes only the task status when completing it', async ({ expect }) => {
    const completed = { ...task, status: 'completed', completed: '2026-05-01T11:30:00Z' };
    const { asked, result } = await run('tasks', 'complete_task', { listId: 'work', taskId: task.id, title: 'Ignore' }, completed);
    expect(asked[0]).toMatchObject({ api: 'tasks', method: 'PATCH', path: '/lists/work/tasks/t-1' });
    expect(asked[0]?.body).toEqual({ status: 'completed' });
    expect(result).toEqual(completed);
  });
});

describe('Google Slides', () => {
  const presentation = { presentationId: 'p1', title: 'Plan' };

  it('finds presentations by name in Drive', async ({ expect }) => {
    const { asked, result } = await run('slides', 'find_presentations', { name: 'Plan' }, { files: [{ id: 'p1', name: 'Plan' }] });
    expect(asked[0]).toMatchObject({ api: 'drive', path: '/files', query: { q: "mimeType='application/vnd.google-apps.presentation' and trashed=false and name contains 'Plan'" } });
    expect(result).toEqual({ files: [{ id: 'p1', name: 'Plan' }] });
  });

  it('preserves empty slides and combines styled runs without exposing notes', async ({ expect }) => {
    const shape = (...parts: string[]) => ({ shape: { text: { textElements: [{ paragraphMarker: {} }, ...parts.map((content) => ({ textRun: { content } }))] } } });
    const slides = [{ objectId: 's1', pageElements: [shape('Hello ', 'Bo\n'), {}, shape('Plan\n')], slideProperties: { notesPage: {} } }, { objectId: 's2' }];
    const { asked, result } = await run('slides', 'read_presentation', { id: 'p1' }, { ...presentation, slides });
    expect(asked[0]).toEqual({ api: 'slides', path: '/presentations/p1', query: { fields: 'presentationId,title,slides(objectId,pageElements/shape/text/textElements/textRun/content)' } });
    expect(result).toEqual({ ...presentation, slides: [{ objectId: 's1', text: 'Hello Bo\nPlan' }, { objectId: 's2', text: '' }] });
  });

  it('creates a presentation and returns its ID and title', async ({ expect }) => {
    const { asked, result } = await run('slides', 'create_presentation', { title: 'Plan' }, { ...presentation, slides: [] });
    expect(asked).toEqual([{ api: 'slides', path: '/presentations', method: 'POST', query: { fields: 'presentationId,title' }, body: { title: 'Plan' } }]);
    expect(result).toEqual(presentation);
  });

  it('appends a slide, creates its text box and fills it in one batch', async ({ expect }) => {
    const { asked, result } = await run('slides', 'add_text_slide', { id: 'p1', text: 'First\nSecond' }, {});
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ api: 'slides', path: '/presentations/p1:batchUpdate', method: 'POST' });
    const { requests } = asked[0]?.body as { requests: [{ createSlide: { objectId: string } }, { createShape: { objectId: string } }, unknown] };
    const slideId = requests[0].createSlide.objectId;
    const boxId = requests[1].createShape.objectId;
    for (const id of [slideId, boxId]) expect(id).toMatch(/^[\w][\w:-]{4,49}$/);
    expect(boxId).not.toBe(slideId);
    expect(requests).toMatchObject([
      { createSlide: { objectId: slideId } },
      { createShape: { objectId: boxId, shapeType: 'TEXT_BOX', elementProperties: { pageObjectId: slideId } } },
      { insertText: { objectId: boxId, text: 'First\nSecond' } },
    ]);
    expect(result).toEqual({ slideId });
  });
});

describe('Google Contacts', () => {
  const contact = { names: [{ displayName: 'Bo' }], emailAddresses: [{ value: 'bo@example.com' }], phoneNumbers: [{ value: '+15550123' }] };
  const person = { ...contact, birthdays: [{}], emailAddresses: [{ value: 'bo@example.com', metadata: {} }] };

  it('lists only names, email addresses and phone numbers', async ({ expect }) => {
    const { asked, result } = await run('contacts', 'list_contacts', { limit: 3 }, { connections: [person] });
    expect(asked[0]).toMatchObject({ api: 'people', path: '/people/me/connections', query: { personFields: 'names,emailAddresses,phoneNumbers', pageSize: 3 } });
    expect(result).toEqual({ connections: [contact] });
  });

  it('warms the People search cache before searching and returns the same fields as a list', async ({ expect }) => {
    const { asked, result } = await run('contacts', 'search_contacts', { query: 'Bo', limit: 2 }, {}, { results: [{ person }] });
    expect(asked).toMatchObject(['', 'Bo'].map((query) => ({ api: 'people', path: '/people:searchContacts', query: { query, readMask: 'names,emailAddresses,phoneNumbers', pageSize: 2 } })));
    expect(result).toEqual({ connections: [contact] });
    expect((await run('contacts', 'search_contacts', { query: 'missing' }, {}, {})).result).toEqual({ connections: [] });
    await expect(run('contacts', 'search_contacts', { query: 'Bo', limit: 31 }, {}, {})).rejects.toThrow();
  });
});
