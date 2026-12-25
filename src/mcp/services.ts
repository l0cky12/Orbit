import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { checkBeforeSend } from '../mcp.js';
import type { CliAccounts } from './cli-accounts.js';
import { guarded, sendWithoutRedirect, withTimeLimit } from './fetch.js';
import { SignInNeeded } from './oauth.js';
import type { ServiceServer } from './store.js';

type Read = (path: string, signal: AbortSignal) => Promise<unknown>;
type ServiceTool = { name: string; description: string; input: z.ZodObject; run(input: unknown, signal: AbortSignal): Promise<unknown> };
type Service = { check(signal: AbortSignal): Promise<unknown>; tools: ServiceTool[] };

const CHECK_TIMEOUT_MS = 25_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_REFUSAL_LENGTH = 300;
const LABELS = { vercel: 'Vercel', tailscale: 'Tailscale' };

const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}$/, 'must be an ID or a host name');
const Limit = z.number().int().min(1).max(100).default(20);
const teamId = Id.optional().describe('The ID of a team, from list_teams. Leave it out for the default account.');
const text = z.string().nullish();
const time = z.number().nullish();

const Refusal = z.object({ error: z.object({ message: text, invalidToken: z.boolean().optional() }).optional(), message: text });

const VercelUser = z.object({ user: z.object({ username: z.string() }) });
const Teams = z.object({ teams: z.array(z.object({ id: z.string(), slug: text, name: text })) });
const Projects = z.object({ projects: z.array(z.object({ id: z.string(), name: z.string(), framework: text, updatedAt: time })) });
const Deployments = z.object({
  deployments: z.array(z.object({ uid: z.string(), name: text, url: text, state: text, target: text, created: time })),
});
const Deployment = z.object({ id: z.string(), name: text, url: text, readyState: text, target: text, createdAt: time, errorCode: text, errorMessage: text });
const BuildEvents = z
  .array(z.object({ type: text, created: z.coerce.number(), text, payload: z.object({ text }).nullish() }))
  .transform((events) => events.toSorted((a, b) => a.created - b.created).map(({ type, text: line, payload }) => ({ type, text: line ?? payload?.text ?? '' })));

const deviceFields = {
  id: z.string(),
  name: text,
  hostname: text,
  os: text,
  addresses: z.array(z.string()).nullish(),
  user: text,
  lastSeen: text,
  expires: text,
  authorized: z.boolean().nullish(),
  updateAvailable: z.boolean().nullish(),
  clientVersion: text,
  tags: z.array(z.string()).nullish(),
};
const Device = z.object(deviceFields);
const Devices = z.object({ devices: z.array(Device) });

function pathWith(path: string, query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value));
  return `${path}?${params}`;
}

function picked<T>(label: string, schema: z.ZodType<T>, answer: unknown): T {
  const result = schema.safeParse(answer);
  if (!result.success) throw new Error(`${label} answered in a form that Orbit does not know`);
  return result.data;
}

function tool<Input extends z.ZodObject>(name: string, description: string, input: Input, run: (input: z.infer<Input>, signal: AbortSignal) => Promise<unknown>): ServiceTool {
  return { name, description, input, run: (values, signal) => run(input.parse(values), signal) };
}

function readTool<Input extends z.ZodObject>(label: string, read: Read, name: string, description: string, input: Input, path: (input: z.infer<Input>) => string, answer: z.ZodType): ServiceTool {
  return tool(name, description, input, async (values, signal) => picked(label, answer, await read(path(values), signal)));
}

