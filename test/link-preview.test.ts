import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'vitest';
import { isPublicAddress, LinkPreviews, type PreviewOptions } from '../src/link-preview.js';
import { makeHome, onFileFinished, startInProcess } from './helpers.js';

type Handler = (response: ServerResponse, path: string) => void;

async function serve(routes: Record<string, Handler>) {
  const seen: { path: string; headers: IncomingHttpHeaders }[] = [];
  const server = createServer((request, response) => {
    const path = request.url ?? '/';
    seen.push({ path, headers: request.headers });
    (routes[path] ?? ((answer) => answer.writeHead(404).end()))(response, path);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const html = (body: string, headers: Record<string, string> = {}): Handler => (response) =>
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
const redirect = (location: string): Handler => (response) => response.writeHead(302, { location, 'set-cookie': 'session=secret' }).end();
const PAGE = '<html><head><title>Fallback</title><meta property="og:title" content="Skydocked &amp; friends"><meta name="description" content="A desktop agent."></head><body>Hi</body></html>';

const onlyTheTestServer: PreviewOptions = { isAllowed: (address) => address === '127.0.0.1' };

describe.concurrent('link previews', () => {
  it('reads the title, domain and description of a page', async ({ expect }) => {
    const { url } = await serve({ '/page': html(PAGE) });
    expect(await new LinkPreviews(onlyTheTestServer).preview(`${url}/page#part`)).toEqual({
      url: `${url}/page`,
      preview: { url: `${url}/page`, domain: '127.0.0.1', title: 'Skydocked & friends', description: 'A desktop agent.' },
    });
  });

  it('strips control characters and tags, decodes entities and shortens long text', async ({ expect }) => {
    const description = `${'word '.repeat(100)}end`;
    const { url } = await serve({
      '/': html(`<head><title>\u0007Bold <b>move</b>\u202e&#x1F680;&#0;\n  done</title><meta content='${description}' name='description'></head>`),
    });
    const answer = await new LinkPreviews(onlyTheTestServer).preview(`${url}/`);
    expect(answer.preview?.title).toBe('Bold move 🚀 done');
    expect(answer.preview?.description).toHaveLength(300);
    expect(answer.preview?.description.endsWith('…')).toBe(true);
  });

  it('says why a page without a title has no preview', async ({ expect }) => {
    const { url } = await serve({ '/': html('<head><meta name="description" content="No title"></head>') });
    expect(await new LinkPreviews(onlyTheTestServer).preview(`${url}/`)).toEqual({ url: `${url}/`, preview: null, reason: 'no_title' });
  });

  it('tells public addresses from private, loopback, link-local, unique-local, multicast and unspecified ones', ({ expect }) => {
    const refused = [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '2001:db8::1', '2002:7f00:1::1', 'not an address',
    ];
    expect(refused.filter(isPublicAddress)).toEqual([]);
    expect(['93.184.215.14', '8.8.8.8', '2606:4700::6810:84e5', '2a00:1450:4001::200e'].every(isPublicAddress)).toBe(true);
  });

  it('refuses private and loopback addresses without connecting', async ({ expect }) => {
    const { url, seen } = await serve({ '/': html(PAGE) });
    const port = new URL(url).port;
    const previews = new LinkPreviews();
    for (const host of ['127.0.0.1', '[::1]', '10.0.0.1', '169.254.169.254', '[fe80::1]', '[fc00::1]', '224.0.0.1', '0.0.0.0', '[::ffff:127.0.0.1]', '[::]', '0x7f.1']) {
      expect((await previews.preview(`http://${host}:${port}/`)).preview, host).toBeNull();
      expect(await previews.preview(`http://${host}:${port}/`), host).toMatchObject({ reason: 'blocked_address' });
    }
    expect(seen).toEqual([]);
  });

  it('refuses localhost and any name that resolves to a private address', async ({ expect }) => {
    const { url, seen } = await serve({ '/': html(PAGE) });
    const port = new URL(url).port;
    expect(await new LinkPreviews().preview(`http://localhost:${port}/`)).toMatchObject({ preview: null, reason: 'blocked_address' });
    const mixed = new LinkPreviews({ resolve: async () => [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.5', family: 4 }] });
    expect(await mixed.preview('http://rebound.example/')).toMatchObject({ preview: null, reason: 'blocked_address' });
    expect(seen).toEqual([]);
  });

  it('refuses a redirect to a private address', async ({ expect }) => {
    const { url, seen } = await serve({ '/ip': redirect('http://169.254.169.254/latest/meta-data'), '/name': redirect('http://inside.example/') });
    const previews = new LinkPreviews({ ...onlyTheTestServer, resolve: async (name) => [{ address: name === 'inside.example' ? '192.168.1.1' : '127.0.0.1', family: 4 }] });
    expect(await previews.preview(`${url}/ip`)).toEqual({ url: `${url}/ip`, preview: null, reason: 'blocked_address' });
    expect(await previews.preview(`${url}/name`)).toEqual({ url: `${url}/name`, preview: null, reason: 'blocked_address' });
    expect(seen.map(({ path }) => path)).toEqual(['/ip', '/name']);
  });

  it('follows a few redirects, then stops', async ({ expect }) => {
    const { url, seen } = await serve({ '/a': redirect('/b'), '/b': redirect('/page'), '/page': html(PAGE), '/loop': redirect('/loop') });
    const previews = new LinkPreviews(onlyTheTestServer);
    expect((await previews.preview(`${url}/a`)).preview).toMatchObject({ url: `${url}/page`, title: 'Skydocked & friends' });
    expect(await previews.preview(`${url}/loop`)).toMatchObject({ preview: null, reason: 'too_many_redirects' });
    expect(seen.filter(({ path }) => path === '/loop')).toHaveLength(4);
  });

  it('refuses every scheme but http and https, and addresses with credentials', async ({ expect }) => {
    const previews = new LinkPreviews(onlyTheTestServer);
    for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'javascript:alert(1)', 'data:text/html,<title>x</title>', 'not a url']) {
      expect(await previews.preview(url), url).toMatchObject({ preview: null, reason: 'not_http' });
    }
    const { url } = await serve({ '/': html(PAGE) });
    expect(await previews.preview(url.replace('http://', 'http://me:secret@'))).toMatchObject({ preview: null, reason: 'credentials' });
  });

  it('sends no cookies or credentials, also after a redirect that sets a cookie', async ({ expect }) => {
    const { url, seen } = await serve({ '/start': redirect('/page'), '/page': html(PAGE) });
    await new LinkPreviews(onlyTheTestServer).preview(`${url}/start`);
    expect(seen).toHaveLength(2);
    for (const { headers } of seen) {
      expect(Object.keys(headers).filter((name) => ['cookie', 'authorization', 'proxy-authorization'].includes(name))).toEqual([]);
    }
  });

  it('refuses a body larger than the limit', async ({ expect }) => {
    const { url } = await serve({
      '/': (response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<html><head><title>Big</title>${' '.repeat(200_000)}`);
      },
    });
    expect(await new LinkPreviews({ ...onlyTheTestServer, maxBytes: 65_536 }).preview(`${url}/`)).toMatchObject({ preview: null, reason: 'too_large' });
  });

  it('reads only up to the end of the head of a large page', async ({ expect }) => {
    const { url } = await serve({ '/': html(`<head><title>Early</title></head><body>${'x'.repeat(200_000)}</body>`) });
    expect((await new LinkPreviews({ ...onlyTheTestServer, maxBytes: 65_536 }).preview(`${url}/`)).preview?.title).toBe('Early');
  });

  it('reads a hostile page of nearly the size limit without stalling', async ({ expect }) => {
    const size = 900_000;
    const pages: Record<string, string> = {
      '/metas': `<html><head>${'<meta a'.repeat(size / 7)}`,
      '/brackets': `<head><meta property="og:title" content="${'<'.repeat(size)}">`,
      '/titles': `<head>${'<title>'.repeat(size / 7)}`,
      '/charsets': `<head>${'<meta charset'.repeat(size / 13)}`,
      '/attribute': `<head><meta ${'a'.repeat(size)}>`,
    };
    const { url } = await serve(Object.fromEntries(Object.entries(pages).map(([path, body]) => [path, html(body, { 'content-type': 'text/html' })])));
    const previews = new LinkPreviews(onlyTheTestServer);
    for (const path of Object.keys(pages)) {
      const started = performance.now();
      await previews.preview(`${url}${path}`);
      expect(performance.now() - started, path).toBeLessThan(10_000);
    }
  });

  it('gives up on a server that does not answer in time', async ({ expect }) => {
    const { url } = await serve({
      '/silent': () => {},
      '/stalled': (response) => response.writeHead(200, { 'content-type': 'text/html' }).write('<head><title>Half'),
    });
    const previews = new LinkPreviews({ ...onlyTheTestServer, timeoutMs: 300 });
    expect(await previews.preview(`${url}/silent`)).toMatchObject({ preview: null, reason: 'timeout' });
    expect(await previews.preview(`${url}/stalled`)).toMatchObject({ preview: null, reason: 'timeout' });
  });

  it('parses only HTML that is not compressed and was found', async ({ expect }) => {
    const { url } = await serve({
      '/json': html('{"title":"x"}', { 'content-type': 'application/json' }),
      '/zipped': html(PAGE, { 'content-encoding': 'gzip' }),
      '/missing': (response) => response.writeHead(404, { 'content-type': 'text/html' }).end(PAGE),
    });
    const previews = new LinkPreviews(onlyTheTestServer);
    expect(await previews.preview(`${url}/json`)).toMatchObject({ reason: 'not_html' });
    expect(await previews.preview(`${url}/zipped`)).toMatchObject({ reason: 'compressed' });
    expect(await previews.preview(`${url}/missing`)).toMatchObject({ reason: 'bad_status' });
  });

  it('keeps an answer for a while and asks again after that', async ({ expect }) => {
    const { url, seen } = await serve({ '/': html(PAGE) });
    const cached = new LinkPreviews(onlyTheTestServer);
    await Promise.all([cached.preview(`${url}/`), cached.preview(`${url}/#again`)]);
    await cached.preview(`${url}/`);
    expect(seen).toHaveLength(1);
    const expiring = new LinkPreviews({ ...onlyTheTestServer, cacheMs: 0 });
    await expiring.preview(`${url}/`);
    await expiring.preview(`${url}/`);
    expect(seen).toHaveLength(3);
  });

  it('answers on GET /v1/link-preview and refuses the daemon host itself', async ({ expect }) => {
    const { daemon, api } = await startInProcess(makeHome());
    const answer = await api.call('GET', `/v1/link-preview?url=${encodeURIComponent(`${daemon.url}/v1/health`)}`);
    expect(answer).toEqual({ url: `${daemon.url}/v1/health`, preview: null, reason: 'blocked_address' });
    expect(await api.call('GET', '/v1/link-preview')).toEqual({ url: '', preview: null, reason: 'not_http' });
  });
});
