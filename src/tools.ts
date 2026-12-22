import { delimiter } from 'node:path';
import { z } from 'zod';
import type { Config } from './config.js';
import type { McpServers } from './mcp.js';
import type { MemoryStore } from './memory.js';
import { runCommand, type Captured } from './process.js';
import type { ToolSpec } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Workspace } from './workspace.js';

export type ToolOutput = { status: 'ok' | 'error'; output: string };
export type ToolContext = { sessionId: string; callId: string; signal: AbortSignal };

export type Tool = {
  spec: ToolSpec;
  access: 'safe' | 'needs_approval';
  approvalReason: string;
  check(input: unknown): void;
  run(input: unknown, context: ToolContext): Promise<ToolOutput>;
};

function defineTool<Schema extends z.ZodType>(definition: {
  name: string;
  description: string;
  schema: Schema;
  access: Tool['access'];
  approvalReason?: string;
  check?(input: z.infer<Schema>): void;
  run(input: z.infer<Schema>, context: ToolContext): Promise<ToolOutput>;
}): Tool {
  const { schema } = definition;
  const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' });
  return {
    spec: { name: definition.name, description: definition.description, inputSchema },
    access: definition.access,
    approvalReason: definition.approvalReason ?? '',
    check: (input) => {
      const parsed = schema.parse(input);
      definition.check?.(parsed);
    },
    run: (input, context) => definition.run(schema.parse(input), context),
  };
}

export class ToolRegistry {
  readonly #builtIn: Map<string, Tool>;
  readonly #mcp: McpServers;

  constructor(builtIn: Tool[], mcp: McpServers) {
    this.#builtIn = new Map(builtIn.map((tool) => [tool.spec.name, tool]));
    this.#mcp = mcp;
  }

  find(name: string): Tool | null {
    return this.#builtIn.get(name) ?? this.#mcp.find(name);
  }

  async specs(): Promise<ToolSpec[]> {
    return [...[...this.#builtIn.values()].map((tool) => tool.spec), ...(await this.#mcp.listTools())];
  }
}

export function truncate(captured: Captured, limit: number, secrets: Secrets): string {
  const text = captured.bytes.toString('utf8');
  const clean = captured.truncated ? secrets.redactCut(text.replace(/\uFFFD+$/, '')) : secrets.redact(text);
  if (!captured.truncated && clean.length <= limit) return clean;
  return `${clean.slice(0, limit)}\n[output cut]`;
}

export function builtInTools(deps: { config: Config; workspace: Workspace; secrets: Secrets; memory: MemoryStore }): Tool[] {
  const { config, workspace, secrets, memory } = deps;
  const captureBytes = config.outputLimitBytes + secrets.longestForm;
  const show = (captured: Captured) => truncate(captured, config.outputLimitBytes, secrets);
  const path = z.string().min(1).describe('Path relative to the workspace');

  return [
    defineTool({
      name: 'read_file',
      description: `Read a text file in the workspace. Returns at most ${config.outputLimitBytes} characters.`,
      schema: z.strictObject({ path }),
      access: 'safe',
      check: (input) => void workspace.resolve(input.path),
      run: async (input) => ({ status: 'ok', output: show(await workspace.read(input.path, captureBytes)) }),
    }),
    defineTool({
      name: 'list_files',
      description: 'List one directory in the workspace. Directory names end with a slash.',
      schema: z.strictObject({ path: path.default('.') }),
      access: 'safe',
      check: (input) => void workspace.resolve(input.path),
      run: async (input) => {
        const bytes = Buffer.from((await workspace.list(input.path)).join('\n'));
        return { status: 'ok', output: show({ bytes: bytes.subarray(0, captureBytes), truncated: bytes.length > captureBytes }) };
      },
    }),
    defineTool({
      name: 'write_file',
      description: 'Create or replace a text file in the workspace. Missing parent directories are created.',
      schema: z.strictObject({ path, content: z.string() }),
      access: 'needs_approval',
      approvalReason: 'writes a file',
      check: (input) => void workspace.resolve(input.path),
      run: async (input) => {
        await workspace.write(input.path, input.content);
        return { status: 'ok', output: `wrote ${Buffer.byteLength(input.content)} bytes to ${input.path}` };
      },
    }),
    defineTool({
      name: 'run_command',
      description: `Run one program in the workspace. There is no shell: pass each argument separately. The program gets no input, and everything it starts is killed when it exits or after ${config.commandTimeoutMs} ms.`,
      schema: z.strictObject({
        program: z.string().min(1).describe('A program on PATH, or a path relative to the working directory'),
        args: z.array(z.string()).default([]),
        cwd: path.default('.'),
        env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}).describe('Extra environment variables. Pass secrets here.'),
        timeoutMs: z.number().int().positive().max(config.commandTimeoutMs).default(config.commandTimeoutMs),
      }),
      access: 'needs_approval',
      approvalReason: 'runs a program',
      check: (input) => checkCommand(workspace, input),
      run: async (input, context) => {
        const { cwd, program } = checkCommand(workspace, input);
        const result = await runCommand({
          program,
          args: input.args,
          cwd,
          env: { PATH: process.env.PATH ?? ['/usr/bin', '/bin'].join(delimiter), HOME: workspace.root, LANG: 'C.UTF-8', ...input.env },
          home: config.home,
          owner: context.callId,
          timeoutMs: input.timeoutMs,
          captureBytes,
          signal: context.signal,
        });
        const { outcome } = result;
        const summary =
          outcome.kind === 'exited' ? `exit code ${outcome.code}` : outcome.kind === 'timed_out' ? `killed after ${input.timeoutMs} ms` : `killed by ${outcome.signal}`;
        return {
          status: outcome.kind === 'exited' && outcome.code === 0 ? 'ok' : 'error',
          output: `${summary}\nstdout:\n${show(result.stdout)}\nstderr:\n${show(result.stderr)}`,
        };
      },
    }),
    defineTool({
      name: 'remember',
      description: 'Save one short fact about the user or their work. It is shown to you in every later session.',
      schema: z.strictObject({ fact: z.string().trim().min(1).max(500) }),
      access: 'needs_approval',
      approvalReason: 'adds to long-term memory, which every later session reads',
      run: async (input, context) => {
        memory.add(secrets.redact(input.fact), context.sessionId, context.callId);
        return { status: 'ok', output: 'saved' };
      },
    }),
  ];
}

function checkCommand(workspace: Workspace, input: { program: string; args: string[]; cwd: string }) {
  const cwd = workspace.resolve(input.cwd);
  for (const argument of input.args) workspace.checkArgument(argument, cwd);
  return { cwd, program: input.program.includes('/') ? workspace.resolve(input.program, cwd) : input.program };
}
