import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Keychain } from '../../keychain.js';
import { errorMessage } from '../../logger.js';
import type { Secrets } from '../../secrets.js';

export const TeamId = z.string().regex(/^[TE][A-Z0-9]{2,20}$/, 'must be the ID of a Slack workspace');
export const ChannelId = z.string().regex(/^[CDG][A-Z0-9]{2,20}$/, 'must be the ID of a Slack channel');
export const UserId = z.string().regex(/^[UWB][A-Z0-9]{2,20}$/);

const token = (start: string, what: string) => z.string().trim().max(500).regex(new RegExp(`^${start}[\\w-]{8,}$`), `must be ${what}, which starts with ${start}`);
export const ConnectWorkspace = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('socket'), botToken: token('xoxb-', 'a bot token'), appToken: token('xapp-', 'an app-level token') }),
  z.strictObject({ mode: z.literal('events'), botToken: token('xoxb-', 'a bot token'), signingSecret: z.string().trim().regex(/^[\w-]{16,200}$/, 'must be the signing secret of the app') }),
]);
export type ConnectWorkspace = z.infer<typeof ConnectWorkspace>;

const Channel = z.strictObject({ id: ChannelId, name: z.string() });
export type Channel = z.infer<typeof Channel>;
const Workspace = z.strictObject({
  id: TeamId,
  name: z.string(),
  /** The host of the workspace, such as acme.slack.com. Unlike the name, no two workspaces share it. */
  host: z.string(),
  botUserId: UserId,
  botId: UserId.nullable(),
  mode: z.enum(['socket', 'events']),
  deliverTo: z.array(Channel),
});
export type Workspace = z.infer<typeof Workspace>;
const WorkspacesFile = z.strictObject({ workspaces: z.array(Workspace) });

/** `event` proves where events come from: the app-level token opens the socket, and the signing secret checks each HTTP request. */
export type Tokens = { bot: string; event: string };

const vaultNames = (id: string) => ({ bot: `slack-bot-token:${id}`, event: `slack-event-secret:${id}` });
const MISSING = 'The keychain of this computer does not return the tokens of this workspace.';

/** The file on disk names the workspaces, and only the keychain has their tokens. */
export class SlackWorkspaces {
  readonly #path: string;
  readonly #openVault: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #tokens = new Map<string, Tokens>();
  readonly #problems = new Map<string, string>();
  #workspaces: ReadonlyMap<string, Workspace>;

  constructor(deps: { home: string; openVault: () => Promise<Keychain>; secrets: Secrets }) {
    this.#path = join(deps.home, 'slack-workspaces.json');
    this.#openVault = deps.openVault;
    this.#secrets = deps.secrets;
    this.#workspaces = new Map((existsSync(this.#path) ? this.#read() : []).map((workspace) => [workspace.id, workspace]));
  }

  all = (): Workspace[] => [...this.#workspaces.values()];
  get = (id: string): Workspace | undefined => this.#workspaces.get(id);
  tokensOf = (id: string): Tokens | undefined => this.#tokens.get(id);
  problemOf = (id: string): string | null => this.#problems.get(id) ?? null;

  /** Reads the tokens that are not in memory yet. A keychain can stay locked until the user signs in to the desktop. */
  async load(): Promise<void> {
    for (const { id } of this.all()) {
      if (this.#tokens.has(id)) continue;
      try {
        const vault = await this.#openVault();
        const names = vaultNames(id);
        const [bot, event] = [await vault.get(names.bot), await vault.get(names.event)];
        if (bot === null || event === null) throw new Error(MISSING);
        if (this.#workspaces.has(id) && !this.#tokens.has(id)) this.#hold(id, { bot, event });
      } catch (error) {
        this.#problems.set(id, errorMessage(error));
      }
    }
  }

  async save(workspace: Workspace, tokens: Tokens): Promise<void> {
    const vault = await this.#openVault();
    const names = vaultNames(workspace.id);
    await vault.set(names.bot, tokens.bot);
    await vault.set(names.event, tokens.event);
    this.#hold(workspace.id, tokens);
    this.update(workspace);
  }

  update(workspace: Workspace): void {
    this.#write([...new Map(this.#workspaces).set(workspace.id, workspace).values()]);
  }

  async remove(id: string): Promise<void> {
    const vault = await this.#openVault();
    const names = vaultNames(id);
    await vault.delete(names.bot);
    await vault.delete(names.event);
    this.#tokens.delete(id);
    this.#problems.delete(id);
    this.#write(this.all().filter((workspace) => workspace.id !== id));
  }

  #hold(id: string, tokens: Tokens): void {
    this.#secrets.hideRotating(`slack ${id}`, [tokens.bot, tokens.event]);
    this.#tokens.set(id, tokens);
    this.#problems.delete(id);
  }

  #read(): Workspace[] {
    try {
      return WorkspacesFile.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).workspaces;
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again:\n${errorMessage(error)}`);
    }
  }

  #write(workspaces: Workspace[]): void {
    const draft = `${this.#path}.new`;
    rmSync(draft, { force: true });
    writeFileSync(draft, `${JSON.stringify({ workspaces }, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(draft, this.#path);
    this.#workspaces = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
  }
}
