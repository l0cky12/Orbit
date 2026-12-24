import { expect, test } from 'vitest';
import { sseReader } from '../src/api/sse';

const STREAM = ': ping\n\nid: 1\nevent: a\ndata: {"seq":1}\n\nid: 2\r\ndata: {"seq":2}\r\n\r\n';

test('finds the same events however the stream is cut', () => {
  for (let size = 1; size <= STREAM.length; size += 1) {
    const read = sseReader();
    const found: string[] = [];
    for (let at = 0; at < STREAM.length; at += size) found.push(...read(STREAM.slice(at, at + size)));
    expect(found).toEqual(['{"seq":1}', '{"seq":2}']);
  }
});

test('keeps an event back until it is complete', () => {
  const read = sseReader();
  expect(read('data: half')).toEqual([]);
  expect(read(' and half\n\n')).toEqual(['half and half']);
});
