import { it } from 'vitest';
import type { AskSlack } from '../src/connectors/slack/api.js';
import { everyChannel, findChannel, findDraftChannel } from '../src/connectors/slack/directory.js';
import { listVoices } from '../src/voice/voices.js';

it.for([1, 24, 25, 26])('stops at a Slack channel or user match on page %i', async (last, { expect }) => {
  for (const target of ['#later', '@later']) {
    let pages = 0;
    const ask: AskSlack = async (method, params, schema) => {
      if (method === 'conversations.open') {
        expect(params.users).toBe('U26');
        return schema.parse({ channel: { id: 'D26' } });
      }
      expect(params.cursor).toBe(pages ? String(pages) : undefined);
      pages++;
      if (pages > last) throw new Error('Read past the match');
      const name = pages === last ? 'later' : 'earlier';
      return schema.parse({ channels: [{ id: 'C26', name }], members: [{ id: 'U26', name }], response_metadata: { next_cursor: String(pages) } });
    };
    expect(await findDraftChannel(ask, target)).toEqual(target === '#later' ? { id: 'C26', name: 'later' } : { id: 'D26', name: '@later' });
    expect(pages).toBe(last);
  }
});

it('reports an incomplete Slack directory if a cursor repeats', async ({ expect }) => {
  let pages = 0;
  const ask: AskSlack = async (_, __, schema) => {
    if (++pages > 6) throw new Error('Too many directory requests');
    return schema.parse({ channels: [], members: [], response_metadata: { next_cursor: 'again' } });
  };
  await expect(everyChannel(ask)).rejects.toThrow(/cursor/i);
  await expect(findChannel(ask, 'missing')).rejects.toThrow(/cursor/i);
  await expect(findDraftChannel(ask, '@missing')).rejects.toThrow(/cursor/i);
  expect(pages).toBe(6);
});

const account = { baseURL: 'https://voices.example', key: { name: 'test', value: 'dummy' } };

it.for([1, 9, 10, 11, 20])('lists all %i ElevenLabs pages in token order', async (last, { expect }) => {
  let pages = 0;
  const voices = await listVoices('elevenlabs', account, async (url) => {
    expect(new URL(String(url)).searchParams.get('next_page_token')).toBe(pages ? 'page+' + pages : null);
    pages++;
    if (pages > last) throw new Error('Read past the last page');
    return Response.json({ voices: [{ voice_id: String(pages) }], has_more: pages < last, next_page_token: 'page+' + pages });
  });
  expect(voices).toEqual(Array.from({ length: last }, (_, i) => ({ id: String(i + 1), name: String(i + 1) })));
});

it.for([{ token: null }, { token: 'again' }])('rejects an incomplete ElevenLabs list with token $token', async ({ token }, { expect }) => {
  let pages = 0;
  await expect(listVoices('elevenlabs', account, async () => {
    if (++pages > 2) throw new Error('Too many voice requests');
    return Response.json({ voices: [], has_more: true, next_page_token: token });
  })).rejects.toThrow(/token/i);
  expect(pages).toBe(token ? 2 : 1);
});

it('rejects a Slack cursor cycle at its first repeated token, even through empty pages', async ({ expect }) => {
  for (const length of [1, 2, 3, 25]) {
    for (let loop = 0; loop < length; loop++) {
      let page = 0;
      const ask: AskSlack = async (_, __, schema) => {
        if (page > length) throw new Error('Read past the cycle');
        const next = page === length ? loop : page;
        page++;
        return schema.parse({ channels: [], response_metadata: { next_cursor: 'page+' + next } });
      };
      await expect(everyChannel(ask)).rejects.toThrow(/cursor/i);
      expect(page).toBe(length + 1);
    }
  }
});
