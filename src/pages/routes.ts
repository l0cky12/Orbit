import type { Server } from 'node:http';
import { z } from 'zod';
import { addOpenHandler, addRoutes, HttpError, ok, param, urlOf, type Route } from '../http.js';
import type { PageRenderer } from './render.js';
import { answerShare, sharePath } from './share.js';
import { PageError, type PageStore } from './store.js';

type PageDeps = { pages: PageStore; renderer: PageRenderer; findRelay: () => Promise<string | null> };

const Version = z.coerce.number().int().positive().optional();
const View = z.object({ version: Version, theme: z.enum(['light', 'dark', 'auto']).default('auto') });
const Export = z.object({ version: Version, format: z.enum(['markdown', 'html']) });

const fileName = (title: string, version: number, extension: string) => {
  const words = title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `${[...words].slice(0, 60).join('') || 'page'}-v${version}.${extension}`;
};

function routes({ pages, renderer, findRelay }: PageDeps, localUrl: () => string): Route[] {
  const query = (url: URL) => Object.fromEntries(url.searchParams);
  const shareOf = async (id: string) => {
    const token = pages.sharedAs(id);
    if (token === null) return null;
    const relay = await findRelay();
    const path = sharePath(token);
    return { path, url: localUrl() + path, tailscaleUrl: relay === null ? null : relay + path };
  };
  return [
    ['GET', '/v1/pages', () => ok({ pages: pages.list() })],
    [
      'GET',
      '/v1/pages/:id',
      async (request) => {
        const id = param(request, 'id');
        const { version, theme } = View.parse(query(request.url));
        const page = pages.get(id, version);
        const revisions = pages.revisions(id);
        const [html, share] = await Promise.all([renderer.html(page, theme), shareOf(id)]);
        return ok({ id, version: page.version, title: page.title, updatedAt: page.updatedAt, latest: revisions[0]?.version, html, revisions, share });
      },
    ],
    [
      'GET',
      '/v1/pages/:id/export',
      async (request) => {
        const id = param(request, 'id');
        const { version, format } = Export.parse(query(request.url));
        const page = pages.get(id, version);
        return format === 'html'
          ? ok({ name: fileName(page.title, page.version, 'html'), type: 'text/html', text: await renderer.html(page) })
          : ok({ name: fileName(page.title, page.version, 'md'), type: 'text/markdown', text: renderer.markdown(page) });
      },
    ],
    [
      'PUT',
      '/v1/pages/:id/share',
      async (request) => {
        const id = param(request, 'id');
        pages.share(id);
        return ok({ share: await shareOf(id) });
      },
    ],
    [
      'DELETE',
      '/v1/pages/:id/share',
      (request) => {
        pages.unshare(param(request, 'id'));
        return ok({ share: null });
      },
    ],
  ];
}

const withStatus = ([method, path, handle]: Route): Route => [
  method,
  path,
  async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      throw error instanceof PageError ? new HttpError(error.kind === 'missing' ? 404 : 400, error.message) : error;
    }
  },
];

export function addPageRoutes(server: Server, deps: PageDeps): void {
  addRoutes(server, routes(deps, () => urlOf(server)).map(withStatus));
  addOpenHandler(server, (incoming, response) => answerShare(incoming, response, deps));
}
