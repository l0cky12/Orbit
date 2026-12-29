import { afterEach, expect, test, vi } from 'vitest';
import { writePages } from '../e2e/write-page.mjs';

afterEach(() => vi.restoreAllMocks());

function fixture(status: string) {
  const tools: string[] = [];
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
    const path = String(url).split('/v1/')[1];
    if (path === 'sessions') return Response.json({ id: 'fixture' });
    if (path === 'sessions/fixture/messages') {
      tools.push(JSON.parse(String(options?.body)).text.split(' ')[1]);
      return Response.json({});
    }
    if (path === 'pages') return Response.json({ pages: [{ id: 'page', version: tools.length }] });
    if (status === 'stalled') return new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => reject(options!.signal!.reason));
    });
    return Response.json({ status });
  });
  return { tools, fetch };
}

test('the Page fixture rejects an unexpected approval without polling again', async () => {
  const { fetch } = fixture('waiting_approval');
  await expect(writePages('fake', 'test')).rejects.toThrow(/write_page.*session fixture.*waiting_approval.*unexpected approval/);
  expect(fetch).toHaveBeenCalledTimes(3);
});

test('the Page fixture bounds a running turn and an individual stalled request', async () => {
  fixture('running');
  await expect(writePages('fake', 'test', { turnMs: 50, pollMs: 5 })).rejects.toThrow(/write_page.*session fixture.*running.*timeout/i);
  fixture('stalled');
  await expect(writePages('fake', 'test', { requestMs: 30 })).rejects.toThrow(/write_page.*session fixture.*timeout/i);
});

test('the Page fixture writes and edits after the session returns to idle', async () => {
  const { tools } = fixture('idle');
  await writePages('fake', 'test');
  expect(tools).toEqual(['write_page', 'edit_page']);
});
