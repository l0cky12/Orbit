import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { GoogleUrls } from './oauth.js';
import type { ServiceId } from './services.js';

type Api = Exclude<keyof GoogleUrls, 'authorize' | 'token' | 'revoke'>;
type Query = Record<string, string | number | boolean | string[] | undefined>;
type Ask = { api: Api; ifMatch?: string; path: string; method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; query?: Query; body?: unknown };
/** Sends one request as the account that the call names. */
export type Google = (request: Ask) => Promise<unknown>;

export type GoogleTool = { name: string; description: string; readOnly: boolean; input: z.ZodObject; run(input: unknown, google: Google): Promise<unknown> };

type Shape<Input extends z.ZodRawShape> = z.infer<z.ZodObject<Input>>;

function tool<Input extends z.ZodRawShape>(readOnly: boolean, name: string, description: string, shape: Input, run: (input: Shape<Input>, google: Google) => Promise<unknown>): GoogleTool {
  const input = z.object(shape);
  return { name, description, readOnly, input, run: (values, google) => run(input.parse(values), google) };
}
const reads = <Input extends z.ZodRawShape>(name: string, description: string, shape: Input, run: (input: Shape<Input>, google: Google) => Promise<unknown>) => tool(true, name, description, shape, run);
const writes = <Input extends z.ZodRawShape>(name: string, description: string, shape: Input, run: (input: Shape<Input>, google: Google) => Promise<unknown>) => tool(false, name, description, shape, run);

export async function asked<T>(schema: z.ZodType<T>, answer: Promise<unknown>): Promise<T> {
  const result = schema.safeParse(await answer);
  if (!result.success) throw new Error('Google answered in a form that Skydocked does not know');
  return result.data;
}

const Id = z.string().regex(/^[\w-]{1,200}$/, 'must be an ID');
const FileId = Id.describe('The ID of the file, from a find tool or from its address');
const Limit = z.number().int().min(1).max(50).default(10);
const Line = z.string().max(500).regex(/^[^\r\n]*$/, 'must be one line');
const Search = z.string().min(1).max(500);
const Values = z.array(z.array(z.union([z.string(), z.number(), z.boolean()]))).min(1).describe('Rows of cells. A text that starts with = is a formula.');
const Range = z.string().min(1).max(300).describe('A range in A1 notation, such as Budget!A1:D20');
const at = (id: string) => encodeURIComponent(id);
const text = z.string().optional();

const Header = z.object({ name: z.string(), value: z.string() });
type Part = {
  mimeType?: string | undefined;
  filename?: string | undefined;
  headers: z.infer<typeof Header>[];
  body?: { data?: string | undefined } | undefined;
  parts?: Part[] | undefined;
};
const Part: z.ZodType<Part> = z.lazy(() => z.object({
  mimeType: text, filename: text, headers: z.array(Header).default([]),
  body: z.object({ data: text }).optional(), parts: z.array(Part).optional(),
}));
export const Message = z.object({
  id: z.string(),
  threadId: z.string(),
  snippet: text,
  labelIds: z.array(z.string()).optional(),
  payload: Part.optional(),
});
export const MessageList = z.object({ messages: z.array(z.object({ id: z.string() })).default([]), nextPageToken: z.string().optional() });
const SHOWN_HEADERS = ['From', 'To', 'Cc', 'Date', 'Subject', 'Message-ID'];

export function headersOf({ payload }: z.infer<typeof Message>): Record<string, string> {
  const shown = (payload?.headers ?? []).flatMap(({ name, value }) => {
    const known = SHOWN_HEADERS.find((header) => header.toLowerCase() === name.toLowerCase());
    return known ? [[known, value]] : [];
  });
  return Object.fromEntries(shown);
}

