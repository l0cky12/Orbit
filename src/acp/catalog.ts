import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { isInside, realPath, writePrivateJson } from '../config.js';
import known from './agents.json' with { type: 'json' };

const FILE = 'acp-agents.json';
const Args = z.array(z.string().max(1_000).refine((arg) => !arg.includes('\0'), 'Arguments cannot contain NUL')).max(50);
const Directory = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/, 'Choose a single folder name within the sandbox.');
const Accent = z.string().regex(/^#[a-fA-F0-9]{6}$/);
// Only ordinary preferences may live in the catalog. Account credentials use the encrypted key store.
const Environment = z.partialRecord(z.enum(['ACP_REGION', 'ACP_MODEL', 'LANG', 'TZ', 'NO_COLOR']), z.string().max(128).regex(/^[a-zA-Z0-9_+.@:/-]+$/));
const Env = z.record(z.string(), z.string());
/** A version is required, so that the program does not change without the user. npm takes anything that is not quite a version for a tag, which can move, or for a file. */
const NpmPackage = z.string().regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/, 'must be an npm package with its version, such as my-agent@1.2.3')
  .refine((spec) => !/\.(?:tgz|tar|tar\.gz)$/i.test(spec), 'must not be a file');
const Build = z.object({ url: z.url({ protocol: /^https$/ }), sha256: z.string().regex(/^[0-9a-f]{64}$/), cmd: z.string(), args: Args });

const Agent = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,50}$/),
  name: z.string().trim().min(1).max(60),
  disabled: z.boolean().default(false),
  accent: Accent.optional(),
  directory: Directory.optional(),
  version: z.string().nullable(),
  // Older catalogs locate packages by version alone. A new package must never select the previous one's dependencies.
  installId: z.uuid().optional(),
  description: z.string(),
  website: z.string().nullable().default(null),
  brand: z.string(),
  npm: z.object({ packages: z.array(NpmPackage).min(1), args: Args, env: Env }).optional(),
  builds: z.partialRecord(z.enum(['x64', 'arm64']), Build).optional(),
  /** A program that is already on this computer. */
  program: z.object({ path: z.string().refine(isAbsolute, 'must be an absolute path'), args: Args }).optional(),
  env: Env.default({}),
  key: z.object({ variable: z.string().regex(/^[A-Z][A-Z0-9_]*$/), name: z.string() }).optional(),
  signIn: z.object({
    method: z.string().optional(),
    command: Args.optional(),
    /** Missing for an agent that the user added, whose pages nobody has checked. */
    domains: z.array(z.string()).optional(),
    /** The page works on another device, so it can also sign in a server. */
    isRemote: z.boolean().default(false),
  }).optional(),
  worksSignedOut: z.boolean().default(false),
  isCustom: z.boolean().default(false),
});
export type Agent = z.infer<typeof Agent>;

/** These would change what runs in the sandbox before the agent does. */
const LOADER_VARIABLE = /^(?:PATH|HOME|BROWSER|LD_.*|DYLD_.*|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONSTARTUP|BASH_ENV|ENV|AGENTD_.*)$/;

export const NewAgent = z.strictObject({
  name: Agent.shape.name,
  accent: Accent.optional(),
  directory: Directory.optional(),
  environment: Environment.default({}),
  /** An npm package with its version, or the absolute path of a program. */
  command: z.string().trim().min(1).max(500),
  args: Args.default([]),
  keyVariable: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be the name of an environment variable in capitals').refine((name) => !LOADER_VARIABLE.test(name), 'is not a name for an API key').optional(),
}).refine(({ keyVariable, environment }) => !keyVariable || !Object.hasOwn(environment, keyVariable), 'Use a separate variable for the API key.').transform((input, context) => {
  if (isAbsolute(input.command)) return { ...input, program: input.command };
  const spec = NpmPackage.safeParse(input.command);
  if (spec.success) return { ...input, npm: spec.data };
  context.addIssue('Enter an npm package with its version, such as my-agent@1.2.3, or the full path of a program.');
  return z.NEVER;
});
export type NewAgent = z.infer<typeof NewAgent>;

export const AgentAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.enum(['disable', 'enable', 'test']) }),
  z.strictObject({ action: z.literal('edit'), config: NewAgent }),
]);
export type AgentAction = z.infer<typeof AgentAction>;

