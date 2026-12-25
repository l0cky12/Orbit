import { z } from 'zod';
import type { Route } from '../http.js';
import type { Diagrams } from './diagrams.js';
import { pageHtml, safeMarkdown } from './render.js';
import { sharePath } from './share.js';
import type { PageStore } from './store.js';

export type PageDeps = { pages: PageStore; diagrams: Diagrams; findRelay: () => Promise<string | null> };

const Version = z.coerce.number().int().positive().optional();
const View = z.object({ version: Version, theme: z.enum(['light', 'dark', 'auto']).default('auto') });
const Export = z.object({ version: Version, format: z.enum(['markdown', 'html']) });

const fileName = (title: string, version: number, extension: string) => {
  const words = title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `${[...words].slice(0, 60).join('') || 'page'}-v${version}.${extension}`;
};

export function pageRoutes({ pages, diagrams, findRelay }: PageDeps, localUrl: () => string): Route[] {
  const ok = (body: unknown) => ({ status: 200, body });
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
      async ({ params: { id = '' }, url }) => {
        const { version, theme } = View.parse(query(url));
        const page = pages.get(id, version);
        const { content: _, ...revision } = page;
        return ok({ ...revision, latest: pages.get(id).version, html: await pageHtml(page, diagrams, theme), revisions: pages.revisions(id), share: await shareOf(id) });
      },
    ],
    [
      'GET',
      '/v1/pages/:id/export',
      async ({ params: { id = '' }, url }) => {
        const { version, format } = Export.parse(query(url));
        const page = pages.get(id, version);
        return format === 'html'
          ? ok({ name: fileName(page.title, page.version, 'html'), type: 'text/html', text: await pageHtml(page, diagrams) })
          : ok({ name: fileName(page.title, page.version, 'md'), type: 'text/markdown', text: safeMarkdown(page.content) });
      },
    ],
    [
      'PUT',
      '/v1/pages/:id/share',
      async ({ params: { id = '' } }) => {
        pages.share(id);
        return ok({ share: await shareOf(id) });
      },
    ],
    [
      'DELETE',
      '/v1/pages/:id/share',
      ({ params: { id = '' } }) => {
        pages.unshare(id);
        return ok({ share: null });
      },
    ],
  ];
}
