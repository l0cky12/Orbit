import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import { GeminiProvider } from '../src/gemini.js';
import { RequestRejected, type ModelRequest, type Provider } from '../src/provider.js';
import { makeHome, Session, startInProcess } from './helpers.js';
import { candidate, sse, startServer } from './model-server.js';

const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function start(provider: Provider = new FakeProvider()) {
  const home = makeHome();
  const { api } = await startInProcess(home, provider);
  return {
    home,
    api,
    save: async (name: string, data = PIXEL) => (await api.call<{ path: string }>('POST', '/v1/attachments', { name, data })).path,
  };
}

const naming = (path: string, type = 'image/png') => `Attached file: ${path} (${type}, 70 bytes)`;
const imagesIn = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).map((message) => message.content.flatMap((block) => (block.type === 'image' ? [block] : [])));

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

  it('drops the oldest images when there are more than ten', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api, save } = await start(provider);
    const old = await save('old.png', 'AAAA');
    const session = await Session.create(api);
    await session.send(naming(old));
    const paths = await Promise.all(Array.from({ length: 10 }, (_, index) => save(`${index}.png`)));
    await session.send(paths.map((path) => naming(path)).join('\n'));
    expect(imagesIn(provider.requests.at(-1)).map((images) => images.length)).toEqual([0, 0, 10]);
  });

  it.for([new RequestRejected('This model does not take them.'), new Error('Codex stopped with exit code 1: unsupported image')])('asks again without the images when the model refuses them: %s', async (refusal, { expect }) => {
    const fake = new FakeProvider();
    const picky: Provider = {
      complete: async (request, signal) => {
        if (imagesIn(request).flat().length) throw refusal;
        return fake.complete(request, signal);
      },
    };
    const { api, save } = await start(picky);
    const session = await Session.create(api);
    await session.send(naming(await save('1.png')));
    expect(JSON.stringify(fake.requests)).toContain('The attached images could not be shown to you.');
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
