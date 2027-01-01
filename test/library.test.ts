import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { describe, it, vi } from 'vitest';
import { Library, type LibraryFile, type Preview, type Thumbnail } from '../src/library.js';
import { Workspace } from '../src/workspace.js';
import { call, canLinkFiles, makeHome, onFileFinished, Session, startInProcess, type Home } from './helpers.js';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function start(fill: (home: Home) => void = () => {}) {
  const home = makeHome();
  mkdirSync(home.workspace);
  fill(home);
  const { api, daemon } = await startInProcess(home);
  const at = (route: string, path: string) => `/v1/library${route}?path=${encodeURIComponent(path)}`;
  return {
    home,
    api,
    list: () => api.call<{ files: LibraryFile[]; truncated: boolean }>('GET', '/v1/library'),
    preview: (path: string) => api.call<{ file: LibraryFile; preview: Preview }>('GET', at('/preview', path)),
    thumbnail: (path: string) => api.call<Thumbnail>('GET', at('/thumbnail', path)),
    remove: (path: string) => api.call('DELETE', at('', path)),
    raw: (method: string, route: string, headers: Record<string, string> = { authorization: `Bearer ${daemon.token}` }) => fetch(`${daemon.url}${route}`, { method, headers }),
    content: (path: string) => at('/content', path),
  };
}

function fillWithEscapes(home: Home): string {
  const outside = mkdtempSync(join(home.path, 'outside-'));
  writeFileSync(join(outside, 'private.txt'), 'private');
  writeFileSync(home.file('real.txt'), 'real');
  symlinkSync(outside, home.file('linked-dir'), 'junction');
  symlinkSync(join(outside, 'missing'), home.file('dangling'), 'junction');
  if (canLinkFiles) {
    symlinkSync(join(outside, 'private.txt'), home.file('linked-file'));
    symlinkSync('real.txt', home.file('alias'));
  }
  mkdirSync(home.file('folder'));
  return outside;
}

