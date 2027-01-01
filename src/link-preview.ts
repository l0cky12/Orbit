import { promises as dns, type LookupAddress } from 'node:dns';
import { request as httpGet, type IncomingMessage } from 'node:http';
import { request as httpsGet } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

export type LinkPreview = { url: string; domain: string; title: string; description: string };
type Refusal =
  | 'not_http'
  | 'credentials'
  | 'blocked_address'
  | 'too_many_redirects'
  | 'bad_status'
  | 'not_html'
  | 'compressed'
  | 'too_large'
  | 'timeout'
  | 'unreachable'
  | 'no_title';
export type PreviewAnswer = { url: string; preview: LinkPreview } | { url: string; preview: null; reason: Refusal };

type Resolve = (hostname: string) => Promise<LookupAddress[]>;
export type PreviewOptions = {
  isAllowed?: (address: string) => boolean;
  resolve?: Resolve;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  cacheMs?: number;
};

const MAX_URL_LENGTH = 2_048;
const MAX_TITLE = 160;
const MAX_DESCRIPTION = 300;
const MAX_CACHED = 256;

const subnets = (type: 'ipv4' | 'ipv6', ...cidrs: string[]) => {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [network = '', prefix] = cidr.split('/');
    list.addSubnet(network, Number(prefix), type);
  }
  return list;
};

const NOT_PUBLIC_V4 = subnets(
  'ipv4',
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
);
const GLOBAL_V6 = subnets('ipv6', '2000::/3');
const NOT_PUBLIC_V6 = subnets('ipv6', '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20');

/** IPv6 outside 2000::/3 is refused whole, which covers loopback, unique-local, link-local, multicast and IPv4-mapped addresses. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !NOT_PUBLIC_V4.check(address, 'ipv4');
    case 6:
      return GLOBAL_V6.check(address, 'ipv6') && !NOT_PUBLIC_V6.check(address, 'ipv6');
    default:
      return false;
  }
}

class Refused extends Error {
  readonly reason: Refusal;
  constructor(reason: Refusal) {
    super(`the link preview was refused: ${reason}`);
    this.reason = reason;
  }
}

export const systemResolve: Resolve = (hostname) => dns.lookup(hostname, { all: true, verbatim: true });

/* Node connects to the address this returns, so a name cannot pass the check and then resolve to another address. */
export function guardedLookup(resolve: Resolve, isAllowed: (address: string) => boolean): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (addresses) => {
        const wanted = addresses.filter(({ family }) => !options.family || family === options.family);
        const [first] = wanted;
        if (!first || !wanted.every(({ address }) => isAllowed(address))) callback(new Refused('blocked_address'), '', 0);
        else if (options.all) callback(null, wanted);
        else callback(null, first.address, first.family);
      },
      (error: NodeJS.ErrnoException) => callback(error, '', 0),
    );
  };
}

function refusalOf(url: URL, isAllowed: (address: string) => boolean): Refusal | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'not_http';
  if (url.username || url.password) return 'credentials';
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isAllowed(host)) return 'blocked_address';
  return null;
}

function open(url: URL, lookup: LookupFunction, signal: AbortSignal): Promise<IncomingMessage> {
  const get = url.protocol === 'https:' ? httpsGet : httpGet;
  return new Promise((resolve, reject) => {
    const request = get(url, {
      lookup,
      signal,
      agent: false,
      headers: { accept: 'text/html,application/xhtml+xml', 'accept-encoding': 'identity', 'user-agent': 'Mozilla/5.0 (compatible; SkydockedLinkPreview/1.0)' },
    });
    request.once('response', resolve);
    request.once('error', reject);
    request.end();
  });
}

async function readHead(response: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > maxBytes) throw new Refused('too_large');
    chunks.push(chunk);
    if (/<\/head\s*>|<body[\s>]/i.test(chunk.toString('latin1'))) break;
  }
  response.destroy();
  return Buffer.concat(chunks);
}