function textIn(part: Part | undefined, mimeType: string): string {
  if (!part || part.filename || part.headers.some(({ name, value }) => /^content-disposition$/i.test(name) && /^\s*attachment\s*(?:;|$)/i.test(value))) return '';
  if (part.mimeType === mimeType && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString();
  return (part.parts ?? []).map((inner) => textIn(inner, mimeType)).filter(Boolean).join('\n');
}

const summaryOf = (message: z.infer<typeof Message>) => ({ id: message.id, threadId: message.threadId, ...headersOf(message), snippet: message.snippet, labels: message.labelIds });

const ENCODED_WORD_CHARACTERS = 10;

/** Splits by character, because one encoded word may hold at most 75 characters of a header. */
function headerText(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  const characters = [...value];
  const words = Array.from({ length: Math.ceil(characters.length / ENCODED_WORD_CHARACTERS) }, (_, index) =>
    characters.slice(index * ENCODED_WORD_CHARACTERS, (index + 1) * ENCODED_WORD_CHARACTERS).join(''),
  );
  return words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
}

const Addresses = z.array(z.email()).max(50);
const mail = {
  to: Addresses.min(1),
  cc: Addresses.default([]),
  bcc: Addresses.default([]),
  subject: Line,
  body: z.string().max(200_000).describe('Plain text'),
  replyTo: Id.optional().describe('The ID of the message that this one answers, from search_messages'),
};

type MailInput = Shape<typeof mail>;

export async function composeMail(input: MailInput, google: Google, expectedThread?: string) {
  const answered = input.replyTo === undefined ? null : await asked(Message, google({ api: 'gmail', path: `/users/me/messages/${at(input.replyTo)}`, query: { format: 'metadata', metadataHeaders: ['Message-ID'] } }));
  const messageId = /^<[^\s<>]+>$/.exec(answered ? (headersOf(answered)['Message-ID'] ?? '') : '')?.[0];
  if (expectedThread && (!messageId || answered?.id !== input.replyTo || answered?.threadId !== expectedThread)) {
    throw new Error('Could not verify the original message in this thread.');
  }
  const lines = [
    `To: ${input.to.join(', ')}`,
    ...(input.cc.length > 0 ? [`Cc: ${input.cc.join(', ')}`] : []),
    ...(input.bcc.length > 0 ? [`Bcc: ${input.bcc.join(', ')}`] : []),
    `Subject: ${headerText(input.subject)}`,
    ...(messageId ? [`In-Reply-To: ${messageId}`, `References: ${messageId}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(input.body).toString('base64').replace(/.{76}/g, '$&\r\n'),
  ];
  return { raw: Buffer.from(lines.join('\r\n')).toString('base64url'), ...(answered && { threadId: answered.threadId }) };
}

export const postMail = (mail: Awaited<ReturnType<typeof composeMail>>, google: Google) =>
  asked(z.object({ id: Id, threadId: Id }), google({ api: 'gmail', method: 'POST', path: '/users/me/messages/send', body: mail }));

const Thread = z.object({ messages: z.array(Message).default([]) });

/** Request only the headers needed to distinguish a recipient's reply from a receipt. */
export async function checkReply(google: Google, threadId: string, sent: string, recipients: string[]) {
  const metadataHeaders = ['From', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence'];
  const { messages } = await asked(Thread, google({ api: 'gmail', path: `/users/me/threads/${at(threadId)}`, query: { format: 'metadata', metadataHeaders } }));
  const index = messages.findIndex(m => m.id === sent && m.labelIds?.includes('SENT'));
  if (index < 0 || messages.some(m => m.threadId !== threadId)) throw new Error('Could not verify the sent message.');
  const later = messages.slice(index + 1);
  if (later.some(m => m.labelIds?.includes('SENT'))) return 'superseded';
  for (const message of later) {
    if (message.labelIds?.includes('DRAFT')) continue;
    const headers = message.payload?.headers ?? [];
    if (headers.some(({ name, value }) => /^x-auto(reply|respond)$/i.test(name)
      || (/^auto-submitted$/i.test(name) && !/^no\b/i.test(value))
      || (/^precedence$/i.test(name) && /bulk|list|junk|auto/i.test(value)))) continue;
    const sender = headersOf(message).From?.trim().toLowerCase() ?? '';
    const address = /^[^<>]*<([^<>]+)>$/.exec(sender)?.[1] ?? sender;
    if (recipients.some(recipient => recipient.toLowerCase() === address)) return 'answered';
  }
  if (messages.some(m => m.labelIds?.includes('DRAFT'))) return 'draft';
  return later.length ? 'ambiguous' : 'ready';
}

/** Skips drafts, because nobody received them. */
export async function newestInThread(threadId: string, google: Google): Promise<string> {
  const { messages } = await asked(Thread, google({ api: 'gmail', path: `/users/me/threads/${at(threadId)}`, query: { format: 'minimal' } }));
  const newest = messages.findLast(({ labelIds = [] }) => !labelIds.includes('DRAFT'));
  if (!newest) throw new Error('the thread to reply to has no messages');
  return newest.id;
}

const gmail: GoogleTool[] = [
  reads('search_messages', 'Searches the mail of an account, newest first. Returns headers and a snippet of each message.', { query: Search.describe('A Gmail search, such as from:ana is:unread newer_than:7d'), limit: Limit }, async ({ query, limit }, google) => {
    const { messages } = await asked(MessageList, google({ api: 'gmail', path: '/users/me/messages', query: { q: query, maxResults: limit } }));
    const read = ({ id }: { id: string }) => asked(Message, google({ api: 'gmail', path: `/users/me/messages/${at(id)}`, query: { format: 'metadata', metadataHeaders: SHOWN_HEADERS } }));
    return (await Promise.all(messages.map(read))).map(summaryOf);
  }),
  reads('read_message', 'Reads one message as text. Attachments are left out.', { id: Id }, async ({ id }, google) => {
    const message = await asked(Message, google({ api: 'gmail', path: `/users/me/messages/${at(id)}`, query: { format: 'full' } }));
    return { ...summaryOf(message), body: textIn(message.payload, 'text/plain') || textIn(message.payload, 'text/html') };
  }),
  writes('create_draft', 'Saves a draft. Nothing is sent.', mail, async (input, google) =>
    asked(z.object({ id: z.string() }), google({ api: 'gmail', method: 'POST', path: '/users/me/drafts', body: { message: await composeMail(input, google) } })),
  ),
  writes('send_message', 'Sends a message from this account.', mail, async (input, google) => postMail(await composeMail(input, google), google)),
];

const When = z.object({ date: text, dateTime: text, timeZone: text });
const Event = z.object({
  id: z.string(),
  status: text,
  summary: text,
  description: text,
  location: text,
  htmlLink: text,
  start: When.optional(),
  end: When.optional(),
  attendees: z.array(z.object({ email: text, responseStatus: text })).optional(),
});
export const CalendarId = z.string().min(1).max(300).refine(id => id !== '.' && id !== '..').default('primary').describe('The ID of a calendar, from list_calendars');
const EventId = z.string().regex(/^[\w-]{1,1024}$/, 'must be the ID of an event');
export const CalendarTime = z.union([z.iso.datetime({ offset: true }), z.iso.date()]).describe('A time with its offset, such as 2026-05-01T09:00:00+02:00, or a date for a whole day');
const eventFields = {
  title: Line.optional(),
  start: CalendarTime.optional(),
  end: CalendarTime.optional(),
  location: Line.optional(),
  description: z.string().max(8_000).optional(),
  attendees: Addresses.optional().describe('Google emails these people about the event'),
};
export const createEvent = { calendarId: CalendarId, ...eventFields, title: Line, start: CalendarTime, end: CalendarTime };
export const updateEvent = { calendarId: CalendarId, eventId: EventId, ...eventFields };

const whenOf = (time: string | undefined) => time && (time.includes('T') ? { dateTime: time, date: null } : { date: time, dateTime: null });

const eventBody = ({ title, start, end, location, description, attendees }: Shape<typeof eventFields>) => {
  if (start && end && start.includes('T') !== end.includes('T')) {
    throw new Error('Calendar start and end must both be dates or both be timestamps.');
  }
  return {
    summary: title,
    start: whenOf(start),
    end: whenOf(end),
    location,
    description,
    attendees: attendees?.map((email) => ({ email })),
  };
};
const tellGuests = { sendUpdates: 'all' };

const calendar: GoogleTool[] = [
  reads('list_calendars', 'Lists the calendars of an account.', {}, (_, google) =>
    asked(z.object({ items: z.array(z.object({ id: z.string(), summary: text, timeZone: text, accessRole: text, primary: z.boolean().optional() })).default([]) }), google({ api: 'calendar', path: '/users/me/calendarList' })),
  ),
  reads(
    'list_events',
    'Lists the events of a calendar in the order they start. Repeated events appear once for each time.',
    { calendarId: CalendarId, from: z.iso.datetime({ offset: true }), until: z.iso.datetime({ offset: true }), query: Search.optional(), limit: Limit },
    ({ calendarId, from, until, query, limit }, google) =>
      asked(
        z.object({ timeZone: text, items: z.array(Event).default([]) }),
        google({ api: 'calendar', path: `/calendars/${at(calendarId)}/events`, query: { timeMin: from, timeMax: until, q: query, maxResults: limit, singleEvents: true, orderBy: 'startTime' } }),
      ),
  ),
  writes('create_event', 'Adds an event to a calendar.', createEvent, ({ calendarId, ...event }, google) =>
    asked(Event, google({ api: 'calendar', method: 'POST', path: `/calendars/${at(calendarId)}/events`, query: tellGuests, body: eventBody(event) })),
  ),
  writes('update_event', 'Changes the given fields of an event. A new list of attendees replaces the old one.', updateEvent, ({ calendarId, eventId, ...event }, google) =>
    asked(Event, google({ api: 'calendar', method: 'PATCH', path: `/calendars/${at(calendarId)}/events/${at(eventId)}`, query: tellGuests, body: eventBody(event) })),
  ),
  writes('delete_event', 'Deletes an event and tells its attendees.', { calendarId: CalendarId, eventId: EventId }, async ({ calendarId, eventId }, google) => {
    await google({ api: 'calendar', method: 'DELETE', path: `/calendars/${at(calendarId)}/events/${at(eventId)}`, query: tellGuests });
    return { deleted: eventId };
  }),
];

const fileFields = 'id,name,description,createdTime,modifiedTime,webViewLink,shared,owners(displayName,emailAddress),lastModifyingUser(displayName,emailAddress)';
const Person = z.object({ displayName: text, emailAddress: text });
const File = z.object({
  id: z.string(),
  mimeType: text,
  name: text,
  description: text,
  createdTime: text,
  modifiedTime: text,
  webViewLink: text,
  shared: z.boolean().optional(),
  owners: z.array(Person).optional(),
  lastModifyingUser: Person.optional(),
});
const allDrives = { supportsAllDrives: true };

function finds(name: string, what: string, mimeType?: string): GoogleTool {
  const type = mimeType ? `mimeType='application/vnd.google-apps.${mimeType}' and ` : '';
  const fields = mimeType ? fileFields : `mimeType,${fileFields}`;
  return reads(name, `Lists the ${what} of an account, the last changed first.`, { name: Search.optional().describe('Words from the name'), limit: Limit }, ({ name: wanted, limit }, google) => {
    const named = wanted === undefined ? '' : ` and name contains '${wanted.replace(/[\\']/g, String.raw`\$&`)}'`;
    return asked(
      z.object({ files: z.array(File).default([]) }),
      google({
        api: 'drive',
        path: '/files',
        query: { q: `${type}trashed=false${named}`, pageSize: limit, orderBy: 'modifiedTime desc', fields: `files(${fields})`, includeItemsFromAllDrives: true, ...allDrives },
      }),
    );
  });
}

