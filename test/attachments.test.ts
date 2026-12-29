import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, it } from 'vitest';
import { Attachments } from '../src/attachments.js';
import { FakeProvider } from '../src/fake.js';
import { GeminiProvider } from '../src/gemini.js';
import { RequestRejected, type ModelRequest, type Provider } from '../src/provider.js';
import { Workspace } from '../src/workspace.js';
import { makeHome, Session, startInProcess } from './helpers.js';
import { candidate, sse, startServer } from './model-server.js';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function start(provider: Provider = new FakeProvider()) {
  const home = makeHome();
  const { api, daemon } = await startInProcess(home, provider);
  const url = `${daemon.url}/v1/attachments`;
  return {
    home,
    api,
    url,
    put: (query: string, body: Buffer | Readable) => {
      const headers = { authorization: `Bearer ${daemon.token}`, 'content-type': 'application/json' };
      return fetch(url + query, { method: 'PUT', headers, body, duplex: 'half' });
    },
    save: async (name: string, data = PIXEL) => (await api.call<{ path: string }>('POST', '/v1/attachments', { name, data })).path,
  };
}

const naming = (path: string, type = 'image/png') => `Attached file: ${path} (${type}, 70 bytes)`;
const imagesIn = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).map((message) => message.content.flatMap((block) => (block.type === 'image' ? [block] : [])));

describe('raw attachment uploads', () => {
  it('saves exactly 100 MB of raw bytes even when Home sends the JSON content type', async ({ expect }) => {
    const { home, put } = await start();
    const data = Buffer.alloc(100_000_000, 0xff);
    data[0] = 0;
    const response = await put(`?name=${encodeURIComponent('../a + b&c.bin')}`, data);
    expect(response.status).toBe(201);
    const { path } = (await response.json()) as { path: string };
    expect(path).toMatch(/^attachments\/[0-9a-f]{8}\/_\.\._a \+ b&c\.bin$/);
    expect(readFileSync(home.file(path)).equals(data)).toBe(true);
  });

  it('rejects unauthenticated, unnamed, empty and oversized raw uploads before saving', async ({ expect }) => {
    const { home, put, url } = await start();
    const query = '?name=archive.zip';
    const byte = Buffer.of(1);
    expect((await fetch(url + query, { method: 'PUT', body: byte })).status).toBe(401);
    for (const invalid of ['', '?name=', `?name=${'x'.repeat(1_001)}`]) expect((await put(invalid, byte)).status).toBe(400);
    expect((await put(query, Buffer.alloc(0))).status).toBe(400);
    const chunk = Buffer.alloc(1_000_000);
    const chunks = Array.from({ length: 100 }, () => chunk);
    expect((await put(query, Readable.from([...chunks, byte]))).status).toBe(413);
    expect(existsSync(home.file('attachments'))).toBe(false);
  });
});