describe.concurrent('the library API', () => {
  it('lists the files in every folder with their type, size and time, newest first', async ({ expect }) => {
    const { list } = await start((home) => {
      mkdirSync(home.file('reports/2026'), { recursive: true });
      writeFileSync(home.file('notes.md'), '# Notes');
      writeFileSync(home.file('reports/2026/sales.CSV'), 'a,b\n');
      writeFileSync(home.file('mystery'), '');
      utimesSync(home.file('notes.md'), 1_000, 1_000);
      utimesSync(home.file('reports/2026/sales.CSV'), 3_000, 3_000);
      utimesSync(home.file('mystery'), 2_000, 2_000);
    });
    expect(await list()).toEqual({
      files: [
        { path: 'reports/2026/sales.CSV', type: 'text/csv', size: 4, modifiedAt: '1970-01-01T00:50:00.000Z' },
        { path: 'mystery', type: 'application/octet-stream', size: 0, modifiedAt: '1970-01-01T00:33:20.000Z' },
        { path: 'notes.md', type: 'text/markdown', size: 7, modifiedAt: '1970-01-01T00:16:40.000Z' },
      ],
      truncated: false,
    });
  });

  it('lists a file that a Bot wrote in a turn', async ({ expect }) => {
    const { api, list } = await start();
    expect((await list()).files).toEqual([]);
    const session = await Session.create(api);
    await session.send(call('write_file', { path: 'made/plan.md', content: 'plan' }));
    await session.approveAll();
    expect((await list()).files.map(({ path }) => path)).toEqual(['made/plan.md']);
  });

  it('leaves out links, hidden files and installed packages', async ({ expect }) => {
    const { list } = await start((home) => {
      fillWithEscapes(home);
      mkdirSync(home.file('.git'));
      mkdirSync(home.file('node_modules'));
      for (const name of ['.env', '.git/config', 'node_modules/index.js']) writeFileSync(home.file(name), 'x');
    });
    expect((await list()).files.map(({ path }) => path)).toEqual(['real.txt']);
  });

  it('previews text and images', async ({ expect }) => {
    const { preview } = await start((home) => {
      writeFileSync(home.file('été.txt'), 'Bonjour, été');
      writeFileSync(home.file('dot.png'), PIXEL);
    });
    expect(await preview('été.txt')).toMatchObject({ file: { path: 'été.txt', type: 'text/plain' }, preview: { kind: 'text', text: 'Bonjour, été', truncated: false } });
    expect(await preview('dot.png')).toMatchObject({ file: { type: 'image/png' }, preview: { kind: 'image', data: PIXEL.toString('base64') } });
  });

  const protocols = spawnSync('ffmpeg', ['-hide_banner', '-protocols'], { encoding: 'utf8', timeout: 4_000 }).stdout;
  it.skipIf(!protocols?.match(/^  fd$/m))('returns a JPEG and the duration for a video with a trailing index', async ({ expect }) => {
    const { thumbnail } = await start((home) => {
      execFileSync('ffmpeg', [
        '-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=144x90:r=1:d=2', '-c:v', 'mpeg4', home.file('my clip.MP4'),
      ]);
    });
    const result = await thumbnail('my clip.MP4');
    expect(result.duration).toBe(2);
    const jpeg = Buffer.from(result.data ?? '', 'base64');
    expect([...jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect([...jpeg.subarray(-2)]).toEqual([0xff, 0xd9]);
  });

  it('leaves unsupported and damaged files without a video thumbnail', async ({ expect }) => {
    const { thumbnail } = await start((home) => {
      writeFileSync(home.file('text.txt'), 'plain text');
      writeFileSync(home.file('damaged.mov'), 'not a video');
    });
    for (const name of ['text.txt', 'damaged.mov']) expect(await thumbnail(name)).toEqual({ data: null, duration: null });
    await expect(thumbnail('gone.mp4')).rejects.toThrow('there is no file gone.mp4');
  });

  it('bounds a preview and says why there is none', async ({ expect }) => {
    const { preview } = await start((home) => {
      writeFileSync(home.file('long.txt'), `x${'é'.repeat(200_000)}`);
      writeFileSync(home.file('data.bin'), Buffer.from([1, 0, 2]));
      writeFileSync(home.file('latin.txt'), Buffer.from([0x63, 0xe9, 0x21]));
      writeFileSync(home.file('huge.png'), PIXEL);
      truncateSync(home.file('huge.png'), 8_388_609);
    });
    expect((await preview('long.txt')).preview).toEqual({ kind: 'text', text: `x${'é'.repeat(131_071)}`, truncated: true });
    for (const name of ['data.bin', 'latin.txt']) expect((await preview(name)).preview, name).toEqual({ kind: 'none', reason: 'not_supported' });
    expect((await preview('huge.png')).preview).toEqual({ kind: 'none', reason: 'too_large' });
  });

  it('sends raw image previews only when requested and within the same size limit', async ({ expect }) => {
    const { raw, preview } = await start((home) => {
      writeFileSync(home.file('été.png'), PIXEL);
      writeFileSync(home.file('big.png'), Buffer.alloc(8_388_609));
      writeFileSync(home.file('plain.txt'), 'hello');
    });
    const image = (path: string) => raw('GET', '/v1/library/preview?image=binary&path=' + encodeURIComponent(path));
    const result = await image('été.png');
    expect(result.headers.get('content-type')).toBe('application/octet-stream');
    const { file } = await preview('été.png');
    const expected = Buffer.concat([Buffer.from(JSON.stringify(file) + '\n'), PIXEL]);
    expect(result.headers.get('content-length')).toBe(String(expected.length));
    expect(Buffer.from(await result.arrayBuffer())).toEqual(expected);
    expect(await (await image('big.png')).json()).toMatchObject({ preview: { kind: 'none', reason: 'too_large' } });
    expect(await (await image('plain.txt')).json()).toEqual(await preview('plain.txt'));
    expect((await image('../token')).status).toBe(400);
  });

  it('sends the whole content of a file that is too large to preview', async ({ expect }) => {
    const big = Buffer.alloc(20_000_000, 'skydocked');
    const { raw, content } = await start((home) => {
      writeFileSync(home.file('big.bin'), big);
      writeFileSync(home.file('empty.txt'), '');
    });
    const response = await raw('GET', content('big.bin'));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(Buffer.from(await response.arrayBuffer()).equals(big)).toBe(true);
    expect(response.headers.get('content-length')).toBe('20000000');
    expect(await (await raw('GET', content('empty.txt'))).text()).toBe('');
  });

  it('fails the transfer of a file that is cut short, and leaves out what is added meanwhile', async ({ expect }) => {
    const { home, raw, content } = await start((home) => {
      for (const name of ['cut.log', 'grown.log']) writeFileSync(home.file(name), Buffer.alloc(60_000_000, name));
    });
    const cut = await raw('GET', content('cut.log'));
    truncateSync(home.file('cut.log'), 10);
    await expect(cut.arrayBuffer()).rejects.toThrow();
    const grown = await raw('GET', content('grown.log'));
    appendFileSync(home.file('grown.log'), 'more');
    expect((await grown.arrayBuffer()).byteLength).toBe(60_000_000);
  });

  it('lists and previews files with extreme modification times', async ({ expect }) => {
    const { list, preview } = await start((home) => {
      for (const name of ['far.txt', 'near.txt']) writeFileSync(home.file(name), name);
      if (process.platform === 'win32') utimesSync(home.file('far.txt'), 1_000, 0xffff_ffff);
      else execFileSync('touch', ['-d', '@9000000000000', home.file('far.txt')]);
    });
    expect((await list()).files.map(({ path }) => path).toSorted()).toEqual(['far.txt', 'near.txt']);
    const far = await preview('far.txt');
    expect(far.preview).toMatchObject({ text: 'far.txt' });
    if (process.platform === 'win32') expect(far.file.modifiedAt).toBe('2106-02-07T06:28:15.000Z');
  });

  it('gives a file the same time in the list and in its preview', async ({ expect }) => {
    const names = ['down.txt', 'up.txt'];
    const { list, preview } = await start((home) => {
      for (const [index, name] of names.entries()) {
        writeFileSync(home.file(name), name);
        utimesSync(home.file(name), 1_700_000_000, index === 0 ? 1_700_000_000.1232 : 1_700_000_000.1238);
      }
    });
    const listed = new Map((await list()).files.map(({ path, modifiedAt }) => [path, modifiedAt]));
    for (const name of names) expect((await preview(name)).file.modifiedAt, name).toBe(listed.get(name));
  });

  it('leaves out a name that cannot round-trip through Unicode', async ({ expect }) => {
    const { list } = await start((home) => {
      writeFileSync(home.file('plain.txt'), 'plain');
      const bad = process.platform === 'win32' ? home.file('bad\ud800') : Buffer.concat([Buffer.from(home.file('bad')), Buffer.from([0xff])]);
      writeFileSync(bad, 'bad');
    });
    expect((await list()).files.map(({ path }) => path)).toEqual(['plain.txt']);
  });

  it('does not delete what is not a regular file', async ({ expect }) => {
    const { home, remove } = await start((home) => {
      if (process.platform === 'win32') mkdirSync(home.file('special'));
      else execFileSync('mkfifo', [home.file('special')]);
    });
    await expect(remove('special')).rejects.toThrow('special is not a regular file');
    expect(existsSync(home.file('special'))).toBe(true);
  });

  it('deletes one file and nothing else', async ({ expect }) => {
    const { home, list, remove } = await start((home) => {
      writeFileSync(home.file('keep.txt'), 'keep');
      writeFileSync(home.file('drop.txt'), 'drop');
    });
    expect(await remove('drop.txt')).toEqual({ removed: true });
    expect(home.read('drop.txt')).toBeNull();
    expect((await list()).files.map(({ path }) => path)).toEqual(['keep.txt']);
    await expect(remove('drop.txt')).rejects.toThrow('there is no file drop.txt');
  });

  it('refuses every path that leaves the workspace, goes through a link or is a folder', async ({ expect }) => {
    let outside = '';
    const { home, preview, thumbnail, remove, raw, content } = await start((home) => {
      outside = fillWithEscapes(home);
    });
    const refused = ['../config.json', join(home.path, 'token'), 'folder/../../token', 'linked-dir/private.txt', 'dangling', ...(canLinkFiles ? ['linked-file', 'alias'] : []), 'folder', '.', 'a\0b'];
    for (const path of refused) {
      const reason = /outside the workspace|symbolic link|not a regular file|illegal operation|not permitted|null bytes/;
      await expect(preview(path), path).rejects.toThrow(reason);
      await expect(thumbnail(path), path).rejects.toThrow(reason);
      await expect(remove(path), path).rejects.toThrow(reason);
      expect((await raw('GET', content(path))).status, path).toBe(400);
    }
    expect(readFileSync(join(outside, 'private.txt'), 'utf8')).toBe('private');
    expect(home.read('real.txt')).toBe('real');
    expect(existsSync(home.file('folder'))).toBe(true);
    for (const path of ['missing.txt', 'real.txt/inside', 'no/such/folder.txt']) expect((await raw('GET', content(path))).status, path).toBe(404);
  });

  it('needs the token, and a path where one is due', async ({ expect }) => {
    const { home, raw, content } = await start((home) => writeFileSync(home.file('a.txt'), 'a'));
    const routes = [
      ['GET', '/v1/library'],
      ['GET', '/v1/library/preview?path=a.txt'],
      ['GET', '/v1/library/thumbnail?path=a.txt'],
      ['GET', content('a.txt')],
      ['DELETE', '/v1/library?path=a.txt'],
    ] as const;
    for (const [method, route] of routes) {
      expect((await raw(method, route, {})).status, route).toBe(401);
      expect((await raw(method, route, { authorization: 'Bearer wrong' })).status, route).toBe(401);
    }
    expect(home.read('a.txt')).toBe('a');
    for (const [method, route] of [['GET', '/v1/library/preview'], ['GET', '/v1/library/thumbnail'], ['GET', '/v1/library/content?path='], ['DELETE', '/v1/library']] as const) {
      expect((await raw(method, route)).status, route).toBe(400);
    }
  });
});

describe('concurrent library listings', () => {
  function setup(name: string) {
    const home = makeHome();
    mkdirSync(home.workspace);
    writeFileSync(home.file(name), 'visible');
    writeFileSync(home.file('.env'), 'private');
    const workspace = new Workspace(home.workspace);
    return { home, workspace, library: new Library(workspace) };
  }

  it('walks once for simultaneous readers and keeps workspaces separate', async ({ expect }) => {
    const { library, workspace } = setup('one.txt');
    const other = setup('two.txt');
    const walk = vi.spyOn(workspace, 'files');
    const pending = library.list();
    await setImmediate();
    const [first, second, separate] = await Promise.all([pending, library.list(), other.library.list()]);
    expect(walk).toHaveBeenCalledTimes(1);
    expect(first).toMatchObject({ files: [{ path: 'one.txt' }], truncated: false });
    expect(second).toEqual(first);
    first.files[0]!.path = 'renamed.txt';
    expect(second.files[0]!.path).toBe('one.txt');
    expect(separate.files.map((file) => file.path)).toEqual(['two.txt']);
  });

  it('refreshes after a delete even while a previous walk is returning its files', async ({ expect }) => {
    const { library, workspace, home } = setup('old.txt');
    const walk = workspace.files.bind(workspace);
    let refresh: ReturnType<Library['list']> | undefined;
    vi.spyOn(workspace, 'files').mockImplementationOnce(async (limits, hidden) => {
      const before = await walk(limits, hidden);
      await library.remove('old.txt');
      writeFileSync(home.file('new.txt'), 'new');
      refresh = library.list();
      return before;
    });
    expect((await library.list()).files.map((file) => file.path)).toEqual(['old.txt']);
    expect(await refresh).toMatchObject({ files: [{ path: 'new.txt' }] });
  });

  it('rejects every reader of a failed walk and retries on the next request', async ({ expect }) => {
    const { library, workspace } = setup('retry.txt');
    const error = new Error('walk failed');
    vi.spyOn(workspace, 'files').mockRejectedValueOnce(error);
    const results = await Promise.allSettled([library.list(), library.list()]);
    expect(results).toEqual([{ status: 'rejected', reason: error }, { status: 'rejected', reason: error }]);
    expect((await library.list()).files.map((file) => file.path)).toEqual(['retry.txt']);
  });
});

describe('the workspace file walk', () => {
  it('stops at its limits and says so', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.file('deep'), { recursive: true });
    for (const name of ['a', 'b', 'deep/c', 'deep/d']) writeFileSync(home.file(name), name);
    const workspace = new Workspace(home.workspace);
    const walk = (entries: number, depth: number, isHidden: (name: string) => boolean = () => false) => workspace.files({ entries, depth }, isHidden);
    expect(await walk(5, 2)).toMatchObject({ truncated: false, files: { length: 4 } });
    expect(await walk(4, 2)).toMatchObject({ truncated: true, files: { length: 3 } });
    expect(await walk(5, 1)).toMatchObject({ truncated: true, files: { length: 2 } });
    expect(await walk(2, 2, () => true)).toEqual({ truncated: true, files: [] });
  });

  it('keeps listing when a subfolder disappears before the walk reaches it', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.file('gone'), { recursive: true });
    writeFileSync(home.file('keep.txt'), 'keep');
    const workspace = new Workspace(home.workspace);
    const result = await workspace.files({ entries: 10, depth: 2 }, (name) => {
      if (name === 'gone') rmdirSync(home.file(name));
      return false;
    });
    expect(existsSync(home.file('gone'))).toBe(false);
    expect(result).toMatchObject({ truncated: false, files: [{ path: 'keep.txt' }] });
  });

  it('keeps directory order through a partial batch and skips vanished files and replacement links', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.workspace);
    for (let i = 0; i < 20; i++) writeFileSync(home.file(String(i)), String(i));
    const workspace = new Workspace(home.workspace);
    const seen: string[] = [];
    const result = await workspace.files({ entries: 15, depth: 1 }, (name) => {
      seen.push(name);
      if (seen.length === 2 || seen.length === 5) unlinkSync(home.file(name));
      if (seen.length === 5) {
        if (process.platform === 'win32') symlinkSync(home.path, home.file(name), 'junction');
        else symlinkSync(home.file(seen[0]!), home.file(name));
      }
      return seen.length === 7;
    });
    expect(seen).toHaveLength(15);
    expect(result.truncated).toBe(true);
    expect(result.files.map((file) => file.path)).toEqual(seen.filter((_, i) => ![1, 4, 6].includes(i)));
  });

  it('never lists a file from outside while a folder is swapped for a link', async ({ expect }) => {
    const home = makeHome();
    mkdirSync(home.file('dir'), { recursive: true });
    writeFileSync(home.file('dir/inside.txt'), 'inside');
    const outside = mkdtempSync(join(home.path, 'outside-'));
    writeFileSync(join(outside, 'private.txt'), 'private');
    const swap = `
      const { renameSync, symlinkSync, unlinkSync } = require('node:fs');
      const [dir, outside] = process.argv.slice(1);
      for (;;) { renameSync(dir, dir + '-kept'); symlinkSync(outside, dir, 'junction'); unlinkSync(dir); renameSync(dir + '-kept', dir); }
    `;
    const swapper = spawn(process.execPath, ['-e', swap, home.file('dir'), outside]);
    onFileFinished(async () => void swapper.kill('SIGKILL'));
    const workspace = new Workspace(home.workspace);
    const listed = new Set<string>();
    const until = Date.now() + 1_500;
    while (Date.now() < until) for (const { path } of (await workspace.files({ entries: 100, depth: 2 }, () => false)).files) listed.add(path);
    swapper.kill('SIGKILL');
    expect([...listed].filter((path) => path.endsWith('private.txt'))).toEqual([]);
    expect([...listed].some((path) => path.endsWith('inside.txt'))).toBe(true);
  });
});