export function configurationOf(agent: Agent) {
  if (!agent.isCustom) return undefined;
  const command = agent.program?.path ?? agent.npm?.packages[0];
  if (!command) return undefined;
  return {
    command, name: agent.name, args: agent.program?.args ?? agent.npm?.args ?? [],
    accent: agent.accent, directory: agent.directory, disabled: agent.disabled,
    environment: agent.env, keyVariable: agent.key?.variable,
  };
}

const KIND = 'acp-';
export const kindOf = ({ id }: Agent) => `${KIND}${id}`;
export const isAgentKind = (kind: string) => kind.startsWith(KIND);

const Offered = z.array(Agent).parse(known);

const PRIVATE_FOLDERS = ['/', '/etc', '/home', '/root', '/tmp', '/var', '/run', '/proc', '/sys', '/dev'];

/** What the sandbox must show of a program: the modules around a script, or the folder of a binary. `own` are the folders of agentd. */
export function folderOf(program: string, own: string[]): string {
  const file = realPath(program);
  const modules = file.lastIndexOf('/node_modules/');
  const folder = modules > 0 ? file.slice(0, modules + '/node_modules'.length) : dirname(file);
  const ownFolders = own.map(realPath);
  if (PRIVATE_FOLDERS.includes(folder) || [realPath(homedir()), ...ownFolders].some((path) => isInside(folder, path)) || ownFolders.some((path) => isInside(path, folder))) {
    throw new Error(`The agent could read everything in ${folder}. Move its program to a folder of its own.`);
  }
  return folder;
}

export class AgentCatalog {
  readonly #path: string;
  readonly #own: string[];
  #added: Agent[];

  constructor(home: string, own: string[]) {
    this.#path = join(home, FILE);
    this.#own = own;
    this.#added = existsSync(this.#path) ? z.array(Agent).parse(JSON.parse(readFileSync(this.#path, 'utf8'))) : [];
  }

  /** The sandbox needs Linux, and nothing runs an agent without it. */
  list(): Agent[] {
    return process.platform === 'linux' ? [...Offered.filter(({ npm, builds }) => npm ?? builds?.[process.arch as 'x64']), ...this.#added] : [];
  }

  find(kind: string): Agent | undefined {
    return this.list().find((agent) => kindOf(agent) === kind);
  }

  add(input: NewAgent): Agent {
    const { name } = input;
    if (process.platform !== 'linux') throw new Error('Agents of your own need Skydocked on Linux.');
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
    const taken = (id: string) => this.list().some((agent) => agent.id === id);
    let id = `my-${base}`;
    for (let i = 2; taken(id); i++) id = `my-${base}-${i}`;
    return this.#write(id, input, false);
  }

  edit(agent: Agent, input: NewAgent): void {
    this.#write(agent.id, input, agent.disabled);
  }

  disable(agent: Agent, disabled: boolean): void {
    this.#save(this.#added.map((each) => each === agent ? { ...each, disabled } : each));
  }

  #write(id: string, { name, args, keyVariable, directory, accent, environment, ...from }: NewAgent, disabled: boolean): Agent {
    if ('program' in from) folderOf(from.program, this.#own);
    const previous = this.#added.find((each) => each.id === id);
    const installId = 'npm' in from && previous?.npm?.packages[0] === from.npm ? previous.installId : randomUUID();
    const agent = Agent.parse({
      id, name, disabled, directory, accent, env: environment, version: null, description: 'You added this agent', brand: `${KIND}${id}`, isCustom: true,
      ...('npm' in from ? { installId, npm: { packages: [from.npm], args, env: {} } } : { program: { path: from.program, args } }),
      ...(keyVariable && { key: { variable: keyVariable, name: `${name} API key` } }),
    });
    this.#save([...this.#added.filter((each) => each.id !== id), agent]);
    return agent;
  }

  /** What the agent said about itself when it first ran. */
  learn(agent: Agent, found: Pick<Agent, 'signIn' | 'worksSignedOut'>): void {
    this.#save(this.#added.map((each) => (each === agent ? { ...each, ...found } : each)));
  }

  remove(agent: Agent): void {
    this.#save(this.#added.filter(({ id }) => id !== agent.id));
  }

  #save(agents: Agent[]): void {
    writePrivateJson(this.#path, agents);
    this.#added = agents;
  }
}
