import { lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Browser, type BrowserOptions } from '../browser/browser.js';
import { browserTools } from '../browser/tools.js';
import type { Config } from '../config.js';
import { ok, type Route } from '../http.js';
import { errorMessage } from '../logger.js';
import type { Secrets } from '../secrets.js';
import { fileVersion } from '../task-capacity.js';
import type { BuiltInTool, ToolOutput } from '../tools.js';
import type { Workspace } from '../workspace.js';
import { botDesktop } from './bot-desktop.js';
import { BotCall, isComputerTool, MAX_CALL_BYTES, MAX_SENT_FILE_BYTES, SentFile, type BotAnswer } from './bot-tools.js';

/** True in a box that somebody can open. A managed Home has no screens and serves its own account only. */
export const isOpenBox = (env = process.env) => env.ORBIT_BOX_PORT !== undefined && env.ORBIT_RUN !== undefined && env.ORBIT_HOME_ACCOUNT_ID === undefined;

type BrowserSettings = Omit<BrowserOptions, 'screen'>;

/** One visible Chromium for each Bot, on the screen of that Bot. */
export class BotBrowsers {
  readonly #settings: BrowserSettings;
  readonly #browsers = new Map<string, Browser>();
  readonly #screenOf: typeof botDesktop;

  constructor(settings: BrowserSettings, screenOf = botDesktop) {
    this.#settings = settings;
    this.#screenOf = screenOf;
  }

  of(bot: string): Browser {
    let browser = this.#browsers.get(bot);
    if (!browser) {
      const profile = join(this.#settings.home, 'bot-browsers', bot);
      const env = async () => {
        removeStaleLock(profile);
        const screen = await this.#screenOf(bot);
        if (!screen) throw new Error('this box has no screen for a Bot');
        return screen;
      };
      browser = new Browser({ ...this.#settings, screen: { profile, env } });
      this.#browsers.set(bot, browser);
    }
    return browser;
  }

  async reloadTrust(): Promise<void> {
    await Promise.all([...this.#browsers.values()].map((browser) => browser.reloadTrust()));
  }

  async close(): Promise<void> {
    await Promise.all([...this.#browsers.values()].map((browser) => browser.close()));
  }
}

/** A box that was killed leaves the lock of Chromium behind. Only this agentd starts Chromium with this profile, and it has none running now. */
function removeStaleLock(profile: string): void {
  if (!lstatSync(profile, { throwIfNoEntry: false })) return;
  for (const name of readdirSync(profile)) if (name.startsWith('Singleton')) rmSync(join(profile, name), { force: true });
}

type Deps = { tools: BuiltInTool[]; browsers: BotBrowsers | null; workspace: Workspace; config: Config; secrets: Secrets };

const CHANGED = 'The file changed since this edit was prepared. Read it again and reconcile the changes before proposing another edit.';

/** What another agentd may ask of this box for one of its Bots. The rules and the approval are on that side, and the checks of each tool are here. */
export function botToolRoutes({ tools, browsers, workspace, config, secrets }: Deps): Route[] {
  const own = new Map(tools.filter(({ spec }) => isComputerTool(spec.name)).map((tool) => [tool.spec.name, tool]));

  async function run({ bot, session, callId, tool: name, input, revision, login }: BotCall, signal: AbortSignal): Promise<BotAnswer> {
    let picture: BotAnswer['picture'];
    const attachments = {
      save: (name: string, bytes: Uint8Array) => {
        picture = { name, data: Buffer.from(bytes).toString('base64') };
        return Promise.resolve('');
      },
    };
    const owned = (): Pick<Browser, 'open' | 'use' | 'screenshot'> | null => {
      const browser = browsers?.of(bot);
      return browser ? { open: browser.open, use: browser.use, screenshot: browser.screenshot } : null;
    };
    const tool = own.get(name) ?? browserTools({ browser: owned(), logins: { find: () => Promise.resolve(login ?? null) }, attachments, config, secrets }).find(({ spec }) => spec.name === name);
    try {
      if (!tool?.local) throw new Error(`${name} does not work on this computer`);
      if (name === 'write_file' && revision !== undefined && fileVersion(workspace, input) !== revision) {
        tool.check(input, bot);
        return { status: 'error', output: CHANGED };
      }
      tool.check(input, bot);
      const { status, output }: ToolOutput = await tool.run(input, { sessionId: session, callId, scope: bot, signal });
      return { status, output: picture ? output.slice(0, output.lastIndexOf('\nAttached file:')) : output, ...(picture && { picture }) };
    } catch (error) {
      return { status: 'error', output: secrets.redact(errorMessage(error)) };
    }
  }

  return [
    ['POST', '/v1/box/calls', async (request) => ok(await run(await request.body(BotCall, MAX_CALL_BYTES), request.signal))],
    ['POST', '/v1/box/file-version', async (request) => ok({ revision: fileVersion(workspace, await request.body(z.strictObject({ path: z.string() }))) })],
    ['PUT', '/v1/box/files', async (request) => {
      const { path } = z.strictObject({ path: SentFile }).parse(Object.fromEntries(request.url.searchParams));
      await workspace.write(path, await request.bytes(MAX_SENT_FILE_BYTES));
      return ok({});
    }],
  ];
}

