import { env as bindings } from 'cloudflare:workers';
import worker, { type Env } from '../src/index';

export const SALT = 'placeholder-salt-0123456789abcdefghij';
export const INSTALL_ID = '3f2b8c1e-7d4a-4f6b-9a51-0c2d4e6f8a10';
export const OTHER_INSTALL_ID = '9d1c7b52-0e3f-4a86-b1d4-5f60718293a4';

export const health = {
  event: 'health',
  opted_in: true,
  install_id: INSTALL_ID,
  app_version: '1.2.0',
  os: 'linux',
  arch: 'x86_64',
  uptime_seconds: 3600,
};

export const crash = {
  ...health,
  event: 'crash',
  error_class: 'TypeError',
  stack: [
    { function: 'readConfig', file: 'config.ts', line: 42 },
    { function: 'skydocked::agent::{{closure}}', file: 'agent.rs', line: 7 },
    { function: 'main' },
  ],
};

let clients = 0;
/** A new address for each request keeps the real rate limiter out of tests that are not about it. */
export const freshIp = () => `198.51.${Math.floor(++clients / 256)}.${clients % 256}`;

interface Result {
  response: Response;
  /** What the Worker stored. */
  points: AnalyticsEngineDataPoint[];
}

export async function call(path: string, init: RequestInit<IncomingRequestCfProperties> = {}, overrides: Partial<Env> = {}): Promise<Result> {
  const points: AnalyticsEngineDataPoint[] = [];
  const headers = new Headers(init.headers);
  if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', freshIp());
  const request = new Request<unknown, IncomingRequestCfProperties>(`https://telemetry.example.com${path}`, { ...init, headers });
  const response = await worker.fetch(request, {
    INSTALL_ID_SALT: SALT,
    RATE_LIMITER: (bindings as unknown as Env).RATE_LIMITER,
    REPORTS: { writeDataPoint: (point) => void points.push(point ?? {}) },
    ...overrides,
  });
  return { response, points };
}

export const send = (body: unknown, headers: Record<string, string> = {}, overrides: Partial<Env> = {}) =>
  call(
    '/v1/telemetry',
    { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) },
    overrides,
  );
