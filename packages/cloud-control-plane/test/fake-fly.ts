import { serve, type Listening } from './server.ts';

interface App {
  looksLeft: number | null;
  readonly ips: { ip: string }[];
  readonly volumes: { id: string; state: string }[];
  readonly machines: { id: string; state: string; config: unknown }[];
}

export interface FakeFly extends Listening {
  readonly apps: Map<string, App>;
  readonly failures: { match: string; late?: boolean }[];
}

export async function fakeFly(token: string): Promise<FakeFly> {
  const apps = new Map<string, App>();
  const failures: FakeFly['failures'] = [];
  let serial = 0;

  const answer = (method: string, url: URL, body: string) => {
    const [, , , name = '', kind = '', id = '', action = ''] = url.pathname.split('/');
    const input = body ? JSON.parse(body) : {};
    if (method === 'POST' && url.pathname === '/v1/apps') {
      if (apps.has(input.name)) return { status: 422, body: { error: 'Name has already been taken' } };
      apps.set(input.name, { looksLeft: null, ips: [], volumes: [], machines: [] });
      return { status: 201, body: { id: input.name } };
    }
    const app = apps.get(name);
    if (!app) return { status: 404, body: { error: 'App not found' } };
    const machine = app.machines.find((each) => each.id === id);
    switch (`${method} ${kind}${action && `/${action}`}`) {
      case 'GET ':
        if (app.looksLeft !== null && app.looksLeft-- === 0) {
          apps.delete(name);
          return { status: 404, body: { error: 'App not found' } };
        }
        return { body: { id: name } };
      case 'DELETE ':
        app.looksLeft = 2;
        return { status: 202 };
      case 'GET ip_assignments':
        return { body: { ips: app.ips } };
      case 'POST ip_assignments':
        app.ips.push({ ip: '66.241.124.1' });
        return { body: app.ips[0] };
      case 'GET volumes':
        return { body: app.volumes };
      case 'POST volumes':
        app.volumes.push({ id: `vol_${++serial}`, state: 'created' });
        return { body: app.volumes.at(-1) };
      case 'GET machines':
        return { body: app.machines };
      case 'POST machines':
        app.machines.push({ id: `m${++serial}`, state: 'started', config: input.config });
        return { body: app.machines.at(-1) };
      case 'GET machines/wait':
        return machine?.state === url.searchParams.get('state') ? { body: { ok: true } } : { status: 408, body: { error: 'deadline_exceeded' } };
      case 'POST machines/start':
      case 'POST machines/stop':
        if (!machine) break;
        machine.state = action === 'start' ? 'started' : 'stopped';
        return { body: { ok: true } };
    }
    return { status: 404, body: { error: `${method} ${url.pathname}` } };
  };

  const server = await serve((method, url, body, { headers }) => {
    if (headers.authorization !== `Bearer ${token}`) return { status: 401, body: { error: 'unauthorized' } };
    const line = `${method} ${url.pathname}`;
    const failure = failures.find(({ match }) => line.includes(match));
    if (!failure) return answer(method, url, body);
    failures.splice(failures.indexOf(failure), 1);
    if (failure.late) answer(method, url, body);
    return { status: 503, body: { error: 'try again' } };
  });
  return { url: server.url, close: server.close, apps, failures };
}
