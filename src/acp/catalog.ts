import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { isInside, realPath, writePrivateJson } from '../config.js';
import known from './agents.json' with { type: 'json' };

const FILE = 'acp-agents.json';
const Args = z.array(z.string().max(1_000).refine((value) => !value.includes('\0'), 'An argument cannot contain a null byte.')).max(50);
const Folder = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_ .-]{0,79}$/, 'Choose a single folder name inside the sandbox.');
const Accent = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Preferences = z.strictObject({
  LANG: z.string().regex(/^[a-zA-Z0-9_.-]{1,48}$/).optional(),
  NO_COLOR: z.literal('1').optional(),
});
const Env = z.record(z.string(), z.string());
/** A version is required, so that the program does not change without the user. npm takes anything that is not quite a version for a tag, which can move, or for a file. */
const NpmPackage = z.string().regex(/^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/, 'must be an npm package with its version, such as my-agent@1.2.3')
  .refine((spec) => !/\.(?:tgz|tar|tar\.gz)$/i.test(spec), 'must not be a file');
const Build = z.object({ url: z.url({ protocol: /^https$/ }), sha256: z.string().regex(/^[0-9a-f]{64}$/), cmd: z.string(), args: Args });

const Agent = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,50}$/),
  name: z.string().trim().min(1).max(60),
  version: z.string().nullable(),
  description: z.string(),
  website: z.string().nullable().default(null),
  brand: z.string(),
  npm: z.object({ packages: z.array(NpmPackage).min(1), args: Args, env: Env }).optional(),
  builds: z.partialRecord(z.enum(['x64', 'arm64']), Build).optional(),
  /** A program that is already on this computer. */
  program: z.object({ path: z.string().refine(isAbsolute, 'must be an absolute path'), args: Args }).optional(),
  env: Env.default({}),
  folder: Folder.optional(),
  accent: Accent.optional(),
  disabled: z.boolean().default(false),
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

const CustomId = z.string().regex(/^acp-my-[a-z0-9-]{1,48}$/);
const Settings = z.strictObject({
  provider: CustomId.optional(),
  folder: Folder.optional(),
  accent: Accent.optional(),
  env: Preferences.optional(),
  name: Agent.shape.name,
  /** An npm package with its version, or the absolute path of a program. */
  command: z.string().trim().min(1).max(500).refine((value) => !value.includes('\0'), 'Enter a valid path.'),
  args: Args.default([]),
  keyVariable: z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be the name of an environment variable in capitals').refine((name) => !LOADER_VARIABLE.test(name), 'is not a name for an API key').optional(),
}).transform((input, context) => {
  if (isAbsolute(input.command)) return { ...input, program: input.command };
  const spec = NpmPackage.safeParse(input.command);
  if (spec.success) return { ...input, npm: spec.data };
  context.addIssue('Enter an npm package with its version, such as my-agent@1.2.3, or the full path of a program.');
  return z.NEVER;
});
const Action = z.strictObject({ provider: CustomId, action: z.enum(['disable', 'enable', 'test']) });
export const NewAgent = z.unknown().transform((input, context) => {
  const schema = input && typeof input === 'object' && 'action' in input ? Action : Settings;
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  context.addIssue(z.prettifyError(parsed.error));
  return z.NEVER;
});
export type NewAgent = z.infer<typeof NewAgent>;

export function configurationOf(agent: Agent): z.input<typeof Settings> | undefined {
  if (!agent.isCustom) return undefined;
  const command = agent.program?.path ?? agent.npm?.packages[0];
  if (!command) return undefined;
  return {
    command, name: agent.name, provider: kindOf(agent), args: agent.program?.args ?? agent.npm?.args ?? [],
    keyVariable: agent.key?.variable, folder: agent.folder, accent: agent.accent, env: Preferences.parse(agent.env),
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

  save({ name, args, keyVariable, env, folder, accent, ...from }: z.infer<typeof Settings>, previous?: Agent): Agent {
    if (process.platform !== 'linux') throw new Error('Agents of your own need Skydocked on Linux.');
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'agent';
    const taken = (id: string) => this.list().some((agent) => agent.id === id);
    let id = `my-${base}`;
    for (let i = 2; taken(id); i++) id = `my-${base}-${i}`;
    if ('program' in from) folderOf(from.program, this.#own);
    if (previous) id = previous.id;
    const agent = Agent.parse({
      id, env, folder, accent, disabled: previous?.disabled, name, version: null, description: 'You added this agent', brand: `${KIND}${id}`, isCustom: true,
      ...('npm' in from ? { npm: { packages: [from.npm], args, env: {} } } : { program: { path: from.program, args } }),
      ...(keyVariable && { key: { variable: keyVariable, name: `${name} API key` } }),
    });
    this.#save(previous ? this.#added.map((each) => each.id === id ? agent : each) : [...this.#added, agent]);
    return agent;
  }

  setDisabled(agent: Agent, disabled: boolean): void {
    this.#save(this.#added.map((each) => each === agent ? { ...each, disabled } : each));
  }

  /** What the agent said about itself when it first ran. */
  learn(agent: Agent, found: Pick<Agent, 'signIn' | 'worksSignedOut'>): void {
    this.#save(this.#added.map((each) => (each.id === agent.id ? { ...each, ...found } : each)));
  }

  remove(agent: Agent): void {
    this.#save(this.#added.filter(({ id }) => id !== agent.id));
  }

  #save(agents: Agent[]): void {
    writePrivateJson(this.#path, agents);
    this.#added = agents;
  }
}
