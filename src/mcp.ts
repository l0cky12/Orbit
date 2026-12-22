import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Config, McpServerConfig } from './config.js';
import { errorMessage, type Logger } from './logger.js';
import { render } from './output.js';
import { ownerEnv } from './process.js';
import type { ToolSpec } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Tool } from './tools.js';

const TOOL_NAME = /^mcp__([A-Za-z0-9-]+)__([A-Za-z0-9_-]+)$/;
const MAX_TOOL_NAME = 128;
const Arguments = z.record(z.string(), z.unknown());
const CallResult = z.object({
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).default([]),
  structuredContent: z.unknown().optional(),
  isError: z.boolean().default(false),
});

export class McpServers {
  readonly #config: Config;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #clients = new Map<string, Promise<Client>>();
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
        const client = await this.#connect(serverName, server);
        const reply = CallResult.parse(
          await client.callTool({ name: toolName, arguments: Arguments.parse(input) }, undefined, { signal, timeout: server.timeoutMs }),
        );
        return { status: reply.isError ? 'error' : 'ok', output: this.#render(reply) };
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
    await Promise.allSettled([...this.#clients.values()].map(async (client) => (await client).close()));
  }

  async #listServer(serverName: string, server: McpServerConfig): Promise<ToolSpec[]> {
    const client = await this.#connect(serverName, server);
    const specs: ToolSpec[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.request({ method: 'tools/list', params: cursor === undefined ? {} : { cursor } }, ListToolsResultSchema, {
        timeout: server.timeoutMs,
        signal: this.#closing.signal,
      });
      for (const tool of page.tools) {
        const name = `mcp__${serverName}__${tool.name}`;
        if (TOOL_NAME.test(name) && name.length <= MAX_TOOL_NAME) specs.push({ name, description: tool.description ?? '', inputSchema: tool.inputSchema });
        else this.#log.error('MCP tool name is not usable, so it is left out', { server: serverName, tool: tool.name });
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
    return specs;
  }

  #connect(name: string, server: McpServerConfig): Promise<Client> {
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

  async #open(name: string, server: McpServerConfig, onClose: () => void): Promise<Client> {
    this.#closing.signal.throwIfAborted();
    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: { ...this.#secrets.inject(server.env), ...ownerEnv(this.#config.home, `mcp:${name}`) },
      cwd: this.#config.workspace,
      stderr: 'pipe',
    });
    if (transport.stderr) {
      createInterface({ input: transport.stderr as Readable }).on('line', (line) => this.#log.info('MCP server wrote to stderr', { server: name, line }));
    }
    const client = new Client({ name: 'agentd', version: '0.1.0' });
    client.onclose = onClose;
    await client.connect(transport, { timeout: server.timeoutMs, signal: this.#closing.signal });
    return client;
  }

  #render(reply: z.infer<typeof CallResult>): string {
    const parts = reply.content.map((block) => (block.type === 'text' ? (block.text ?? '') : `[${block.type} content left out]`));
    const text = parts.length > 0 ? parts.join('\n') : JSON.stringify(reply.structuredContent ?? null);
    return render({ bytes: Buffer.from(text), truncated: false }, this.#config.outputLimitBytes, this.#secrets);
  }
}