function vercel(read: Read): Service {
  const reads = <Input extends z.ZodObject>(name: string, description: string, input: Input, path: (input: z.infer<Input>) => string, answer: z.ZodType) =>
    readTool(LABELS.vercel, read, name, description, input, path, answer);
  return {
    check: async (signal) => picked(LABELS.vercel, VercelUser, await read('/v2/user', signal)),
    tools: [
      reads('list_teams', 'Lists the Vercel teams of this account.', z.object({ limit: Limit }), (query) => pathWith('/v2/teams', query), Teams),
      reads('list_projects', 'Lists Vercel projects.', z.object({ teamId, search: z.string().max(200).optional(), limit: Limit }), (query) => pathWith('/v10/projects', query), Projects),
      reads(
        'list_deployments',
        'Lists Vercel deployments, newest first.',
        z.object({ teamId, projectId: Id.optional().describe('The ID of a project, from list_projects.'), limit: Limit }),
        (query) => pathWith('/v7/deployments', query),
        Deployments,
      ),
      reads('get_deployment', 'Shows the state of one Vercel deployment.', z.object({ id: Id, teamId }), ({ id, ...query }) => pathWith(`/v13/deployments/${id}`, query), Deployment),
      reads(
        'get_build_logs',
        'Shows the last lines of the build log of a Vercel deployment.',
        z.object({ id: Id, teamId, limit: Limit }),
        ({ id, ...query }) => pathWith(`/v3/deployments/${id}/events`, { ...query, direction: 'backward', builds: 1 }),
        BuildEvents,
      ),
    ],
  };
}

function tailscale(read: Read): Service {
  const devices = async (signal: AbortSignal) => picked(LABELS.tailscale, Devices, await read('/tailnet/-/devices', signal));
  return {
    check: devices,
    tools: [
      tool('list_devices', 'Lists the devices in the tailnet.', z.object({}), (_, signal) => devices(signal)),
      readTool(LABELS.tailscale, read, 'get_device', 'Shows one device in the tailnet.', z.object({ id: Id }), ({ id }) => `/device/${id}`, Device),
    ],
  };
}

function localTailscale(accounts: CliAccounts): Service {
  const status = (signal: AbortSignal) => {
    checkBeforeSend();
    return accounts.tailscale(signal);
  };
  return {
    check: status,
    tools: [tool('list_devices', 'Lists this computer and the devices that it can see in the tailnet.', z.object({}), (_, signal) => status(signal))],
  };
}

function httpRead(label: string, base: string, token: string): Read {
  const send = (url: string | URL, init?: RequestInit) => {
    checkBeforeSend();
    return fetch(url, init);
  };
  return async (path, signal) => {
    const response = guarded(await sendWithoutRedirect(send, `${base}${path}`, withTimeLimit({ headers: { Authorization: `Bearer ${token}` }, signal }, CALL_TIMEOUT_MS)));
    if (response.ok) return response.json();
    const { error, message } = Refusal.catch({}).parse(await response.json().catch(() => ({})));
    if (response.status === 401 || error?.invalidToken) throw new SignInNeeded(`${label} refused the token; replace it`);
    throw new Error(`${label} answered ${response.status}: ${(error?.message ?? message ?? 'it gave no reason').slice(0, MAX_REFUSAL_LENGTH)}`);
  };
}

function serviceOf({ service, url, auth }: ServiceServer, accounts: CliAccounts): Service {
  if (auth.type === 'token') return (service === 'vercel' ? vercel : tailscale)(httpRead(LABELS[service], url, auth.token));
  if (service === 'tailscale') return localTailscale(accounts);
  return vercel((path, signal) => {
    checkBeforeSend();
    return accounts.vercel(path, signal);
  });
}

/** Serves a web API as an MCP server inside the daemon. Each tool list first asks the service whether the sign-in still works. The check runs on our side, because a SignInNeeded does not survive the trip through JSON-RPC. */
export function openService(server: ServiceServer, accounts: CliAccounts, failed: (error: unknown) => void): Transport {
  const { check, tools } = serviceOf(server, accounts);
  const mcp = new McpServer({ name: server.service, version: '0.1.0' });
  for (const { name, description, input, run } of tools) {
    mcp.registerTool(name, { description, inputSchema: input, annotations: { readOnlyHint: true } }, async (values, { signal }) => {
      try {
        return { content: [{ type: 'text', text: JSON.stringify(await run(values, signal)) }] };
      } catch (error) {
        if (error instanceof SignInNeeded || error instanceof TypeError) failed(error);
        throw error;
      }
    });
  }
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const send = ours.send.bind(ours);
  ours.send = async (message, options) => {
    if (isJSONRPCRequest(message) && message.method === 'tools/list') await check(AbortSignal.timeout(CHECK_TIMEOUT_MS));
    return send(message, options);
  };
  void mcp.connect(theirs);
  return ours;
}
