import { expect, test } from 'vitest';
import type { AgentEvent } from '../src/api/schema';
import { itemsOf } from '../src/backup/events';
import { writtenPage } from '../src/pages/calls';
import { routeOf, shareLink } from '../src/pages/schema';
import { addEvents, callsOf, emptyTranscript } from '../src/state/transcript';

const at = '2026-12-25T10:00:00.000Z';
const receipt = JSON.stringify({ id: 'page_1', title: 'Plan', version: 2 });

const run = (tool: string, input: unknown, output: string, status: 'ok' | 'error' = 'ok') =>
  [
    { seq: 1, at, kind: 'tool_call', turnId: 't', callId: 'c', tool, input, access: 'safe' },
    { seq: 2, at, kind: 'tool_started', turnId: 't', callId: 'c' },
    { seq: 3, at, kind: 'tool_result', turnId: 't', callId: 'c', status, output },
  ] as AgentEvent[];

const cardOf = (events: AgentEvent[]) => callsOf(addEvents(emptyTranscript, events)).map(writtenPage);

test('a call that writes a Page shows as a card with its version', () => {
  expect(cardOf(run('write_page', { title: 'Plan' }, receipt))).toEqual([{ change: 'created', page: { id: 'page_1', title: 'Plan', version: 2 } }]);
  expect(cardOf(run('edit_page', { id: 'page_1' }, receipt))).toMatchObject([{ change: 'updated' }]);
});

test('a failed call, another tool and a strange answer show no card', () => {
  expect(cardOf(run('write_page', { title: 'Plan' }, receipt, 'error'))).toEqual([null]);
  for (const tool of ['run_command', 'read_page', 'constructor']) expect(cardOf(run(tool, {}, receipt)), tool).toEqual([null]);
  for (const output of ['', '[]', 'null', '{"id":1}']) expect(cardOf(run('write_page', { title: 'Plan' }, output)), output).toEqual([null]);
});

test('a running call says what it does to the Page', () => {
  const titles = [['write_page', { title: 'Plan' }], ['edit_page', { id: 'page_1' }], ['edit_page', { title: 'Plan B' }], ['read_page', {}], ['list_pages', {}]] as const;
  expect(titles.map(([tool, input]) => callsOf(addEvents(emptyTranscript, run(tool, input, '')))[0]?.title)).toEqual(['Create the Page Plan', 'Update a Page', 'Update the Page Plan B', 'Read a Page', 'List the Pages']);
});

test('a backup keeps the Page card in the format of the desktop app', () => {
  expect(itemsOf(run('write_page', { title: 'Plan' }, receipt))).toMatchObject([{ kind: 'tool', title: 'Create the Page Plan', app: 'page', pageCall: { change: 'created', page: { id: 'page_1', version: 2 } } }]);
});

test('a link in a Page opens in the browser, and nothing else leaves the viewer', () => {
  expect(['about:blank', 'https://skydocked.test/', 'mailto:fern@skydocked.test'].map(routeOf)).toEqual(['show', 'browser', 'browser']);
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'orbit://chat', 'tel:1', 'about:config']) expect(routeOf(url), url).toBe('nowhere');
});

test('a link uses the address that reached the computer', () => {
  expect(shareLink('http://100.1.2.3:7718', { path: '/share/x' })).toBe('http://100.1.2.3:7718/share/x');
  expect(shareLink('http://100.1.2.3:7718', null)).toBeNull();
});