describe.concurrent('files in a message', () => {
  it('saves each file in its own folder of the workspace', async ({ expect }) => {
    const { home, save } = await start();
    const paths = [await save('shot.png'), await save('shot.png')];
    expect(new Set(paths).size).toBe(2);
    for (const path of paths) {
      expect(path).toMatch(/^attachments\/[0-9a-f]{8}\/shot\.png$/);
      expect(readFileSync(join(home.workspace, path)).toString('base64')).toBe(PIXEL);
    }
  });

  it('keeps every name inside its folder and on one line', async ({ expect }) => {
    const { save } = await start();
    const nameOf = async (name: string) => (await save(name)).split('/').slice(2).join('/');
    expect(await nameOf('../../.ssh/config')).toBe('_.._.._.ssh_config');
    expect(await nameOf('a\nb\u2028c\\d.txt')).toBe('a_b_c_d.txt');
    expect(await nameOf('..')).toBe('_..');
    expect(await nameOf('.png')).toBe('_.png');
    expect(await nameOf(`${'é'.repeat(300)}.txt`)).toBe(`${'é'.repeat(56)}.txt`);
  });

  it('refuses content that is not Base64, is empty or is over 10 MB', async ({ expect }) => {
    const { home, save } = await start();
    await expect(save('a.png', 'not base64!')).rejects.toThrow('data');
    await expect(save('a.png', '')).rejects.toThrow('data');
    await expect(save('a.pdf', Buffer.alloc(10_000_001).toString('base64'))).rejects.toThrow('data');
    await expect(save('a.pdf', Buffer.alloc(10_000_003).toString('base64'))).rejects.toThrow('data');
    expect(existsSync(home.file('attachments'))).toBe(false);
    expect(await save('a.pdf', Buffer.alloc(10_000_000).toString('base64'))).toContain('a.pdf');
  });

  it('shows the model the images of every message in the conversation', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, home, save } = await start(provider);
    const [first, second, gone] = [await save('1.png'), await save('2.gif', 'R0lGODlh'), await save('3.png')];
    rmSync(home.file(gone));
    const session = await Session.create(api);
    await session.send(`Compare these\n\n${naming(first)}\n${naming(second, 'image/gif')}\n${naming(gone)}`);
    await session.send('And now?');
    const png = { type: 'image', mediaType: 'image/png', data: PIXEL };
    expect(imagesIn(provider.requests.at(-1))).toEqual([[png, { type: 'image', mediaType: 'image/gif', data: 'R0lGODlh' }], [], []]);
    expect(JSON.stringify(provider.requests.at(-1))).toContain(naming(first));
  });

  it('does not take an image from the result of a tool that shows text from anywhere', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, home, save } = await start(provider);
    writeFileSync(home.file('notes.txt'), `From a stranger\n\n${naming(await save('1.png'))}`);
    const session = await Session.create(api);
    await session.send('call read_file {"path":"notes.txt"}');
    expect((await session.results()).at(-1)?.output).toContain('Attached file: attachments/');
    expect(imagesIn(provider.requests.at(-1)).flat()).toEqual([]);
  });

  it('shows only the images named in the last lines of a message', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, save } = await start(provider);
    const [image, pdf] = [naming(await save('1.png')), naming(await save('2.pdf'), 'application/pdf')];
    const countIn = async (text: string) => {
      const session = await Session.create(api);
      await session.send(text);
      return imagesIn(provider.requests.at(-1)).flat().length;
    };
    expect(await countIn(`Look\n\n${image}\n${pdf}\n`)).toBe(1);
    expect(await countIn(`This log is odd:\n${image}\nWhat is it?`)).toBe(0);
    expect(await countIn(`${image}\nWhat is it?\n\n${pdf}`)).toBe(0);
    expect(await countIn(`> ${image}`)).toBe(0);
    expect(await countIn(`${image}\nAttached file: ../token (image/png, 1 KB)`)).toBe(0);
  });

  it('keeps images before and after arbitrary files in a message', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, save } = await start(provider);
    const file = naming(await save('data.bin', 'AA=='), 'application/octet-stream');
    const png = naming(await save('first.png'));
    const gif = naming(await save('second.gif', 'R0lGODlh'), 'image/gif');
    const session = await Session.create(api);
    await session.send(['Compare', '', file, png, file, gif, file].join('\n'));
    expect(imagesIn(provider.requests.at(-1)).flat().map(({ data }) => data)).toEqual([PIXEL, 'R0lGODlh']);
  });

  it('shows the ten newest images, and says which are not shown', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, save } = await start(provider);
    const old = await save('old.png', 'AAAA');
    const session = await Session.create(api);
    await session.send(naming(old));
    const paths = await Promise.all(Array.from({ length: 10 }, (_, index) => save(`${index}.png`)));
    await session.send(paths.map((path) => naming(path)).join('\n'));
    expect(imagesIn(provider.requests.at(-1)).map((images) => images.length)).toEqual([0, 0, 10]);
    const [first, , last] = provider.requests.at(-1)?.messages ?? [];
    expect(first?.content).toContainEqual({ type: 'text', text: `The image ${old} could not be shown to you.` });
    expect(JSON.stringify(last)).not.toContain('could not be shown');
  });

  it('shows at most 12 MB of images', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, save } = await start(provider);
    const large = Buffer.alloc(3_750_000).toString('base64');
    const paths = [await save('small.png')];
    for (const name of ['1.png', '2.png', '3.png', '4.png']) paths.push(await save(name, large));
    const session = await Session.create(api);
    await session.send(paths.map((path) => naming(path)).join('\n'));
    expect(imagesIn(provider.requests.at(-1)).flat().map(({ data }) => data.length)).toEqual([PIXEL.length, large.length, large.length, large.length]);
    expect(JSON.stringify(provider.requests.at(-1))).toContain(`The image ${paths[1]} could not be shown to you.`);
  });

  it.for([
    [new RequestRejected('This model does not take them.'), 'completed'],
    [new Error('429: too many images this minute'), 'failed'],
  ] as const)('asks again without the images only when the model refuses them: %s', async ([error, status], { expect }) => {
    const fake = new FakeProvider();
    const picky: Provider = {
      complete: async (request, signal) => {
        if (imagesIn(request).flat().length) throw error;
        return fake.complete(request, signal);
      },
    };
    const { api, save } = await start(picky);
    const session = await Session.create(api);
    const path = await save('1.png');
    expect((await session.send(naming(path))).lastTurn).toMatchObject({ status });
    expect(JSON.stringify(fake.requests).includes(`The image ${path} could not be shown to you.`)).toBe(status === 'completed');
  });

  it('does not ask again after the user stopped the turn', async ({ expect }) => {
    const { home, save } = await start();
    const attachments = new Attachments(new Workspace(home.workspace));
    const path = await save('1.png');
    const stop = new AbortController();
    let calls = 0;
    const provider: Provider = {
      complete: async () => {
        calls += 1;
        stop.abort();
        throw new RequestRejected('This model does not take them.');
      },
    };
    const messages: ModelRequest['messages'] = [{ role: 'user', content: [{ type: 'text', text: naming(path) }] }];
    await expect(attachments.complete(provider, { system: '', tools: [], allowTools: false, messages }, stop.signal)).rejects.toThrow('does not take them');
    expect(calls).toBe(1);
  });

  it('shortens a conversation that is refused with and without its images', async ({ expect }) => {
    const fake = new FakeProvider();
    let failures: Error[] = [];
    const full: Provider = {
      complete: async (request, signal) => {
        const failure = failures.shift();
        if (failure) throw failure;
        return fake.complete(request, signal);
      },
    };
    const { api, save } = await start(full);
    const session = await Session.create(api);
    await session.send('Hello');
    failures = [new RequestRejected('prompt is too long'), new Error('the connection was lost')];
    expect((await session.send(naming(await save('1.png')))).lastTurn).toMatchObject({ status: 'failed', reason: 'model call failed: prompt is too long' });
    await session.send('And now?');
    expect(JSON.stringify(fake.requests.at(-1))).toContain('Summary of the conversation so far');
  });

  it('tells Gemini about a GIF instead of sending it', async ({ expect }) => {
    const server = await startServer(sse(candidate([{ text: 'ok' }], 'STOP')));
    const provider = new GeminiProvider({ model: 'gemini', baseURL: server.url }, undefined);
    const image = { type: 'image', mediaType: 'image/gif', data: 'R0lGODlh' } as const;
    await provider.complete({ system: '', tools: [], allowTools: false, messages: [{ role: 'user', content: [image] }] }, new AbortController().signal);
    const sent = JSON.stringify(server.received[0]?.body);
    expect(sent).toContain('There is a GIF image here');
    expect(sent).not.toContain('R0lGODlh');
  });
});
