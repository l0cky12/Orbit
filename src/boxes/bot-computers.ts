import type { IncomingMessage } from 'node:http';
import { json } from 'node:stream/consumers';
import { z } from 'zod';
import type { Attachments } from '../attachments.js';
import { LoginSite, type SiteLogins } from '../browser/logins.js';
import { ApiClient } from '../client.js';
import { errorMessage } from '../logger.js';
import type { ToolContext, ToolOutput } from '../tools.js';
import type { Workspace } from '../workspace.js';
import { BotAnswer, FileVersion, MAX_SENT_FILE_BYTES, SentFile, type BotCall, type ComputerTool } from './bot-tools.js';
import type { BoxHosts } from './hosts.js';
import { BoxError, type Target } from './types.js';

const VERSION_WITHIN_MS = 20_000;
const Refusal = z.object({ error: z.string() });

type Work = { bot: string; target: Target; tool: ComputerTool; input: unknown; context: ToolContext; revision?: string | undefined; files: string[] };
type Deps = { hosts: Pick<BoxHosts, 'targetFor' | 'runtime'>; workspace: Workspace; attachments: Attachments; logins: Pick<SiteLogins, 'find'> };

/** Runs the computer tools of a Bot in the box that the user gave it. When that box does not answer the call fails. It never runs here instead. */
export class BotComputers {
  readonly #deps: Deps;
  readonly #sent = new Set<string>();

  constructor(deps: Deps) {
    this.#deps = deps;
  }

  of = (bot: string | null): Target | null => (bot === null ? null : this.#deps.hosts.targetFor(bot));

  async run({ bot, target, tool, input, context, revision, files }: Work): Promise<ToolOutput> {
    const { client, token } = await this.#connect(target, bot);
    for (const path of files) await this.#sendFile(client, token, target, path, context.signal);
    const login = tool === 'browser_sign_in' ? await this.#login(input) : undefined;
    const call: BotCall = { bot, session: context.sessionId, callId: context.callId, tool, input, ...(revision !== undefined && { revision }), ...(login && { login }) };
    const { picture, ...output } = await ask(client, 'POST', '/v1/box/calls', JSON.stringify(call), BotAnswer, target, context.signal, context.beforeSend);
    if (!picture) return output;
    /* The model gets a picture from the workspace of the agentd that holds the conversation. */
    const bytes = Buffer.from(picture.data, 'base64');
    const path = await this.#deps.attachments.save(picture.name, bytes);
    return { ...output, output: `${output.output}\nAttached file: ${path} (image/jpeg, ${Math.ceil(bytes.length / 1_000)} KB)` };
  }

  /** Undefined when the box cannot tell. The call itself then says what is wrong. */
  async fileVersion(bot: string, target: Target, path: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      const { client } = await this.#connect(target, bot);
      const within = AbortSignal.any([signal, AbortSignal.timeout(VERSION_WITHIN_MS)]);
      return (await ask(client, 'POST', '/v1/box/file-version', JSON.stringify({ path }), FileVersion, target, within)).revision;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }

  async #connect(target: Target, bot: string): Promise<{ client: ApiClient; token: string }> {
    const { url, token, port } = await this.#deps.hosts.runtime(target, bot);
    return { client: new ApiClient(url, token, port), token };
  }

  /** A computer that was made again under the same name has a new token and none of the files. */
  async #sendFile(client: ApiClient, token: string, target: Target, path: string, signal: AbortSignal): Promise<void> {
    const key = `${token}/${path}`;
    if (this.#sent.has(key) || !SentFile.safeParse(path).success) return;
    const file = await this.#deps.workspace.read(path, MAX_SENT_FILE_BYTES).catch(() => null);
    if (!file || file.truncated) return;
    await ask(client, 'PUT', `/v1/box/files?${new URLSearchParams({ path })}`, file.bytes, z.object({}), target, signal);
    this.#sent.add(key);
  }

  async #login(input: unknown): Promise<BotCall['login']> {
    const site = z.object({ site: z.string() }).parse(input).site;
    const login = await this.#deps.logins.find(LoginSite.parse(site));
    if (!login) throw new Error(`the user saved no login for ${site}. They can add one for exactly this site in Settings, on the Vault page.`);
    return { username: login.username, password: login.password };
  }
}

async function ask<T>(client: ApiClient, method: string, path: string, body: string | Buffer, schema: z.ZodType<T>, { box }: Target, signal: AbortSignal, beforeSend?: () => void): Promise<T> {
  const headers = { 'content-type': typeof body === 'string' ? 'application/json' : 'application/octet-stream', 'content-length': String(Buffer.byteLength(body)) };
  let isSent = false;
  const send = () => {
    beforeSend?.();
    isSent = true;
  };
  let response: IncomingMessage;
  let answer: unknown;
  try {
    response = await client.request(path, { method, headers, body, signal }, send);
    answer = await json(response);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(isSent ? `the connection to ${box} broke before it answered, so nobody knows whether the action happened. Check before you try again.` : `${box} does not answer. ${errorMessage(error)}`, { cause: error });
  }
  if (response.statusCode === 404) throw new BoxError('image_missing', `${box} was made by an older version of Skydocked, which cannot work for a Bot. Create a new computer for this Bot.`);
  if (response.statusCode !== 200) throw new Error(Refusal.safeParse(answer).data?.error ?? `${box} answered ${response.statusCode}`);
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new Error(`${box} gave an answer that Skydocked cannot read, so nobody knows whether the action happened. Check before you try again.`);
  return parsed.data;
}