function decode(body: Buffer, contentType: string): string {
  const declared = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^<>]+charset=["']?([\w-]+)/i.exec(body.toString('latin1', 0, 1_024))?.[1];
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

type Page = { url: URL; html: string };

async function fetchPage(start: URL, options: Required<PreviewOptions>, signal: AbortSignal): Promise<Page> {
  const lookup = guardedLookup(options.resolve, options.isAllowed);
  let url = start;
  for (let hops = 0; ; hops++) {
    const refused = refusalOf(url, options.isAllowed);
    if (refused) throw new Refused(refused);
    const response = await open(url, lookup, signal);
    const status = response.statusCode ?? 0;
    const { location, 'content-type': type = '', 'content-encoding': encoding = 'identity' } = response.headers;
    if (status >= 300 && status < 400 && location) {
      response.destroy();
      if (hops >= options.maxRedirects) throw new Refused('too_many_redirects');
      url = new URL(location, url);
      continue;
    }
    const unread: Refusal | null =
      status < 200 || status >= 300 ? 'bad_status'
      : !/^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(type) ? 'not_html'
      : encoding.toLowerCase() !== 'identity' ? 'compressed'
      : null;
    if (unread) {
      response.destroy();
      throw new Refused(unread);
    }
    return { url, html: decode(await readHead(response, options.maxBytes), type) };
  }
}

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    if (!name.startsWith('#')) return NAMED[name.toLowerCase()] ?? whole;
    const code = name[1] === 'x' || name[1] === 'X' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '' : String.fromCodePoint(code);
  });
}

const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

function plain(text: string | undefined, max: number): string {
  const clean = decodeEntities((text ?? '').replace(/<[^<>]*>/g, ' ')).replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, name = '', ...values] of tag.matchAll(/(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    found[name.toLowerCase()] ??= values.find((value) => value !== undefined) ?? '';
  }
  return found;
}

function* metaTags(html: string): Generator<string> {
  const opening = /<meta\b/gi;
  for (let found = opening.exec(html); found; found = opening.exec(html)) {
    let quote = '';
    let at = found.index + found[0].length;
    for (; at < html.length && (quote || html[at] !== '>'); at++) {
      if (html[at] === quote) quote = '';
      else if (!quote && (html[at] === '"' || html[at] === "'")) quote = html[at] ?? '';
    }
    if (at >= html.length) return;
    yield html.slice(found.index, at + 1);
    opening.lastIndex = at + 1;
  }
}

function titleOf(html: string): string | undefined {
  const opened = /<title\b[^<>]*>/i.exec(html);
  if (!opened) return undefined;
  const rest = html.slice(opened.index + opened[0].length);
  const end = rest.search(/<\/title\s*>/i);
  return end < 0 ? undefined : rest.slice(0, end);
}

function readMetadata(html: string): { title: string; description: string } {
  const meta = new Map<string, string>();
  for (const tag of metaTags(html)) {
    const { property, name, content } = attributes(tag);
    const key = (property ?? name ?? '').toLowerCase();
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
  }
  const title = titleOf(html);
  const first = (max: number, ...candidates: (string | undefined)[]) => candidates.map((text) => plain(text, max)).find(Boolean) ?? '';
  return {
    title: first(MAX_TITLE, meta.get('og:title'), meta.get('twitter:title'), title),
    description: first(MAX_DESCRIPTION, meta.get('og:description'), meta.get('twitter:description'), meta.get('description')),
  };
}

const domainOf = (url: URL) => url.hostname.replace(/^www\./, '');

export class LinkPreviews {
  private readonly options: Required<PreviewOptions>;
  private readonly cache = new Map<string, { expires: number; answer: Promise<PreviewAnswer> }>();

  constructor(options: PreviewOptions = {}) {
    this.options = {
      isAllowed: isPublicAddress,
      resolve: systemResolve,
      timeoutMs: 5_000,
      maxBytes: 1_048_576,
      maxRedirects: 3,
      cacheMs: 30 * 60_000,
      ...options,
    };
  }

  preview(raw: string): Promise<PreviewAnswer> {
    const url = URL.parse(raw.slice(0, MAX_URL_LENGTH + 1));
    if (!url || raw.length > MAX_URL_LENGTH) return Promise.resolve({ url: raw.slice(0, MAX_URL_LENGTH), preview: null, reason: 'not_http' });
    url.hash = '';
    const key = url.href;
    const now = Date.now();
    const cached = this.cache.get(key);
    if (cached && cached.expires > now) return cached.answer;
    this.cache.delete(key);
    if (this.cache.size >= MAX_CACHED) this.cache.delete(this.cache.keys().next().value ?? '');
    const answer = this.load(url);
    this.cache.set(key, { expires: now + this.options.cacheMs, answer });
    return answer;
  }

  private async load(url: URL): Promise<PreviewAnswer> {
    const signal = AbortSignal.timeout(this.options.timeoutMs);
    try {
      const page = await fetchPage(url, this.options, signal);
      const { title, description } = readMetadata(page.html);
      if (!title) return { url: url.href, preview: null, reason: 'no_title' };
      return { url: url.href, preview: { url: page.url.href, domain: domainOf(page.url), title, description } };
    } catch (error) {
      const reason = error instanceof Refused ? error.reason : signal.aborted ? 'timeout' : 'unreachable';
      return { url: url.href, preview: null, reason };
    }
  }
}
