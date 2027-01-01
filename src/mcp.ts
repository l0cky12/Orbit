import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { delimiter, dirname, isAbsolute } from 'node:path';
import type { Readable } from 'node:stream';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ListToolsResultSchema, ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod';
import { isInside, mcpFolder, type Config, type McpServerConfig } from './config.js';
import { errorMessage, type Logger } from './logger.js';
import { describeError } from './log-fields.js';
import { renderText } from './output.js';
import { ownerEnv } from './process.js';
import type { ToolSpec } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Tool, ToolContext, ToolOutput } from './tools.js';

const TOOL_NAME = /^mcp__([A-Za-z0-9-]+)__([A-Za-z0-9_-]+)$/;
const MAX_TOOL_NAME = 128;
const MAX_TOOL_PAGES = 100;
const MAX_TOOL_LIST_BYTES = 4 * 1024 * 1024;
const RESULT_CHECK_MS = 5_000;
const STDERR_QUIET_MS = 200;
const NO_LONGER_SAFE = 'Not run: this tool now needs approval. Call it again to ask for it.';
const TOOLS_CHANGED = 'Not run: the server changed its tools before this call was sent. Call it again.';
const CALL_ENDED = 'the call ended before it was sent';
const Arguments = z.record(z.string(), z.unknown());
const CallResult = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().default(false),
});

type OutputSchema = Record<string, unknown>;
type Listing = { specs: ToolSpec[]; listed: ListedTool[]; outputSchemas: Map<string, OutputSchema> };
type Connection = { client: Client; listing: Promise<Listing> | null; wasListed: boolean; users: number };
type Permit = { tool: string; connection: Connection | null; refusal: string | null };

export type ListedTool = { name: string; description: string; readOnly: boolean; annotations?: unknown };

export function readOnlyNames(tools: ListedTool[]): Set<string> {
  const writes = new Set(tools.filter((tool) => !tool.readOnly).map((tool) => tool.name));
  return new Set(tools.map((tool) => tool.name).filter((name) => !writes.has(name)));
}

export type McpServer = {
  owner?: object;
  timeoutMs: number;
  connectTimeoutMs: number;
  isSafe(tool: string): boolean;
  open(): Transport | Promise<Transport>;
  prepare?(input: Record<string, unknown>): Record<string, unknown>;
  listed?(tools: ListedTool[]): void;
  failed?(error: unknown): void;
  toolFailed?(tool: string, message: string): void;
};

function leadsInto(root: string, path: string): boolean {
  if (existsSync(path) && isInside(root, realpathSync(path))) return true;
  const parent = dirname(path);
  return parent !== path && leadsInto(root, parent);
}

/** An MCP server runs outside the sandbox, so its PATH must not name a folder that a sandboxed command can write to. */
export function serverEnv(workspace: string): Record<string, string> {
  const { PATH = '', ...inherited } = getDefaultEnvironment();
  const folders = PATH.split(delimiter).filter((folder) => isAbsolute(folder) && !leadsInto(workspace, folder));
  return { ...inherited, PATH: folders.join(delimiter) || '/usr/bin:/bin' };
}

