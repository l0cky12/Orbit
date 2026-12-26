import { z } from 'zod';
import { field, type CallKind } from '../lib/calls';

type Change = 'created' | 'updated';
type PageTool = { title: (name: string) => string; icon: CallKind; app: 'page' | 'edit'; change?: Change };

/** The titles and the desktop icons in `app` are the ones in app/src/core/pages.ts, so that a backup from either app is the same. */
const TOOLS: Readonly<Record<string, PageTool>> = {
  write_page: { title: (name) => `Create the Page ${name}`, icon: 'write', app: 'page', change: 'created' },
  edit_page: { title: (name) => (name ? `Update the Page ${name}` : 'Update a Page'), icon: 'write', app: 'edit', change: 'updated' },
  read_page: { title: () => 'Read a Page', icon: 'read', app: 'page' },
  list_pages: { title: () => 'List the Pages', icon: 'list', app: 'page' },
};

const PageRef = z.object({ id: z.string(), title: z.string(), version: z.number() });
export const PageCall = z.object({ change: z.enum(['created', 'updated']), page: PageRef.optional() });
export type PageCall = z.infer<typeof PageCall>;

export function describePageTool(tool: string, input: unknown): { title: string; icon: CallKind; app: PageTool['app']; pageCall?: PageCall } | null {
  const found = Object.hasOwn(TOOLS, tool) ? TOOLS[tool] : undefined;
  if (!found) return null;
  const { title, icon, app, change } = found;
  return { title: title(field(input, 'title')), icon, app, ...(change && { pageCall: { change } }) };
}

function pageIn(output: string) {
  try {
    return PageRef.safeParse(JSON.parse(output)).data;
  } catch {
    return undefined;
  }
}

/** Only the call that `describePageTool` marked can leave a Page, so another tool cannot print its way to a card. */
export function endedPageCall(call: PageCall | undefined, isOk: boolean, output: string): Required<PageCall> | null {
  const page = call && isOk ? pageIn(output) : undefined;
  return call && page ? { ...call, page } : null;
}

export const writtenPage = ({ tool, state, output }: { tool: string; state: string; output: string }) => endedPageCall(describePageTool(tool, null)?.pageCall, state === 'ok', output);