const rangeOf = (id: string, range: string) => `/spreadsheets/${at(id)}/values/${at(range)}`;
const Written = z.object({ updatedRange: text, updatedRows: z.number().optional(), updatedCells: z.number().optional() });
const asTyped = { valueInputOption: 'USER_ENTERED' };

function sumRange(range: string, values: unknown[][]) {
  const bounds = /^([A-Z]{1,3})([1-9]\d{0,7}):\1([1-9]\d{0,7})$/i.exec(range.slice(range.lastIndexOf('!') + 1));
  if (!bounds || !values.length || values.length !== Number(bounds[3]) - Number(bounds[2]) + 1) {
    throw new Error('Sum needs a complete single column range such as Orders!B2:B501. Read without aggregate to inspect the cells.');
  }
  let sum = 0;
  for (const row of values) {
    const value = row[0];
    if (row.length !== 1 || typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(sum + value)) {
      throw new Error('Sum requires nonnegative integer quantities and a safe integer total. Read without aggregate to inspect the cells.');
    }
    sum += value;
  }
  return { range, rows: values.length, sum };
}

const sheets: GoogleTool[] = [
  finds('find_spreadsheets', 'spreadsheets', 'spreadsheet'),
  reads('get_spreadsheet', 'Shows the title and the sheets of a spreadsheet.', { id: FileId }, ({ id }, google) =>
    asked(
      z.object({
        properties: z.object({ title: text }),
        sheets: z.array(z.object({ properties: z.object({ title: text, gridProperties: z.object({ rowCount: z.number(), columnCount: z.number() }).partial().optional() }) })).default([]),
      }),
      google({ api: 'sheets', path: `/spreadsheets/${at(id)}`, query: { fields: 'properties.title,sheets.properties(title,gridProperties(rowCount,columnCount))' } }),
    ),
  ),
  reads('read_range', 'Reads cells of a spreadsheet.', {
    id: FileId, range: Range,
    aggregate: z.literal('sum').optional().describe('For totals of nonnegative integer quantities in one bounded column, return just the count and sum.'),
  }, async ({ id, range, aggregate }, google) => {
    const data = await asked(z.object({ range: text, values: z.array(z.array(z.unknown())).default([]) }),
      google({ api: 'sheets', path: rangeOf(id, range), ...(aggregate && { query: { valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' } }) }));
    return aggregate ? sumRange(range, data.values) : data;
  }),
  writes('write_range', 'Replaces cells of a spreadsheet.', { id: FileId, range: Range, values: Values }, ({ id, range, values }, google) =>
    asked(Written, google({ api: 'sheets', method: 'PUT', path: rangeOf(id, range), query: asTyped, body: { values } })),
  ),
  writes('append_rows', 'Adds rows below the table that the range is in.', { id: FileId, range: Range, values: Values }, ({ id, range, values }, google) =>
    asked(z.object({ updates: Written }), google({ api: 'sheets', method: 'POST', path: `${rangeOf(id, range)}:append`, query: { ...asTyped, insertDataOption: 'INSERT_ROWS' }, body: { values } })),
  ),
  writes('create_spreadsheet', 'Creates an empty spreadsheet.', { title: Line }, ({ title }, google) =>
    asked(z.object({ spreadsheetId: z.string(), spreadsheetUrl: text }), google({ api: 'sheets', method: 'POST', path: '/spreadsheets', body: { properties: { title } } })),
  ),
];

type Block = {
  paragraph?: { elements?: { textRun?: { content?: string | undefined } | undefined }[] | undefined } | undefined;
  table?: { tableRows?: { tableCells?: { content?: Block[] | undefined }[] | undefined }[] | undefined } | undefined;
};
const Block: z.ZodType<Block> = z.lazy(() =>
  z.object({
    paragraph: z.object({ elements: z.array(z.object({ textRun: z.object({ content: text }).optional() })).optional() }).optional(),
    table: z.object({ tableRows: z.array(z.object({ tableCells: z.array(z.object({ content: z.array(Block).optional() })).optional() })).optional() }).optional(),
  }),
);

const textOf = (blocks: Block[] = []): string =>
  blocks
    .map(({ paragraph, table }) => {
      const rows = table?.tableRows?.map(({ tableCells = [] }) => `${tableCells.map(({ content }) => textOf(content).trim()).join('\t')}\n`) ?? [];
      return [...(paragraph?.elements ?? []).map(({ textRun }) => textRun?.content ?? ''), ...rows].join('');
    })
    .join('');

const docs: GoogleTool[] = [
  finds('find_documents', 'documents', 'document'),
  reads('read_document', 'Reads the text of the first tab of a document.', { id: FileId }, async ({ id }, google) => {
    const { title, body } = await asked(z.object({ title: text, body: z.object({ content: z.array(Block).optional() }).optional() }), google({ api: 'docs', path: `/documents/${at(id)}` }));
    return { title, text: textOf(body?.content) };
  }),
  writes('append_text', 'Adds text to the end of a document.', { id: FileId, text: z.string().min(1).max(200_000) }, async ({ id, text: added }, google) => {
    await google({ api: 'docs', method: 'POST', path: `/documents/${at(id)}:batchUpdate`, body: { requests: [{ insertText: { endOfSegmentLocation: {}, text: added } }] } });
    return { appended: added.length };
  }),
  writes('create_document', 'Creates an empty document. Add its text with append_text.', { title: Line }, ({ title }, google) =>
    asked(z.object({ documentId: z.string(), title: text }), google({ api: 'docs', method: 'POST', path: '/documents', body: { title } })),
  ),
];

const sites: GoogleTool[] = [
  finds('list_sites', 'Google Sites', 'site'),
  reads('get_site', 'Shows the name, owner, last change and address of a site. Google has no API for the content of its pages.', { id: FileId }, async ({ id }, google) => {
    const { mimeType, ...site } = await asked(File.extend({ mimeType: z.string() }), google({ api: 'drive', path: `/files/${at(id)}`, query: { fields: `mimeType,${fileFields}`, ...allDrives } }));
    if (mimeType !== 'application/vnd.google-apps.site') throw new Error('this file is not a Google Site');
    return site;
  }),
];

const drive: GoogleTool[] = [
  finds('find_files', 'files in Google Drive'),
  reads('get_file_metadata', 'Shows details of a Drive file without reading its contents.', { id: FileId }, ({ id }, google) =>
    asked(File, google({ api: 'drive', path: `/files/${at(id)}`, query: { fields: `mimeType,${fileFields}`, ...allDrives } })),
  ),
];

const TaskId = z.string().regex(/^[\w-]{1,200}={0,2}$/, 'must be an ID');
const ListId = z.union([TaskId, z.literal('@default')]).default('@default').describe('The ID from list_task_lists. Defaults to the main task list.');
const Task = z.object({ id: z.string(), title: text, notes: text, status: text, due: text, completed: text, webViewLink: text });
const taskFields = 'id,title,notes,status,due,completed,webViewLink';
const tasksOf = (listId: string) => `/lists/${at(listId)}/tasks`;

const tasks: GoogleTool[] = [
  reads('list_task_lists', 'Lists the task lists of an account.', { limit: Limit }, ({ limit }, google) =>
    asked(z.object({ items: z.array(z.object({ id: z.string(), title: text })).default([]) }), google({ api: 'tasks', path: '/users/@me/lists', query: { maxResults: limit, fields: 'items(id,title)' } })),
  ),
  reads('list_tasks', 'Lists open tasks in a task list. Set includeCompleted to also see completed tasks.', { listId: ListId, limit: Limit, includeCompleted: z.boolean().default(false) }, ({ listId, limit, includeCompleted }, google) =>
    asked(z.object({ items: z.array(Task).default([]) }), google({ api: 'tasks', path: tasksOf(listId), query: { maxResults: limit, showCompleted: includeCompleted, showHidden: includeCompleted, fields: `items(${taskFields})` } })),
  ),
  writes('create_task', 'Adds a task to a task list.', { listId: ListId, title: Line.min(1), notes: z.string().max(8192).optional(), due: z.iso.date().optional().describe('Scheduled date, YYYY-MM-DD') }, ({ listId, title, notes, due }, google) =>
    asked(Task, google({ api: 'tasks', path: tasksOf(listId), method: 'POST', query: { fields: taskFields }, body: { title, notes, due: due && `${due}T00:00:00Z` } })),
  ),
  writes('complete_task', 'Marks one task as complete.', { listId: ListId, taskId: TaskId.describe('The task ID from list_tasks') }, ({ listId, taskId }, google) =>
    asked(Task, google({ api: 'tasks', path: `${tasksOf(listId)}/${at(taskId)}`, method: 'PATCH', query: { fields: taskFields }, body: { status: 'completed' } })),
  ),
];

const SlideText = z.object({ textElements: z.array(z.object({ textRun: z.object({ content: text }).optional() })).default([]) })
  .transform(({ textElements }) => textElements.map(({ textRun }) => textRun?.content).join('').trimEnd());
const Slide = z.object({
  objectId: z.string(),
  pageElements: z.array(z.object({ shape: z.object({ text: SlideText.optional() }).optional() })).default([]),
});
const Presentation = z.object({ presentationId: z.string(), title: text });

const slides: GoogleTool[] = [
  finds('find_presentations', 'presentations', 'presentation'),
  reads('read_presentation', 'Reads the text in shapes on each slide, in slide order.', { id: FileId }, async ({ id }, google) => {
    const { slides, ...presentation } = await asked(
      Presentation.extend({ slides: z.array(Slide).default([]) }),
      google({ api: 'slides', path: `/presentations/${at(id)}`, query: { fields: 'presentationId,title,slides(objectId,pageElements/shape/text/textElements/textRun/content)' } }),
    );
    return {
      ...presentation,
      slides: slides.map(({ objectId, pageElements }) => ({
        objectId,
        text: pageElements.map(({ shape }) => shape?.text).filter(Boolean).join('\n'),
      })),
    };
  }),
  writes('create_presentation', 'Creates a presentation. Add slides with add_text_slide.', { title: Line.min(1) }, ({ title }, google) =>
    asked(Presentation, google({ api: 'slides', path: '/presentations', method: 'POST', query: { fields: 'presentationId,title' }, body: { title } })),
  ),
  writes('add_text_slide', 'Appends a slide with a single text box to a presentation.', { id: FileId, text: z.string().min(1).max(8000) }, async ({ id, text }, google) => {
    const slideId = randomUUID();
    const boxId = randomUUID();
    const elementProperties = {
      pageObjectId: slideId,
      size: { width: { magnitude: 460, unit: 'PT' }, height: { magnitude: 300, unit: 'PT' } },
      transform: { scaleX: 1, scaleY: 1, translateX: 36, translateY: 36, unit: 'PT' },
    };
    const requests = [
      { createSlide: { objectId: slideId } },
      { createShape: { objectId: boxId, shapeType: 'TEXT_BOX', elementProperties } },
      { insertText: { objectId: boxId, text } },
    ];
    await google({ api: 'slides', path: `/presentations/${at(id)}:batchUpdate`, method: 'POST', body: { requests } });
    return { slideId };
  }),
];

const Contact = z.object({
  names: z.array(z.object({ displayName: text })).optional(),
  emailAddresses: z.array(z.object({ value: text })).optional(),
  phoneNumbers: z.array(z.object({ value: text })).optional(),
});
const contactMask = 'names,emailAddresses,phoneNumbers';
const contactFields = 'names(displayName),emailAddresses(value),phoneNumbers(value)';

const contacts: GoogleTool[] = [
  reads('list_contacts', 'Lists the names, email addresses and phone numbers of saved contacts.', { limit: Limit }, ({ limit }, google) =>
    asked(z.object({ connections: z.array(Contact).default([]) }), google({ api: 'people', path: '/people/me/connections', query: { personFields: contactMask, pageSize: limit, fields: `connections(${contactFields})` } })),
  ),
  reads('search_contacts', 'Searches saved contacts by name, email address or phone number.', { query: Search, limit: z.number().int().min(1).max(30).default(10) }, async ({ query, limit }, google) => {
    const search = (term: string) => google({ api: 'people', path: '/people:searchContacts', query: { query: term, readMask: contactMask, pageSize: limit, fields: `results(person(${contactFields}))` } });
    // Google asks clients to refresh the contacts cache with an empty query before searching.
    await search('');
    const { results } = await asked(z.object({ results: z.array(z.object({ person: Contact })).default([]) }), search(query));
    return { connections: results.map(({ person }) => person) };
  }),
];

export const TOOLS: Record<ServiceId, GoogleTool[]> = { gmail, calendar, sheets, docs, sites, drive, tasks, slides, contacts };
