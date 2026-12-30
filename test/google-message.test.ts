import { it } from 'vitest';
import { TOOLS } from '../src/google/tools.js';

const part = (mimeType: string, content: string) => ({ mimeType, body: { data: Buffer.from(content).toString('base64url') } });

it.for(['text/html', 'text/plain'])('reads the %s body without inline data from attachments', async (mimeType, { expect }) => {
  const read = TOOLS.gmail.find(({ name }) => name === 'read_message');
  if (!read) throw new Error('Missing Gmail message reader');
  const parts = [
    { ...part(mimeType, 'Message'), filename: '', headers: [{ name: 'Content-Disposition', value: 'inline' }] },
    { ...part('text/plain', 'File'), filename: 'notes.txt' },
    { ...part('text/plain', 'Another file'), headers: [{ name: 'content-disposition', value: 'Attachment; filename=notes.txt' }] },
    { mimeType: 'message/rfc822', filename: 'forward.eml', parts: [part('text/plain', 'Forwarded body')] },
  ];
  const result = await read.run({ id: 'mail' }, async () => ({ id: 'mail', threadId: 'thread', payload: { mimeType: 'multipart/mixed', parts } }));
  expect(result).toMatchObject({ body: 'Message' });
});