export function openStdio(command: string, args: string[], cwd: string, env: Record<string, string>) {
  if (process.platform === 'win32' && isAbsolute(command) && !existsSync(command)) {
    const extensions = (env.PATHEXT ?? process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(delimiter);
    if (!extensions.some((ext) => existsSync(command + ext))) throw new Error(`ENOENT: cannot find MCP server ${command}`);
  }
  return new StdioClientTransport({ command, args, env, cwd, stderr: 'pipe' });
}

type Entry = { hints?: Map<string, NonNullable<Tool['hints']>>; reads?: Set<string>; name: string; server: McpServer; closing: AbortController; connecting: Promise<Connection> | null; replaced: Set<Connection>; permits: Set<Permit> };

const lastCheck = new AsyncLocalStorage<() => void>();
export const checkBeforeSend = (): void => lastCheck.getStore()?.();

function mismatchOf(result: unknown, { $async: _, ...schema }: OutputSchema): string | null {
  const ajv = new Ajv2020({ strict: false, validateSchema: false, allErrors: true, logger: false });
  return ajv.validate(schema, result) ? null : ajv.errorsText();
}

const withinTime = <T>(work: () => T, timeout: number): T => runInNewContext('work()', { work }, { timeout }) as T;

async function withOwnSignal<T>(source: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  source.throwIfAborted();
  const own = new AbortController();
  const abort = () => own.abort(source.reason);
  source.addEventListener('abort', abort);
  try {
    return await work(own.signal);
  } finally {
    source.removeEventListener('abort', abort);
  }
}

async function beforeDeadline<T>(timeoutMs: number, closing: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  return withOwnSignal(closing, async (closed) => {
    const own = new AbortController();
    const givenUp = new Promise<never>((_, reject) => own.signal.addEventListener('abort', () => reject(own.signal.reason)));
    closed.addEventListener('abort', () => own.abort(closed.reason));
    const timer = setTimeout(() => own.abort(new Error(`the MCP server was not ready within ${timeoutMs} ms`)), timeoutMs);
    try {
      return await Promise.race([givenUp, work(own.signal)]);
    } finally {
      clearTimeout(timer);
    }
  });
}

export class McpServers {
  readonly #config: Config;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #onListing: ((server: string, tools: Map<string, boolean>) => void) | undefined;
  readonly #wasApproved: (call: ToolContext) => boolean;
  readonly #entries = new Map<string, Entry>();

  constructor(deps: { config: Config; secrets: Secrets; log: Logger; onListing?(server: string, tools: Map<string, boolean>): void; wasApproved(call: ToolContext): boolean }) {
    this.#config = deps.config;
    this.#secrets = deps.secrets;
    this.#log = deps.log;
    this.#wasApproved = deps.wasApproved;
    this.#onListing = deps.onListing;
    for (const [name, server] of Object.entries(deps.config.mcpServers)) this.put(name, this.#fromConfig(name, server));
  }

  put(name: string, server: McpServer): void {
    this.remove(name);
    this.#entries.set(name, { name, server, closing: new AbortController(), connecting: null, replaced: new Set(), permits: new Set() });
  }

  remove(name: string): void {
    const entry = this.#entries.get(name);
    this.#entries.delete(name);
    if (entry) void this.#close(entry);
  }

  replace(name: string, server: McpServer): void {
    const old = this.#entries.get(name);
    if (!old) return this.put(name, server);
    const { connecting } = old;
    old.connecting = null;
    this.#entries.set(name, { ...old, server });
    connecting?.then((connection) => this.#retire(old, connection)).catch(() => {});
  }

  withdraw(name: string, tools: string[]): void {
    for (const permit of this.#entries.get(name)?.permits ?? []) if (tools.includes(permit.tool)) permit.refusal ??= NO_LONGER_SAFE;
  }

  async list(name: string): Promise<ToolSpec[]> {
    const entry = this.#entries.get(name);
    if (!entry) return [];
    try {
      const { specs } = await beforeDeadline(entry.server.connectTimeoutMs, entry.closing.signal, (signal) =>
        this.#withConnection(entry, (connection) => {
          connection.listing = null;
          return this.#currentListing(entry, connection, signal);
        }),
      );
      this.#log.debug?.('MCP server listed its tools', { server: name, tools: specs.length });
      return specs;
    } catch (error) {
      if (entry.closing.signal.aborted) return [];
      this.#log.error('MCP server is unavailable, so its tools are left out', { server: name, ...describeError(error) });
      entry.server.failed?.(error);
      return [];
    }
  }

  ownedBy(name: string, owner: object): boolean {
    return this.#entries.get(name)?.server.owner === owner;
  }

  find(name: string): Tool | null {
    const [, serverName = '', toolName = ''] = TOOL_NAME.exec(name) ?? [];
    const entry = this.#entries.get(serverName);
    if (!entry) return null;
    const { prepare } = entry.server;
    const hints = entry.hints?.get(toolName);
    return {
      ...(entry.server.owner && { owner: entry.server.owner }),
      ...(hints && { hints }),
      readOnly: entry.reads?.has(toolName) ?? false,
      access: entry.server.isSafe(toolName) ? 'safe' : 'needs_approval',
      approvalReason: `calls ${toolName} on the MCP server ${serverName}`,
      ...(prepare && { prepare: (input: unknown) => prepare(Arguments.parse(input)) }),
      check: (input) => void Arguments.parse(input),
      run: (input, context) => {
        const wasApproved = this.#wasApproved(context);
        const permit: Permit = { tool: toolName, connection: null, refusal: null };
        if (!wasApproved) entry.permits.add(permit);
        let sent = false;
        const work = async (connection: Connection): Promise<ToolOutput> => {
          permit.connection = connection;
          if (wasApproved && connection.client.transport?.sessionId !== undefined) connection.listing = null;
          const { outputSchemas } = await beforeDeadline(entry.server.connectTimeoutMs, entry.closing.signal, (ready) => this.#currentListing(entry, connection, ready));
          const check = () => {
            context.beforeSend?.();
            if (wasApproved) return;
            if (!entry.server.isSafe(toolName)) throw new Error(NO_LONGER_SAFE);
            if (permit.refusal !== null) throw new Error(permit.refusal);
          };
          check();
          sent = true;
          return this.#call(entry, connection.client, toolName, outputSchemas.get(toolName), Arguments.parse(input), context.signal, check);
        };
        return this.#withConnection(entry, work, () => !wasApproved || !sent)
          .then(
            (output) => {
              if (output.status === 'error') entry.server.toolFailed?.(toolName, output.output);
              return output;
            },
            (error: unknown) => {
              if (!context.signal.aborted) entry.server.toolFailed?.(toolName, errorMessage(error));
              throw error;
            },
          )
          .finally(() => entry.permits.delete(permit));
      },
    };
  }

  async listTools(): Promise<ToolSpec[]> {
    return (await Promise.all([...this.#entries.keys()].map((name) => this.list(name)))).flat();
  }

  async close(): Promise<void> {
    await Promise.all([...this.#entries.values()].map((entry) => this.#close(entry)));
  }

  async #close(entry: Entry): Promise<void> {
    entry.closing.abort(new Error(`the MCP server ${entry.name} was disconnected`));
    const open = [entry.connecting, ...entry.replaced];
    await Promise.allSettled(open.map(async (connection) => (await connection)?.client.close()));
  }

  #fromConfig(name: string, server: McpServerConfig): McpServer {
    return {
      timeoutMs: server.timeoutMs,
      connectTimeoutMs: server.timeoutMs,
      isSafe: (tool) => server.safeTools.includes(tool),
      open: async () => {
        if (this.#secrets.mentionedIn(server.env).length > 0) await this.#secrets.ready();
        const { home, workspace } = this.#config;
        const cwd = mcpFolder(home);
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
        const env = { ...serverEnv(workspace), ...this.#secrets.mcpEnvironment(server.env), ...ownerEnv(home, `mcp:${name}`) };
        return openStdio(server.command, server.args, cwd, env);
      },
    };
  }

  async #call(entry: Entry, client: Client, tool: string, outputSchema: OutputSchema | undefined, input: z.infer<typeof Arguments>, signal: AbortSignal, check: () => void): Promise<ToolOutput> {
    let ended = false;
    const checkCall = () => {
      if (ended || signal.aborted) throw new Error(CALL_ENDED);
      check();
    };
    const answer = lastCheck.run(checkCall, () =>
      withOwnSignal(signal, (own) => client.callTool({ name: tool, arguments: input }, undefined, { signal: own, timeout: entry.server.timeoutMs })),
    );
    const reply = CallResult.parse(await answer.finally(() => (ended = true)));
    if (reply.isError) return { status: 'error', output: this.#render(reply) };
    const mismatch = outputSchema ? this.#mismatch(entry.name, tool, outputSchema, reply.structuredContent) : null;
    if (mismatch !== null) return { status: 'error', output: this.#render(reply, `The tool ran, but its result does not match its output schema: ${mismatch}\n`) };
    return { status: 'ok', output: this.#render(reply) };
  }

  async #withConnection<T>(entry: Entry, work: (connection: Connection) => Promise<T>, mayRepeat = () => true): Promise<T> {
    const connecting = this.#connect(entry);
    const connection = await connecting;
    connection.users++;
    try {
      return await work(connection);
    } catch (error) {
      connection.listing = null;
      if (error instanceof TypeError) entry.server.failed?.(error);
      const sessionLost = error instanceof StreamableHTTPError && error.code === 404 && connection.client.transport?.sessionId !== undefined;
      if (!sessionLost || !mayRepeat()) throw error;
      if (entry.connecting === connecting) entry.connecting = null;
      await this.#retire(entry, connection);
    } finally {
      connection.users--;
      if (connection.users === 0 && entry.replaced.delete(connection)) await connection.client.close();
    }
    return this.#withConnection(entry, work, () => false);
  }

  async #retire(entry: Entry, connection: Connection): Promise<void> {
    delete connection.client.onclose;
    if (connection.users === 0) await connection.client.close();
    else entry.replaced.add(connection);
  }

  #mismatch(server: string, tool: string, schema: OutputSchema, result: unknown): string | null {
    try {
      return withinTime(() => mismatchOf(result, schema), RESULT_CHECK_MS);
    } catch (error) {
      this.#log.error('MCP tool has an output schema that cannot be used, so its result is not checked', { server, tool, ...describeError(error) });
      return null;
    }
  }

  async #currentListing(entry: Entry, connection: Connection, signal: AbortSignal): Promise<Listing> {
    for (;;) {
      signal.throwIfAborted();
      const asked = (connection.listing ??= this.#startListing(entry, connection, signal));
      try {
        const listing = await asked;
        if (connection.listing === asked) return listing;
      } catch (error) {
        if (connection.listing === asked) throw error;
      }
    }
  }

  #startListing(entry: Entry, connection: Connection, signal: AbortSignal): Promise<Listing> {
    const started = this.#listServer(entry, connection.client, signal).then((listing) => {
      if (connection.listing !== started) return listing;
      connection.wasListed = true;
      if (!signal.aborted) {
        entry.hints = new Map(listing.listed.map(({ name, description, annotations }) => [name, { description, annotations }]));
        const reads = readOnlyNames(listing.listed);
        entry.reads = reads;
        if (this.#entries.get(entry.name) === entry) {
          this.#onListing?.(entry.name, new Map(listing.listed.map(({ name }) => [`mcp__${entry.name}__${name}`, reads.has(name)])));
        }
        entry.server.listed?.(listing.listed.map(({ name, description, readOnly }) => ({ name, description, readOnly })));
      }
      return listing;
    });
    return started;
  }

  async #listServer({ name: serverName, server }: Entry, client: Client, signal: AbortSignal): Promise<Listing> {
    const outputSchemas = new Map<string, OutputSchema>();
    const specs: ToolSpec[] = [];
    const listed: ListedTool[] = [];
    let cursor: string | undefined;
    let pages = 0;
    let size = 0;
    do {
      if (++pages > MAX_TOOL_PAGES) throw new Error(`the tool list has more than ${MAX_TOOL_PAGES} pages`);
      const params = cursor === undefined ? {} : { cursor };
      const page = await lastCheck.run(
        () => signal.throwIfAborted(),
        () => withOwnSignal(signal, (own) => client.request({ method: 'tools/list', params }, ListToolsResultSchema, { timeout: server.connectTimeoutMs, signal: own })),
      );
      size += Buffer.byteLength(JSON.stringify(page));
      if (size > MAX_TOOL_LIST_BYTES) throw new Error(`the tool list is larger than ${MAX_TOOL_LIST_BYTES} bytes`);
      for (const tool of page.tools) {
        if (tool.outputSchema) outputSchemas.set(tool.name, tool.outputSchema);
        const name = `mcp__${serverName}__${tool.name}`;
        if (!TOOL_NAME.test(name) || name.length > MAX_TOOL_NAME) {
          this.#log.error('MCP tool name is not usable, so it is left out', { server: serverName, tool: tool.name });
          continue;
        }
        specs.push({ name, description: tool.description ?? '', inputSchema: tool.inputSchema });
        listed.push({ name: tool.name, annotations: tool.annotations, description: tool.description ?? '', readOnly: tool.annotations?.readOnlyHint === true });
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return { specs, listed, outputSchemas };
  }

  #connect(entry: Entry): Promise<Connection> {
    if (entry.connecting) return entry.connecting;
    const forget = () => {
      if (entry.connecting === connecting) entry.connecting = null;
    };
    const connecting = this.#open(entry, () => {
      forget();
      if (!entry.closing.signal.aborted) entry.server.failed?.(new Error('the MCP server closed the connection'));
    });
    entry.connecting = connecting;
    connecting.catch(forget);
    return connecting;
  }

  async #open({ name, server, closing, permits }: Entry, onClose: () => void): Promise<Connection> {
    closing.signal.throwIfAborted();
    if (this.#entries.get(name)?.server !== server) throw new Error(`the MCP server ${name} has a new sign-in; try again`);
    const transport = await server.open();
    if (transport instanceof StdioClientTransport && transport.stderr) this.#logStderr(name, transport.stderr as Readable);
    const client = new Client({ name: 'agentd', version: '0.1.0' });
    const connection: Connection = { client, listing: null, wasListed: false, users: 0 };
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
      connection.listing = null;
      if (connection.wasListed) for (const permit of permits) if (permit.connection === connection) permit.refusal ??= TOOLS_CHANGED;
    });
    try {
      await beforeDeadline(server.connectTimeoutMs, closing.signal, () => client.connect(transport, { timeout: server.connectTimeoutMs }));
    } catch (error) {
      await client.close();
      throw error;
    }
    client.onclose = () => {
      if (!closing.signal.aborted) this.#log.info('MCP server closed the connection', { server: name });
      onClose();
    };
    this.#log.info('MCP server connected', { server: name });
    return connection;
  }

  #logStderr(server: string, stderr: Readable): void {
    let text = '';
    let quiet: NodeJS.Timeout | undefined;
    const write = (clean: string) => clean && this.#log.info('MCP server wrote to stderr', { server, reason: clean });
    const flush = () => {
      clearTimeout(quiet);
      write(this.#secrets.redact(text));
      text = '';
    };
    stderr.setEncoding('utf8');
    stderr.on('data', (chunk: string) => {
      text += chunk;
      if (text.length > this.#config.outputLimitBytes + this.#secrets.longestForm) {
        const { clean, unfinished } = this.#secrets.redactCut(text);
        write(clean);
        text = unfinished;
      }
      clearTimeout(quiet);
      quiet = setTimeout(flush, STDERR_QUIET_MS);
    });
    stderr.on('close', flush);
  }

  #render(reply: z.infer<typeof CallResult>, prefix = ''): string {
    const parts = reply.content.map((block) => (block.type === 'text' ? (block.text ?? '') : `[${block.type} content left out]`));
    const text = parts.length > 0 ? parts.join('\n') : JSON.stringify(reply.structuredContent ?? null);
    return renderText(prefix + text, this.#config.outputLimitBytes, this.#secrets);
  }
}
