import type { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { z } from 'zod';
import type { Config, McpServerConfig } from './config.js';
import { errorMessage, type Logger } from './logger.js';
import { renderText } from './output.js';
import { ownerEnv } from './process.js';
import type { ToolSpec } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Tool } from './tools.js';

const TOOL_NAME = /^mcp__([A-Za-z0-9-]+)__([A-Za-z0-9_-]+)$/;
const MAX_TOOL_NAME = 128;
const MAX_TOOL_PAGES = 100;
const STDERR_QUIET_MS = 200;
const Arguments = z.record(z.string(), z.unknown());
const CallResult = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().default(false),
});

type OutputSchema = Record<string, unknown>;
type Connection = { client: Client; outputSchemas: Map<string, OutputSchema> | null };
type ResultCheck = (result: unknown) => string | null;

function compileCheck({ $async: _, ...schema }: OutputSchema): ResultCheck {
  const ajv = new Ajv2020({ strict: false, validateSchema: false, allErrors: true, logger: false });
  const validate = ajv.compile(schema);
  return (result) => (validate(result) ? null : ajv.errorsText(validate.errors));
}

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

export class McpServers {
  readonly #config: Config;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #clients = new Map<string, Promise<Connection>>();
  readonly #closing = new AbortController();

  constructor(deps: { config: Config; secrets: Secrets; log: Logger }) {
    this.#config = deps.config;
    this.#secrets = deps.secrets;
    this.#log = deps.log;
  }

  find(name: string): Tool | null {
    const [, serverName = '', toolName = ''] = TOOL_NAME.exec(name) ?? [];
    const server = Object.hasOwn(this.#config.mcpServers, serverName) ? this.#config.mcpServers[serverName] : undefined;
    if (!server) return null;
    return {
      access: server.safeTools.includes(toolName) ? 'safe' : 'needs_approval',
      approvalReason: `calls ${toolName} on the MCP server ${serverName}`,
      check: (input) => void Arguments.parse(input),
      run: async (input, { signal }) => {
        const connection = await this.#connect(serverName, server);
        if (!connection.outputSchemas) await this.#listServer(serverName, server);
        const mismatchIn = this.#resultCheck(serverName, toolName, connection.outputSchemas?.get(toolName));
        const reply = CallResult.parse(
          await withOwnSignal(signal, (own) =>
            connection.client.callTool({ name: toolName, arguments: Arguments.parse(input) }, undefined, { signal: own, timeout: server.timeoutMs }),
          ),
        );
        if (reply.isError) return { status: 'error', output: this.#render(reply) };
        const mismatch = mismatchIn(reply.structuredContent);
        if (mismatch !== null) return { status: 'error', output: this.#render(reply, `The tool ran, but its result does not match its output schema: ${mismatch}\n`) };
        return { status: 'ok', output: this.#render(reply) };
      },
    };
  }

  async listTools(): Promise<ToolSpec[]> {
    const lists = await Promise.all(
      Object.entries(this.#config.mcpServers).map(async ([name, server]) => {
        try {
          return await this.#listServer(name, server);
        } catch (error) {
          this.#log.error('MCP server is unavailable, so its tools are left out', { server: name, error: errorMessage(error) });
          return [];
        }
      }),
    );
    return lists.flat();
  }

  async close(): Promise<void> {
    this.#closing.abort();
    await Promise.allSettled([...this.#clients.values()].map(async (connection) => (await connection).client.close()));
  }

  #resultCheck(server: string, tool: string, schema: OutputSchema | undefined): ResultCheck {
    try {
      if (schema) return compileCheck(schema);
    } catch (error) {
      this.#log.error('MCP tool has an output schema that cannot be used, so its result is not checked', { server, tool, error: errorMessage(error) });
    }
    return () => null;
  }

  async #listServer(serverName: string, server: McpServerConfig): Promise<ToolSpec[]> {
    const connection = await this.#connect(serverName, server);
    const outputSchemas = new Map<string, OutputSchema>();
    const specs: ToolSpec[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      if (++pages > MAX_TOOL_PAGES) throw new Error(`the tool list has more than ${MAX_TOOL_PAGES} pages`);
      const params = cursor === undefined ? {} : { cursor };
      const page = await withOwnSignal(this.#closing.signal, (signal) =>
        connection.client.request({ method: 'tools/list', params }, ListToolsResultSchema, { timeout: server.timeoutMs, signal }),
      );
      for (const tool of page.tools) {
        if (tool.outputSchema) outputSchemas.set(tool.name, tool.outputSchema);
        const name = `mcp__${serverName}__${tool.name}`;
        if (TOOL_NAME.test(name) && name.length <= MAX_TOOL_NAME) specs.push({ name, description: tool.description ?? '', inputSchema: tool.inputSchema });
        else this.#log.error('MCP tool name is not usable, so it is left out', { server: serverName, tool: tool.name });
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    connection.outputSchemas = outputSchemas;
    return specs;
  }

  #connect(name: string, server: McpServerConfig): Promise<Connection> {
    const existing = this.#clients.get(name);
    if (existing) return existing;
    const forget = () => {
      if (this.#clients.get(name) === connecting) this.#clients.delete(name);
    };
    const connecting = this.#open(name, server, forget);
    this.#clients.set(name, connecting);
    connecting.catch(forget);
    return connecting;
  }

  async #open(name: string, server: McpServerConfig, onClose: () => void): Promise<Connection> {
    this.#closing.signal.throwIfAborted();
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...this.#secrets.inject(server.env), ...ownerEnv(this.#config.home, `mcp:${name}`) },
      cwd: this.#config.workspace,
      stderr: 'pipe',
    });
    if (transport.stderr) this.#logStderr(name, transport.stderr as Readable);
    const client = new Client({ name: 'agentd', version: '0.1.0' });
    client.onclose = onClose;
    await withOwnSignal(this.#closing.signal, (signal) => client.connect(transport, { timeout: server.timeoutMs, signal }));
    return { client, outputSchemas: null };
  }

  #logStderr(server: string, stderr: Readable): void {
    const limit = this.#config.outputLimitBytes + this.#secrets.longestForm;
    let text = '';
    let quiet: NodeJS.Timeout | undefined;
    const write = (clean: string) => clean && this.#log.info('MCP server wrote to stderr', { server, text: clean });
    const flush = () => {
      clearTimeout(quiet);
      write(this.#secrets.redact(text));
      text = '';
    };
    stderr.setEncoding('utf8');
    stderr.on('data', (chunk: string) => {
      text += chunk;
      if (text.length > limit) {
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
