import { ApiClient } from '../src/client.js';
import type { SlackApps } from '../src/connectors/slack/apps.js';
import { startDaemon } from '../src/daemon.js';
import { FakeProvider } from '../src/fake.js';
import { EncryptedFileKeychain, type Keychain } from '../src/keychain.js';
import type { Routine, RoutineRun } from '../src/routines/routines.js';
import { makeHome, onFileFinished, until, type Home } from './helpers.js';
import { ACME, ACME_BOT, APP_TOKEN, MockSlack } from './mock-slack.js';

export type Overview = ReturnType<SlackApps['overview']>;
export const SOCKET = { mode: 'socket', botToken: ACME_BOT, appToken: APP_TOKEN };

export async function boot(home: Home, slack: MockSlack, vault: Keychain = new EncryptedFileKeychain(home.path)) {
  const provider = new FakeProvider();
  const daemon = await startDaemon(home.path, { provider, slack: { settings: slack.settings, openVault: async () => vault } });
  onFileFinished(() => daemon.stop().catch(() => {}));
  return { daemon, provider, api: new ApiClient(daemon.url, daemon.token) };
}

export async function start() {
  const slack = await MockSlack.start();
  const home = makeHome();
  return { slack, home, ...(await boot(home, slack)) };
}

export const overview = (api: ApiClient) => api.call<Overview>('GET', '/v1/slack');
export const connect = (api: ApiClient, workspace: Record<string, string> = SOCKET) => api.call<Overview>('POST', '/v1/slack/workspaces', workspace);
export const connected = (api: ApiClient, id = ACME.team_id) =>
  until('Slack to be connected', async () => (await overview(api)).workspaces.find((workspace) => workspace.id === id && workspace.state === 'connected'));
export const addRoutine = (api: ApiClient, prompt: string) => api.call<Routine>('POST', '/v1/routines', { title: 'Triage', prompt, schedule: { kind: 'interval', everySeconds: 86_400 } });
export const addTrigger = (api: ApiClient, routine: string, filter: Record<string, unknown> = {}, workspace = ACME.team_id) =>
  api.call<Overview>('POST', '/v1/slack/triggers', { name: 'Triage', workspace, routine, filter: { events: ['message'], ...filter } });
export const runsOf = async (api: ApiClient, id: string) => (await api.call<{ runs: RoutineRun[] }>('GET', `/v1/routines/${id}/runs`)).runs;
export const finished = (api: ApiClient, id: string, count: number) =>
  until(`${count} finished runs`, async () => {
    const runs = await runsOf(api, id);
    return runs.length >= count && runs.every(({ outcome }) => outcome !== 'running') && runs;
  });
export const recentOf = async (api: ApiClient) => (await overview(api)).triggers[0]?.recent ?? [];

let clock = 0;
export const message = (text: string, more: Record<string, unknown> = {}) => ({ type: 'message', channel: 'C0GENERAL', user: 'U0ANA', text, ts: `17000001${String(++clock).padStart(2, '0')}.000100`, ...more });

export async function withTrigger(prompt = 'Sort this out', filter: Record<string, unknown> = {}) {
  const started = await start();
  await connect(started.api);
  await connected(started.api);
  const routine = await addRoutine(started.api, prompt);
  await addTrigger(started.api, routine.id, filter);
  return { ...started, routine };
}
