import { z } from 'zod';
import type { GoogleApps } from '../google/apps.js';
import { asked, type Google } from '../google/tools.js';
import { HttpError } from '../http.js';
import { digest, ReadService, readToolName } from '../routines/suggestion-recipes.js';
import type { ToolRegistry } from '../tools.js';

const Id = z.string().regex(/^[\w-]{1,1024}={0,2}$/);
const Container = z.string().min(1).max(300).regex(/^[\w.@%+#=:-]+$/).refine((id) => id !== '.' && id !== '..');
export const Source = z.strictObject({ service: ReadService, email: z.email(), container: Container });
export const Link = Source.extend({ id: Id, binding: z.string().length(64) });
type Source = z.infer<typeof Source>;
type Link = z.infer<typeof Link>;
const Stamp = z.iso.datetime({ offset: true });
const Event = z.object({
  id: Id, status: z.enum(['confirmed', 'tentative', 'cancelled']), summary: z.string().optional(),
  start: z.object({ dateTime: Stamp.optional() }).optional(),
});
const Task = z.object({
  id: Id, status: z.enum(['needsAction', 'completed']), title: z.string().optional(), due: Stamp.optional(), deleted: z.boolean().optional(),
});

function path({ service, container }: Source) {
  const id = encodeURIComponent(container);
  return service === 'calendar' ? `/calendars/${id}/events` : `/lists/${id}/tasks`;
}

const unavailable = () => new HttpError(409, 'This connection changed or access is blocked. Choose the source again.');
export class Sources {
  constructor(private readonly google: Pick<GoogleApps, 'connection' | 'watchedRequestsFor'>, private readonly tools: Pick<ToolRegistry, 'ruleFor' | 'permissions'>) {}

  binding({ service, email }: Source) {
    const account = this.google.connection(service, email);
    if (!account || this.tools.permissions?.groups['mcp__orbit-' + service + ':reads'] === 'deny' || this.tools.ruleFor(readToolName(service)) === 'deny') return null;
    return { id: account.id, key: digest(service, account.id, account.generation) };
  }

  async #request<T>(source: Source, binding: string, signal: AbortSignal, read: (google: Google) => Promise<T>): Promise<T> {
    const account = this.binding(source);
    if (!account || account.key !== binding) throw unavailable();
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
      const watch = this.google.watchedRequestsFor(source.service, account.id, deadline, () => this.binding(source)?.key === binding);
      const result = await read(watch.google);
      if (!watch.current() || this.binding(source)?.key !== binding) throw unavailable();
      return result;
    } catch (error) {
      throw new HttpError(409, 'Could not verify this Google source. Check the connection and try again.', error);
    }
  }

  async choices(source: Source, signal: AbortSignal, now: number) {
    const binding = this.binding(source)?.key;
    if (!binding) throw unavailable();
    return this.#request(source, binding, signal, async (google) => {
      const api = source.service;
      const items: { id: string; title: string; date: string | null }[] = [];
      const seen = new Set<string>();
      let pageToken: string | undefined;
      do {
        const query = api === 'calendar'
          ? { singleEvents: true, orderBy: 'startTime', timeMin: new Date(now).toISOString(), timeMax: new Date(now + 90 * 86400000).toISOString(), fields: 'nextPageToken,items(id,summary,start,status)' }
          : { showCompleted: false, fields: 'nextPageToken,items(id,title,status,due,deleted)' };
        const page = await asked(z.object({ items: z.array(z.unknown()).default([]), nextPageToken: z.string().min(1).optional() }),
          google({ api, path: path(source), query: { ...query, maxResults: 100, pageToken } }));
        for (const entry of page.items) {
          if (api === 'calendar') {
            const event = Event.parse(entry);
            const date = event.start?.dateTime;
            if (date && event.status !== 'cancelled' && Date.parse(date) > now) items.push({ id: event.id, date, title: event.summary ?? 'Untitled event' });
          } else {
            const task = Task.parse(entry);
            if (task.status !== 'completed' && !task.deleted) items.push({ id: task.id, title: task.title ?? 'Untitled task', date: task.due?.slice(0, 10) ?? null });
          }
        }
        pageToken = page.nextPageToken;
        if (pageToken && (seen.has(pageToken) || seen.size >= 49)) throw new Error('Incomplete list');
        if (pageToken) seen.add(pageToken);
      } while (pageToken);
      return { binding, items };
    });
  }

  // Always verify one occurrence or task by ID. A missing list entry proves nothing.
  async check(link: Link, signal: AbortSignal) {
    return this.#request(link, link.binding, signal, async (google) => {
      const api = link.service;
      const target = path(link) + '/' + encodeURIComponent(link.id);
      if (api === 'calendar') {
        const event = await asked(Event, google({ api, path: target, query: { fields: 'id,status,start' } }));
        if (event.id !== link.id) throw unavailable();
        if (event.status === 'cancelled') return { ended: true, date: null };
        if (!event.start?.dateTime) throw unavailable();
        return { ended: false, date: event.start.dateTime };
      }
      const task = await asked(Task, google({ api, path: target, query: { fields: 'id,status,due,deleted' } }));
      if (task.id !== link.id || task.deleted) throw unavailable();
      return { ended: task.status === 'completed', date: task.due?.slice(0, 10) ?? null };
    });
  }
}
