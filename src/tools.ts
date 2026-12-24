import { delimiter } from 'node:path';
import { z } from 'zod';
import type { Config } from './config.js';
import type { McpServers } from './mcp.js';
import type { MemoryStore } from './memory.js';
import { render } from './output.js';
import { runCommand, type Captured } from './process.js';
import type { ToolSpec } from './provider.js';
import type { Secrets } from './secrets.js';
import type { Workspace } from './workspace.js';

export type ToolOutput = { status: 'ok' | 'error'; output: string };
export type ToolContext = { sessionId: string; callId: string; signal: AbortSignal };

export type Tool = {
  access: 'safe' | 'needs_approval';
  approvalReason: string;
  check(input: unknown): void;
  run(input: unknown, context: ToolContext): Promise<ToolOutput>;
};

export type BuiltInTool = Tool & { spec: ToolSpec };

function defineTool<Schema extends z.ZodType>(definition: {
  name: string;
  description: string;
  schema: Schema;
  access: Tool['access'];
  approvalReason?: string;
  check?(input: z.infer<Schema>): void;
  run(input: z.infer<Schema>, context: ToolContext): Promise<ToolOutput>;
}): BuiltInTool {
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

const COMMAND_TOOLS = [
  {
    name: 'run_command',
    network: false,
    networkNote: 'It has no network. If the program needs one, call run_command_with_network instead.',
    approvalReason: 'runs a program',
  },
  {
    name: 'run_command_with_network',
    network: true,
    networkNote: 'It can use the network, and the user is told so when they are asked to approve the call. If the program does not need the network, call run_command instead.',
    approvalReason: 'runs a program with network access: the internet, your local network and services on this computer',
  },
];

export class ToolRegistry {
  readonly #builtIn: Map<string, BuiltInTool>;
  readonly #mcp: McpServers;

  constructor(builtIn: BuiltInTool[], mcp: McpServers) {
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

export function builtInTools(deps: { config: Config; workspace: Workspace; secrets: Secrets; memory: MemoryStore; canRunCommands: boolean }): BuiltInTool[] {
  const { config, workspace, secrets, memory, canRunCommands } = deps;
  const captureBytes = () => config.outputLimitBytes + secrets.longestForm;
  const show = (captured: Captured) => render(captured, config.outputLimitBytes, secrets);
  const path = z.string().min(1).describe('Path relative to the workspace');

  return [
    defineTool({
      name: 'read_file',
      description: `Read a text file in the workspace. Returns at most ${config.outputLimitBytes} bytes.`,
      schema: z.strictObject({ path }),
      access: 'safe',
      check: (input) => void workspace.resolve(input.path),
      run: async (input) => ({ status: 'ok', output: show(await workspace.read(input.path, captureBytes())) }),
    }),
    defineTool({
      name: 'list_files',
      description: 'List one directory in the workspace. Directory names end with a slash.',
      schema: z.strictObject({ path: path.default('.') }),
      access: 'safe',
      check: (input) => void workspace.resolve(input.path),
      run: async (input) => {
        const bytes = Buffer.from((await workspace.list(input.path)).join('\n'));
        return { status: 'ok', output: show({ bytes: bytes.subarray(0, captureBytes()), truncated: bytes.length > captureBytes() }) };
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
    ...(canRunCommands
      ? COMMAND_TOOLS.map(({ name, network, networkNote, approvalReason }) =>
        defineTool({
          name,
          description: `Run one program in the workspace. There is no shell: pass each argument separately. The program sees the workspace, the system programs in /usr, and an empty /tmp that is deleted afterwards. It can write only to the workspace and /tmp. ${networkNote} It gets no input, and everything it starts is killed when it exits or after ${config.commandTimeoutMs} ms.`,
          schema: z.strictObject({
            program: z.string().min(1).describe('A program on PATH, or a path relative to the working directory'),
            args: z.array(z.string()).default([]),
            cwd: path.default('.'),
            env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).default({}).describe('Extra environment variables. Pass secrets here.'),
            timeoutMs: z.number().int().positive().max(config.commandTimeoutMs).default(config.commandTimeoutMs),
          }),
          access: 'needs_approval',
          approvalReason,
          check: (input) => checkCommand(workspace, input),
          run: async (input, context) => {
            const { cwd, program } = checkCommand(workspace, input);
            const result = await runCommand({
              program,
              args: input.args,
              cwd,
              env: { PATH: process.env.PATH ?? ['/usr/bin', '/bin'].join(delimiter), HOME: workspace.root, LANG: 'C.UTF-8', ...input.env },
              home: config.home,
              workspace: workspace.root,
              network,
              timeoutMs: input.timeoutMs,
              captureBytes: captureBytes(),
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
        )
      : []),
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

function checkCommand(workspace: Workspace, input: { program: string; cwd: string }) {
  const cwd = workspace.resolve(input.cwd);
  return { cwd, program: input.program.includes('/') ? workspace.resolve(input.program, cwd) : input.program };
}
