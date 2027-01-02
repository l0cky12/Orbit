import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { Readable } from 'node:stream';
import { ApiKeyValue, savedKeyName } from './api-keys.js';
import type { SlackApps } from './connectors/slack/apps.js';
import { approvalHistory, toCsv } from './approvals-audit.js';
import type { Attachments } from './attachments.js';
import { CloudToken, type ByoBoxes } from './boxes/byo-boxes.js';
import { ByoBoxSpec, ByoError, CloudId, type ByoProblem } from './boxes/byo-types.js';
import { profileOf, type Browser, type BrowserView } from './browser/browser.js';
import type { ManagedChrome } from './browser/managed-chrome.js';
import { LoginSite, SaveLogin, type SiteLogins } from './browser/logins.js';
import { PersonAction } from './browser/person.js';
import { discover } from './boxes/discovery.js';
import type { BoxHosts } from './boxes/hosts.js';
import { BotKey, BoxError, BoxName, BoxSpec, NewHost, Provision, ReviewedTarget, type BoxProblem } from './boxes/types.js';
import { cardsIn, InvalidAnswer, Settlement } from './cards/question/card.js';
import { settleCard } from './cards/question/settle.js';
import type { AgentInstallRefusal } from './acp/agents.js';
import type { LoginRefusal } from './cli-login.js';
import { CloudAction, CloudProblem, type SkydockedCloud } from './cloud/cloud.js';
import { InvalidSchedule, type CronScheduler } from './cron.js';
import type { Engine } from './engine.js';
import type { AgentEvent, EventLog } from './events.js';
import { Category, FactText, Subject } from './facts.js';
import { CalendarOptions } from './google/calendar.js';
import { GOOGLE_CALLBACK_PATH, GoogleDefault, GoogleNickname, StartGoogleLogin, type GoogleApps } from './google/apps.js';
import { serverNameOf, ServiceId } from './google/services.js';
import { LibraryError, type FileContent, type Library } from './library.js';
import { homeRouteFor } from './home-route.js';
import type { LinkPreviews } from './link-preview.js';
import { calledSession } from './live-call/path.js';
import { errorMessage, type Logger } from './logger.js';
import { describeError } from './log-fields.js';
import { CallbackPort, CONNECTOR_CALLBACK_PATH } from './mcp/callback.js';
import { CliProgram } from './mcp/cli-accounts.js';
import { AddConnector, ConnectorProblem, UpdateConnector, type Connectors } from './mcp/connectors.js';
import { ALL_SCOPES, MemoryRefused, type MemoryStore } from './memory.js';
import { saveSettled } from './memories/sharing.js';
import { Observation, propose } from './computer-use.js';
import { askAboutScreen, MAX_QUESTION_BYTES, ScreenQuestion } from './point-and-chat/ask.js';
import { AppChange, Permissions } from './permissions.js';
import { AppToolChange, allowRefusal, Rule, ToolName, toolRules, type ToolPolicy } from './policy.js';
import { AgentAction, NewAgent } from './acp/catalog.js';
import { AccountAction } from './provider-accounts.js';
import { SetUpLocalAi, type LocalAiRefusal } from './local-ai/setup.js';
import { findCliTool, type Providers } from './providers.js';
import { KeysLocked } from './saved-keys.js';
import type { RoutineRun, Routines } from './routines/routines.js';
import type { MessageSearch } from './search.js';
import type { Secrets } from './secrets.js';
import { ATTACHED_FILE } from './session.js';
import { SkillDraft, SkillError, SkillSlug, SkillText } from './skills/skill-file.js';
import type { PulledSkillStore } from './skills/pulled-skills.js';
import { AccessChange, type SkillAccess } from './skills/skill-access.js';
import type { SkillSource, SkillStore } from './skills/skills.js';
import { MAX_TRANSCRIPTION_BYTES, SpeechProviderId, type SpeechProviders, Transcription } from './speech.js';
import { setTrustedCAs, trustedCAs, TrustedCAInputError } from './trusted-ca.js';
import type { ToolRegistry } from './tools.js';
import { OFFLINE_ASSISTANT, offlineCallSystem, OfflineRouteRefused, VoiceCall } from './voice/call-mode.js';
import { CleanupPreparation, CleanupRequest, cleanTranscript, prepareCleanup } from './voice/cleanup.js';
import { WordRefused, Words, type Dictionary } from './voice/dictionary.js';
import { ModelName } from './selection.js';
import { SpeechRequest } from './voice/speech.js';
import { VoiceSample } from './voice/voices.js';
import { EventSchedule } from './triggers/event.js';
import { UsageWindow, type UsageHistory } from './usage.js';
import { usageWeekOf, type UsageLimits } from './usage-limits.js';
import { MAX_HOOK_BYTES, type HookAnswer, type Hooks } from './triggers/hooks.js';
import type { Pollers } from './triggers/pollers.js';
import { TestFilter, type Triggers } from './triggers/triggers.js';
import { hasSignature } from './triggers/webhook.js';

/** The Home gateway puts this on every request that it forwards. It only ever takes rights away. */
export const VIA_HOME = 'x-skydocked-home';
const MAX_BODY_BYTES = 1_048_576;
const MAX_ATTACHMENT_BYTES = 100_000_000;
const MAX_LEGACY_BYTES = 10_000_000;
const MAX_LEGACY_CHARS = Math.ceil(MAX_LEGACY_BYTES / 3) * 4;
const EVENT_PAGE = 200;
const HEARTBEAT_MS = 15_000;
const IDENTITY_REQUEST = /^\/identity\?nonce=([0-9a-f]{64})$/;
/* A client sends its token on the connection that passed the identity check. Work that blocks the daemon for the 5 s default would close that connection first. */
const KEEP_ALIVE_MS = 60_000;
const VOICE_PREFLIGHT_MS = 60_000;

const StopTurn = z.strictObject({ turnId: z.string().min(1).max(100).optional() });
const StartLogin = z.strictObject({ method: z.enum(['browser', 'device']).default('browser') });
const SubmitCode = z.strictObject({ code: z.string().regex(/^[\x21-\x7e]{1,4000}$/, 'must be one line without spaces') });
const SaveKey = z.strictObject({ value: ApiKeyValue });
const SaveCloudToken = z.strictObject({ value: CloudToken });
const ChooseBox = z.strictObject({ target: ReviewedTarget.nullable() });
const Attempt = z.strictObject({ attempt: z.string().min(1).max(100).optional() });
const StartConnectorLogin = Attempt.extend({ callbackPort: CallbackPort.optional() });
const FinishLogin = z.strictObject({ callbackUrl: z.url({ protocol: /^https?$/ }).max(8_000) });
const DecideApproval = z.strictObject({ decision: z.enum(['approve', 'deny']), note: z.string().max(2_000).default('') });
const cronPattern = {
  expression: z.string().min(1),
  timezone: z.string().min(1).default(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
};
const NO_DECISION = 'Skydocked no longer asks before Bots use the skills of your providers. Turn a skill on or off in Settings, Skills, or with agentctl skill on and agentctl skill off.';
const CreateCronJob = z.strictObject({ ...cronPattern, prompt: z.string().min(1) });
export const RoutineFields = z.strictObject({
  changeAlerts: z.boolean().optional(),
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1),
  schedule: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('cron'), ...cronPattern }),
    z.strictObject({ kind: z.literal('interval'), everySeconds: z.number().int().min(60).max(31_536_000) }),
    EventSchedule,
  ]),
});
const ChangeLimit = z.union([
  z.strictObject({ kind: z.enum(['bot', 'routine']), id: z.string().min(1).max(200), tokens: z.int().positive().nullable() }),
  z.strictObject({ model: ModelName.nullable() }),
]);
const HistoryIds = z.array(z.string().min(1)).min(1).max(16);
const CreateRoutine = RoutineFields.extend({ paused: z.boolean().optional(), botId: z.string().min(1).max(200).optional() });
const RoutineOwners = z.array(z.strictObject({ routineId: z.uuid(), botId: z.string().min(1).max(200) })).min(1).max(200);
const UpdateRoutine = RoutineFields.partial().extend({ paused: z.boolean().optional(), baseUpdatedAt: z.string().min(1).optional() });
const Cursor = z.coerce.number().int().nonnegative().default(0);
const AddMemory = z.strictObject({ text: FactText, category: Category.optional(), subject: Subject.optional() });
const FindMemories = z.object({ query: z.string().max(500).optional(), category: Category.optional(), subject: Subject.optional() });
const FindMessages = z.object({ query: z.string().max(500), sessions: z.array(z.string()).optional(), limit: z.coerce.number().int().min(1).max(100).default(20) });
const FilePath = z.object({ path: z.string().min(1).max(4_096) });
const MemoryId = z.coerce.number().int().positive();
const AddWords = z.strictObject({ words: Words });
const SetRule = z.strictObject({ rule: Rule });
const HistoryFormat = z.object({ format: z.enum(['json', 'csv']).default('json') });
export const Persona = z.strictObject({ id: z.string().min(1).max(200), instructions: z.string().max(4_000) });

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.status = status;
  }
}

export type ApiDeps = {
  tasks: import('./chat-tasks.js').ChatTasks;
  /** The cloud computer that a chat runs on. */
  placeOf: (sessionId: string) => { box: string } | null;
  home: boolean;
  /** A Home on the user's own server, whose owner decides with `privateHomeCli` whether other devices may change its accounts. */
  isPrivateHome?: boolean;
  privateHomeCli?: boolean;
  cloud: SkydockedCloud;
  engine: Engine;
  providers: Providers;
  log: EventLog;
  cron: CronScheduler;
  routines: Routines;
  hasBot: (id: string) => boolean;
  writing: (method: string, url: string, handle: () => Promise<void>) => Promise<void>;
  memory: MemoryStore;
  dictionary: Dictionary;
  search: MessageSearch;
  usage: UsageHistory;
  usageLimits: UsageLimits;
  skills: SkillStore;
  availableSkills: SkillSource;
  pulledSkills: PulledSkillStore;
  skillAccess: SkillAccess;
  library: Library;
  attachments: Attachments;
  browser: Browser;
  chrome: ManagedChrome;
  siteLogins: Pick<SiteLogins, 'list' | 'save' | 'remove'>;
  /** Rejects while the saved secrets cannot be read, because a message that repeats one would be stored as it is. */
  ready?: () => Promise<void>;
  approvalRefusal?: (sessionId: string, callId: string) => string | null;
  connectors: Connectors;
  google: GoogleApps;
  slack: SlackApps;
  tools: ToolRegistry;
  policy: ToolPolicy;
  secrets: Secrets;
  linkPreviews: LinkPreviews;
  speech: SpeechProviders;
  byoBoxes: ByoBoxes;
  boxHosts: BoxHosts;
  triggers: Triggers;
  hooks: Hooks;
  pollers: Pollers;
  publicUrl: string | null;
  token: string;
  logger: Logger;
  cardRoutes?: Route[];
};
/** A length is missing while the rest is still being made. */
type Content = Omit<FileContent, 'size'> & { size?: number };
type Reply = { status: number; body: unknown } | { content: Content };
type Request = {
  canStoreText: () => Promise<void>;
  params: Record<string, string>;
  url: URL;
  origin: string;
  viaHome: boolean;
  homeDevice: string;
  signal: AbortSignal;
  body: <T extends z.ZodType>(schema: T, maxBytes?: number) => Promise<z.infer<T>>;
  bytes: (maxBytes: number) => Promise<Buffer>;
};
export type Route = [method: string, path: string, handle: (request: Request) => Reply | Promise<Reply>];

export const ok = (body: unknown, status = 200): Reply => ({ status, body });
const filePath = (request: Request) => FilePath.parse(Object.fromEntries(request.url.searchParams)).path;
export const param = (request: Request, name: string) => request.params[name] ?? '';
const knownParam = <T extends z.ZodType>(request: Request, name: string, schema: T, refusal: string): z.infer<T> => {
  const parsed = schema.safeParse(param(request, name));
  if (!parsed.success) throw new HttpError(404, refusal);
  return parsed.data;
};

const BrowserAction = z.strictObject({ page: z.string().max(200).nullable(), action: PersonAction });

/** The user can do something about these failures, such as unlock the keyring, so they get the message. */
const orRefuse = <Result>(work: Promise<Result>): Promise<Result> =>
  work.catch((error: unknown) => {
    if (error instanceof KeysLocked) throw error;
    throw new HttpError(409, errorMessage(error));
  });

/** A provider or service that fails is a bad gateway. The thunk lets a refusal while choosing the provider count too. */
async function orBadGateway<Result>(work: () => Result | Promise<Result>): Promise<Result> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof KeysLocked) throw error;
    throw new HttpError(502, errorMessage(error), error);
  }
}

const removedAfter = async (work: Promise<unknown>) => {
  await work;
  return ok({ removed: true });
};

async function readBytes(incoming: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of incoming as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= maxBytes) chunks.push(chunk);
  }
  if (size > maxBytes) throw new HttpError(413, 'the request body is too large');
  return Buffer.concat(chunks);
}

async function readBody(incoming: IncomingMessage, maxBytes: number): Promise<unknown> {
  const bytes = await readBytes(incoming, maxBytes);
  if (bytes.length === 0) return {};
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new HttpError(400, 'the request body is not valid JSON');
  }
}

const MAX_HOOKS_AT_ONCE = 64;
const HOOK_BODY_MS = 5_000;

/** Stops reading at the limit and at the deadline, because anybody on the internet may be sending. */
async function readHook(incoming: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  if (Number(incoming.headers['content-length'] ?? 0) > MAX_HOOK_BYTES) throw new HttpError(413, 'the request body is too large');
  const deadline = setTimeout(() => incoming.destroy(), HOOK_BODY_MS);
  try {
    for await (const chunk of incoming as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_HOOK_BYTES) throw new HttpError(413, 'the request body is too large');
      chunks.push(chunk);
    }
  } catch (error) {
    throw error instanceof HttpError ? error : new HttpError(408, 'the request body did not arrive');
  } finally {
    clearTimeout(deadline);
  }
  return Buffer.concat(chunks);
}

const HOOK_REPLIES: Record<HookAnswer, { status: number; body: unknown }> = {
  accepted: { status: 202, body: { accepted: true } },
  refused: { status: 401, body: { error: 'there is no webhook here with this signature' } },
  not_json: { status: 400, body: { error: 'the request body is not valid JSON' } },
};

function matchPath(pattern: string, path: string): Record<string, string> | null {
  const wanted = pattern.split('/');
  const actual = path.split('/');
  if (wanted.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (const [index, part] of wanted.entries()) {
    const value = actual[index] ?? '';
    if (part.startsWith(':')) params[part.slice(1)] = decodeURIComponent(value);
    else if (part !== value) return null;
  }
  return params;
}

const LOGIN_REFUSALS: Record<LoginRefusal, [number, string]> = {
  unsupported: [400, 'this provider has no such sign-in method'],
  waiting: [409, 'a sign-in for this provider is already waiting'],
  stopping: [503, 'agentd is stopping'],
};

const LOCAL_AI_REFUSALS: Record<LocalAiRefusal, [number, string]> = {
  running: [409, 'Local AI is already being set up.'],
  elsewhere: [409, 'The Ollama in your settings is on another computer. Set it up there.'],
};
const INSTALL_REFUSALS: Record<AgentInstallRefusal, [number, string]> = {
  running: [409, 'an installation of this provider is already running'],
  in_use: [409, 'This agent is running. Try again when it is done.'],
  disabled: [409, 'Enable the agent before installing it.'],
  removing: [409, 'This agent is being removed.'],
  stopping: [503, 'agentd is stopping'],
};

const PROBLEM_STATUS: Record<ConnectorProblem['kind'], number> = { missing: 404, refused: 403, conflict: 409, invalid: 400, unreachable: 502 };

function routes({ tasks, placeOf, home, isPrivateHome, privateHomeCli = false, cloud, engine, providers, log, cron, routines, hasBot, memory, dictionary, search, usage, usageLimits, skills, availableSkills, pulledSkills, skillAccess, library, attachments, browser, chrome, siteLogins, connectors, google, tools, policy, secrets, linkPreviews, speech, byoBoxes, boxHosts, triggers, hooks, pollers, publicUrl, approvalRefusal }: ApiDeps): Route[] {
  const { logins, installs } = providers;
  const selection = providers.selection.optional();
  const CreateSession = z.strictObject({ title: z.string().max(200).default(''), selection });
  const PostMessage = z.strictObject({ text: z.string().min(1), turnId: z.string().min(1).max(100).optional(), selection, persona: Persona.optional(), voiceCall: VoiceCall.optional() });
  const AttachmentName = z.string().max(1_000);
  const AttachmentQuery = z.strictObject({ name: AttachmentName.min(1) });
  const LegacyAttachment = z.strictObject({ name: AttachmentName, data: z.base64().min(1).max(MAX_LEGACY_CHARS) });
  const Plan = Observation.extend({ selection });
  const AskAboutScreen = ScreenQuestion.extend({ selection });
  const VoicePreflight = z.strictObject({ selection, voiceCall: VoiceCall });
  const CleanUp = CleanupRequest.extend({ selection, voiceCall: VoiceCall.optional() });
  const PrepareCleanUp = CleanupPreparation.extend({ selection });
  // A device code works across machines, and so does a code that the user pastes back from the browser.
  const remoteMethod = (provider: string) => {
    const login = privateHomeCli && findCliTool(provider)?.login;
    if (!login) return null;
    return login.args.device ? 'device' : login.acceptsCode ? 'browser' : null;
  };
  const cliTool = (request: Request) => {
    const tool = findCliTool(param(request, 'provider'));
    if (!tool) throw new HttpError(404, 'there is no such CLI provider');
    return tool;
  };
  const agentKind = (request: Request) => {
    const kind = param(request, 'provider');
    return providers.agents.has(kind) ? kind : null;
  };
  const cloudOf = (request: Request) => knownParam(request, 'cloud', CloudId, 'Skydocked does not know this cloud');
  const connectorProgram = (request: Request) => knownParam(request, 'program', CliProgram, 'connectors do not use this program');
  const permittedConnector = (request: Request) => {
    const name = param(request, 'name');
    if (request.viaHome) connectors.requireHomeAccess(name);
    return name;
  };
  const googleService = (request: Request) => knownParam(request, 'service', ServiceId, 'there is no such Google service');
  const changingSecrets = async <T>(change: () => T | Promise<T>): Promise<T> => {
    try {
      return await change();
    } catch (error) {
      if (error instanceof KeysLocked) throw error;
      throw new HttpError(500, `cannot change the saved API keys: ${error instanceof z.ZodError ? 'secrets.json must hold only names with text values' : errorMessage(error)}`);
    }
  };
  const changeKey = async (request: Request, value: string | null) => {
    const config = providers.findApiProvider(param(request, 'provider'));
    if (!config) throw new HttpError(400, 'there is no such API-key provider');
    const keyName = savedKeyName(config);
    if (keyName === undefined) throw new HttpError(400, `${config.kind} has no key name: set apiKeyName for it in config.json and restart the daemon`);
    return ok(await changingSecrets(() => providers.changeKey(config, keyName, value)));
  };
  const changeSpeechKey = async (request: Request, value: string | null) => {
    const id = SpeechProviderId.safeParse(param(request, 'provider')).data;
    if (!id) throw new HttpError(404, 'there is no such speech provider');
    await changingSecrets(() => speech.changeKey(id, value));
    providers.keysChanged();
    return ok(speech.view(id));
  };
  const session = (request: Request) => {
    const view = engine.view(param(request, 'id'));
    if (!view) throw new HttpError(404, 'there is no such session');
    return view;
  };
  const known = <T>(found: T | null): T => {
    if (found === null) throw new HttpError(404, 'there is no such routine');
    return found;
  };
  const requireLocalEvents = () => {
    if (home) throw new HttpError(409, 'Event triggers need a local connection. Choose a schedule or use Run now in Skydocked Home.');
  };
  const routineBeforeChange = (request: Request, baseUpdatedAt: string | null | undefined) => {
    const routine = known(routines.get(param(request, 'id')));
    if (baseUpdatedAt != null && baseUpdatedAt !== routine.updatedAt) {
      throw new HttpError(409, 'This routine changed on another device. Reopen it to see the latest version.');
    }
    return routine;
  };
  const onEvents = (request: Request) => {
    const routine = known(routines.get(param(request, 'id')));
    if (routine.schedule.kind !== 'event') throw new HttpError(409, 'this routine runs on a schedule, not on events');
    return { id: routine.id, source: routine.schedule.source };
  };
  const offeredTool = async (request: Request) => {
    const name = ToolName.parse(param(request, 'name'));
    if (!(await tools.specs()).some((spec) => spec.name === name)) throw new HttpError(404, `there is no tool named ${name}`);
    return name;
  };
  const limitsView = async (remote = false) => {
    if (remote) return { since: usageWeekOf(new Date()).start, limits: usageLimits.list(), model: usageLimits.model, models: [], problem: null };
    const local = await providers.localModels().then((models) => ({ models, problem: null }), (error: unknown) => ({ models: [], problem: errorMessage(error) }));
    return { since: usageWeekOf(new Date()).start, limits: usageLimits.list(), model: usageLimits.model, ...local };
  };
  const settings = policy.permissions;
  const permissionsView = () => ({
    ...settings.current,
    botBlocks: settings.current.botBlocks ?? {},
    inheritedReviewer: engine.inheritedReviewer,
    certs: trustedCAs(settings.home),
    routeActive: homeRouteFor(settings.home)?.active() === 'home',
    cloud: !!homeRouteFor(settings.home) || !!process.env.ORBIT_BOX_PORT,
  });
  const ruleView = async (name: string) => (await toolRules(tools, policy)).find((view) => view.name === name);
  const removed = (found: boolean, what: string) => {
    if (!found) throw new HttpError(404, `there is no such ${what}`);
    return ok({ removed: true });
  };
  const boxProvider = (request: Request) => boxHosts.provider(param(request, 'host'));
  const boxName = (request: Request) => BoxName.parse(param(request, 'box'));
  return [
    ['GET', '/v1/health', () => ok({ status: 'ok' })],
    ['GET', '/v1/cloud', async () => ok(await cloud.view())],
    ['POST', '/v1/cloud', async (request) => ok(await cloud.act(await request.body(CloudAction)))],
    ['GET', '/v1/sessions', () => ok({ sessions: log.recentSessionIds(50).map((id) => tasks.view(known(engine.view(id)))) })],
    [
      'POST',
      '/v1/sessions',
      async (request) => {
        const created = await request.body(CreateSession);
        await request.canStoreText();
        return ok(engine.view(engine.createSession(created.title, { kind: 'chat' }, created.selection)), 201);
      },
    ],
    ['GET', '/v1/sessions/:id', (request) => {
      const view = session(request);
      return ok(request.url.searchParams.get('single') === '1' ? view : tasks.view(view));
    }],
    [
      'POST',
      '/v1/sessions/:id/messages',
      async (request) => {
        const message = await request.body(PostMessage);
        // In the query, because an older Skydocked Home refuses a body with a field it does not know.
        const skill = SkillSlug.safeParse(request.url.searchParams.get('skill'));
        await request.canStoreText();
        const id = param(request, 'id');
        if (tasks.parent(id)) throw new HttpError(404, 'Send your message to the Bot chat.');
        const place = placeOf(id);
        if (place && message.voiceCall) throw new HttpError(409, `This Bot is on ${place.box}, and voice calls do not reach a cloud computer yet.`);
        if (place && ATTACHED_FILE.test(message.text)) throw new HttpError(409, `This Bot is on ${place.box}, and files do not reach a cloud computer yet. Send the text without the file.`);
        if (place && skill.success) throw new HttpError(409, `This Bot is on ${place.box}, and the skills of this computer are not there. Send the text without the skill.`);
        const command = place || message.voiceCall || skill.success ? null : tasks.command(id, message);
        const result = command ?? (!place && request.url.searchParams.get('concurrent') === '1' && message.turnId && !message.voiceCall
          ? await tasks.submit(id, { ...message, turnId: message.turnId, skill: skill.data }, request.url.searchParams.get('replyTo'))
          : engine.post(id, message.text, message.turnId, message.selection, message.persona, undefined, message.voiceCall, skill.success ? skill.data : undefined, 'user'));
        if (result === 'unknown_session') throw new HttpError(404, 'there is no such session');
        if (result === 'busy') throw new HttpError(409, 'the session is still working on the last message');
        if (result === 'other_bot') throw new HttpError(409, 'this session belongs to another Bot');
        if (result === 'restricted_run') throw new HttpError(409, 'Start a Bot chat to send a new message after this routine.');
        if (result === 'offline_requires_chat') throw new HttpError(400, 'Start an offline call in a Bot chat.');
        return ok({ result }, 202);
      },
    ],
    [
      'POST',
      '/v1/sessions/:id/stop',
      async (request) => {
        const { turnId } = await request.body(StopTurn);
        return ok({ result: await tasks.stop(session(request).id, turnId) });
      },
    ],
    [
      'GET',
      '/v1/sessions/:id/events',
      (request) => {
        const id = param(request, 'id');
        if (!log.hasSession(id)) throw new HttpError(404, 'there is no such session');
        const events = log.readChat(id, Cursor.parse(request.url.searchParams.get('after') ?? undefined), EVENT_PAGE);
        return ok({ events });
      },
    ],
    ['GET', '/v1/sessions/:id/question-cards', (request) => ok({ cards: cardsIn(log.readChat(session(request).id)) })],
    [
      'POST',
      '/v1/sessions/:id/question-cards/:callId',
      async (request) => {
        await request.canStoreText();
        const settled = settleCard({ engine, log }, session(request).id, param(request, 'callId'), await request.body(Settlement));
        if (settled === 'unknown_card') throw new HttpError(404, 'there is no such question card');
        if (settled === 'busy') throw new HttpError(409, 'the session is still working on the last message');
        return ok(settled);
      },
    ],
    ['POST', '/v1/sessions/:id/calendar/:callId', async request => {
      const id = param(request, 'id');
      const callId = param(request, 'callId');
      const action = await request.body(z.union([CalendarOptions, z.strictObject({ token: z.uuid() })]));
      if (!('token' in action)) return ok(await orRefuse(engine.reviewCalendar(id, callId, action, request.signal)));
      const result = engine.decide(id, callId, 'approve', '', action.token);
      if (result !== 'decided') throw new HttpError(409, 'This calendar check expired or changed. Check availability again.');
      return ok({ result });
    }],
    ['GET', '/v1/approvals', () => ok({ approvals: engine.pendingApprovals() })],
    [
      'POST',
      '/v1/sessions/:id/approvals/:callId',
      async (request) => {
        const { decision, note } = await request.body(DecideApproval);
        await request.canStoreText();
        const refusal = decision === 'approve' ? approvalRefusal?.(param(request, 'id'), param(request, 'callId')) : null;
        if (refusal) throw new HttpError(409, refusal);
        const result = engine.decide(param(request, 'id'), param(request, 'callId'), decision, note);
        if (result === 'calendar_review') throw new HttpError(409, 'Review availability and confirm this calendar change in chat.');
        if (result === 'unknown_call') throw new HttpError(404, 'no call with this id is waiting for approval');
        if (result === 'turn_stopped') throw new HttpError(409, 'the turn was stopped, so this call will not run');
        if (result === 'conflict') throw new HttpError(409, 'this call was already decided the other way');
        return ok({ result });
      },
    ],
    [
      'GET',
      '/v1/approvals/history',
      (request) => {
        const { format } = HistoryFormat.parse(Object.fromEntries(request.url.searchParams));
        const entries = approvalHistory(log.approvalEvents());
        if (format === 'json') return ok({ entries });
        const csv = Buffer.from(toCsv(entries));
        return { content: { size: csv.length, stream: Readable.from([csv]) } };
      },
    ],
    ['GET', '/v1/permissions', () => ok(permissionsView())],
    ['PUT', '/v1/permissions', async (request) => {
      const update = await request.body(z.union([AppChange, AppToolChange, Permissions.extend({
        inheritedReviewer: Permissions.shape.reviewer,
        certs: z.array(z.string()).max(64), routeActive: z.boolean().optional(), cloud: z.boolean().optional(),
      })]));
      if ('actions' in update) {
        const server = update.actions[0]!.name.split('__')[1]!;
        const offered = new Set((await tools.appSpecs(server)).map(tool => tool.name));
        for (const { name, previous, readOnly } of update.actions) {
          const tool = tools.find(name);
          if (!offered.has(name) || !tool?.hints || tool.readOnly !== readOnly || tools.ruleFor(name, tool) !== previous)
            throw new HttpError(409, 'The available actions or permissions changed. Reopen this app and try again.');
          const group = `mcp__${server}:${readOnly ? 'reads' : 'writes'}`;
          if (settings.current.groups[group] === 'deny' && update.rule === 'allow')
            throw new HttpError(409, 'This group is blocked in Settings.');
        }
        policy.setMany(update.actions, update.rule);
        engine.closeDeniedApprovals();
        return ok(permissionsView());
      }
      if ('blocked' in update) {
        settings.changeApps(update);
        engine.closeDeniedApprovals();
        return ok(permissionsView());
      }
      // An older client or stale Settings window cannot clear a Bot's blocks.
      const { botBlocks: _blocks, certs, routeActive: _active, cloud: _cloud, inheritedReviewer: _inherited, ...next } = update;
      const previous = trustedCAs(settings.home);
      try {
        setTrustedCAs(settings.home, certs);
        try {
          settings.save({ ...next, botBlocks: settings.current.botBlocks });
        } catch (error) {
          setTrustedCAs(settings.home, previous);
          throw error;
        }
      } catch (error) {
        if (error instanceof TrustedCAInputError) throw new HttpError(400, error.message);
        throw error;
      }
      engine.closeDeniedApprovals();
      return ok(permissionsView());
    }],
    ['GET', '/v1/usage', (request) => ok({ calls: usage.calls(UsageWindow.parse(Object.fromEntries(request.url.searchParams))) })],
    ['GET', '/v1/usage-limits', async ({ viaHome }) => ok(await limitsView(viaHome))],
    ['PUT', '/v1/usage-limits', async (request) => {
      const change = await request.body(ChangeLimit);
      if (request.viaHome && !('kind' in change)) throw new HttpError(403, 'Choose the fallback model on the Home server.');
      if ('kind' in change) usageLimits.set(change);
      else {
        if (change.model !== null && !(await orBadGateway(() => providers.localModels())).includes(change.model)) throw new HttpError(400, `Ollama on this computer has no model ${change.model} that can use tools.`);
        usageLimits.model = change.model;
      }
      return ok(await limitsView(request.viaHome));
    }],
    ['GET', '/v1/tools', async () => ok({ tools: await toolRules(tools, policy) })],
    [
      'PUT',
      '/v1/tools/:name/rule',
      async (request) => {
        const name = await offeredTool(request);
        const { rule } = await request.body(SetRule);
        const refusal = rule === 'allow' ? allowRefusal(name) : null;
        if (refusal !== null) throw new HttpError(400, `${name} cannot be set to allow. ${refusal}`);
        if (rule !== 'deny') throw new HttpError(400, 'Only deny is supported for individual tools. Use plain-English rules in Permissions.');
        policy.set(name, rule);
        engine.closeDeniedApprovals();
        return ok({ tool: await ruleView(name) });
      },
    ],
    ['DELETE', '/v1/tools/:name/rule', (request) => ok({ removed: policy.set(ToolName.parse(param(request, 'name')), null) })],
    ['GET', '/v1/providers', async ({ url, viaHome }) => {
      const found = await providers.overview({ configuredOnly: url.searchParams.get('configured') === '1' });
      // An agent writes a part of its own entry.
      const visible = viaHome ? found.agents.map(({ configuration: _, ...agent }) => agent) : found.agents;
      const overview = { ...found, agents: secrets.redactDeep(visible) };
      if (!privateHomeCli) return ok(isPrivateHome ? { ...overview, privateHomeCli } : overview);
      const cli = overview.cli.flatMap((item) => {
        const method = remoteMethod(item.provider);
        if (!method) return [];
        const available = item.path && !item.problem && item.methods.includes(method);
        if (!available && !overview.accounts.some((account) => account.provider === item.provider)) return [];
        return [{ ...item, methods: available ? [method] : [], install: null, login: null }];
      });
      const agents = !isPrivateHome ? [] : overview.agents.map((agent) => ({ ...agent, methods: agent.methods.filter((method) => method === 'device') }));
      return ok({ ...overview, cli, agents, privateHomeCli: true });
    }],
    [
      'POST', '/v1/providers/:provider/accounts',
      async (request) => {
        const provider = param(request, 'provider');
        const remote = home && findCliTool(provider);
        if (remote && !remoteMethod(provider)) throw new HttpError(404, 'CLI sign-in is unavailable in Home.');
        const isAgent = providers.agents.has(provider);
        if (home && isAgent && !(isPrivateHome && privateHomeCli)) throw new HttpError(404, 'Coding agents are unavailable in this Home.');
        const action = await request.body(AccountAction);
        if (home && action.action === 'check') throw new HttpError(403, 'Check this account on the computer running the provider.');
        if (home && action.action === 'add' && action.endpoint) throw new HttpError(403, 'Add a custom endpoint on this computer.');
        if (home && isAgent && 'method' in action && action.method && action.method !== 'device') throw new HttpError(403, 'This sign-in only works on the computer that runs the agent. Use an API key.');
        if (remote && 'method' in action && action.method !== remoteMethod(provider)) {
          throw new HttpError(403, 'Choose a sign-in method supported by this server.');
        }
        return ok(await orRefuse(providers.changeAccount(provider, action)));
      },
    ],
    [
      'POST', '/v1/providers/agents',
      async (request) => {
        if (request.viaHome) throw new HttpError(403, 'Custom agent configuration is local only.');
        const input = await request.body(NewAgent);
        return ok({ provider: await orRefuse(Promise.resolve().then(() => providers.agents.add(input))) }, 201);
      },
    ],
    [
      'POST', '/v1/providers/agents/:provider',
      async (request) => {
        const agent = agentKind(request);
        if (request.viaHome || !agent) throw new HttpError(404, 'there is no such local agent');
        return ok(await orRefuse(providers.agents.manage(agent, await request.body(AgentAction))));
      },
    ],
    [
      'DELETE', '/v1/providers/agents/:provider',
      async (request) => {
        const agent = agentKind(request);
        if (request.viaHome || !agent) throw new HttpError(404, 'there is no such agent');
        await orRefuse(providers.agents.removeCustom(agent));
        return ok({ removed: true });
      },
    ],
    ['PUT', '/v1/providers/:provider/key', async (request) => changeKey(request, (await request.body(SaveKey)).value)],
    ['DELETE', '/v1/providers/:provider/key', (request) => changeKey(request, null)],
    ['GET', '/v1/providers/:provider/login', (request) => ok({ login: logins.view(cliTool(request)) })],
    [
      'POST',
      '/v1/providers/:provider/login',
      async (request) => {
        const tool = cliTool(request);
        const { method } = await request.body(StartLogin);
        const login = logins.start(tool, method);
        if (typeof login === 'string') throw new HttpError(...LOGIN_REFUSALS[login]);
        providers.usePrimary(tool.kind);
        return ok({ login }, 202);
      },
    ],
    [
      'POST',
      '/v1/providers/:provider/login/code',
      async (request) => {
        const tool = cliTool(request);
        if (!logins.submitCode(tool, (await request.body(SubmitCode)).code)) throw new HttpError(409, 'no sign-in for this provider is waiting for a code');
        return ok({ login: logins.view(tool) }, 202);
      },
    ],
    [
      'POST',
      '/v1/providers/:provider/login/cancel',
      async (request) => {
        const login = await logins.cancel(cliTool(request));
        if (!login) throw new HttpError(409, 'no sign-in for this provider is waiting');
        return ok({ login });
      },
    ],
    ['GET', '/v1/local-ai', async () => ok(await providers.localAi.view())],
    [
      'POST',
      '/v1/local-ai/setup',
      async (request) => {
        const run = providers.localAi.start(await request.body(SetUpLocalAi));
        if (typeof run === 'string') throw new HttpError(...LOCAL_AI_REFUSALS[run]);
        return ok(run, 202);
      },
    ],
    [
      'POST',
      '/v1/local-ai/cancel',
      async () => {
        const run = await providers.localAi.cancel();
        if (!run) throw new HttpError(409, 'Local AI is not being set up.');
        return ok(run);
      },
    ],
    ['GET', '/v1/providers/:provider/install', (request) => ok(agentKind(request) ? providers.agents.installOf(param(request, 'provider')) : installs.view(cliTool(request)))],
    [
      'POST',
      '/v1/providers/:provider/install',
      (request) => {
        const agent = agentKind(request);
        const install = agent ? providers.agents.install(agent) : installs.start(cliTool(request));
        if (typeof install === 'string') throw new HttpError(...INSTALL_REFUSALS[install]);
        return ok(install, 202);
      },
    ],
    [
      'POST',
      '/v1/providers/:provider/install/cancel',
      async (request) => {
        const agent = agentKind(request);
        const install = agent ? await providers.agents.cancelInstall(agent) : await installs.cancel(cliTool(request));
        if (!install) throw new HttpError(409, 'no installation of this provider is running');
        return ok(install);
      },
    ],
    [
      'POST',
      '/v1/browser/bots/:bot/actions',
      async (request) => {
        const { page, action } = await request.body(BrowserAction);
        await orRefuse(browser.perform(profileOf(param(request, 'bot')), page, action, request.signal));
        return ok({ done: true });
      },
    ],
    ['GET', '/v1/browser/setup', () => ok(chrome.view())],
    [
      'POST',
      '/v1/browser/setup',
      () => {
        const setup = chrome.install();
        // The user can have installed a browser in the meantime.
        if (setup.state === 'ready') browser.recheck();
        return ok(setup, 202);
      },
    ],
    ['GET', '/v1/browser/logins', async () => ok(await orRefuse(siteLogins.list()))],
    [
      'PUT',
      '/v1/browser/logins/:site',
      async (request) => {
        const site = LoginSite.parse(param(request, 'site'));
        await orRefuse(siteLogins.save(site, await request.body(SaveLogin)));
        return ok({ site });
      },
    ],
    ['DELETE', '/v1/browser/logins/:site', async (request) => removed(await orRefuse(siteLogins.remove(LoginSite.parse(param(request, 'site')))), 'login')],
    ['GET', '/v1/connectors', ({ viaHome }) => ok(viaHome ? connectors.homeOverview() : connectors.overview())],
    ['GET', '/v1/connectors/cli/:program', async (request) => ok({ login: await connectors.inspectCli(connectorProgram(request)) })],
    [
      'POST',
      '/v1/connectors',
      async (request) => {
        const input = await request.body(AddConnector);
        return ok({ connector: request.viaHome ? connectors.addFromHome(input) : connectors.add(input) }, 201);
      },
    ],
    [
      'PATCH',
      '/v1/connectors/:name',
      async (request) => {
        const change = await request.body(UpdateConnector);
        return ok({ connector: connectors.update(permittedConnector(request), change) });
      },
    ],
    ['DELETE', '/v1/connectors/:name', (request) => removed(connectors.remove(permittedConnector(request)), 'connector')],
    ['POST', '/v1/connectors/:name/reconnect', (request) => ok({ connector: connectors.reconnect(permittedConnector(request)) }, 202)],
    ['POST', '/v1/connectors/:name/check', async (request) => ok({ connector: await connectors.check(permittedConnector(request)) })],
    [
      'POST',
      '/v1/connectors/:name/login',
      async (request) => {
        const input = await request.body(StartConnectorLogin);
        return ok({ connector: await connectors.startLogin(permittedConnector(request), { ...input, isRemote: request.viaHome }) }, 202);
      },
    ],
    [
      'POST',
      '/v1/connectors/:name/login/code',
      async (request) => {
        const { callbackUrl } = await request.body(FinishLogin);
        return ok({ connector: connectors.view(await connectors.finishLogin(new URL(callbackUrl).searchParams, permittedConnector(request))) });
      },
    ],
    [
      'POST',
      '/v1/connectors/:name/accounts/:id/login',
      async (request) => {
        const { attempt } = await request.body(Attempt);
        return ok({ connector: await connectors.startLogin(permittedConnector(request), { account: param(request, 'id'), attempt, isRemote: request.viaHome }) }, 202);
      },
    ],
    ['DELETE', '/v1/connectors/:name/accounts/:id', (request) => ok({ connector: connectors.removeAccount(permittedConnector(request), param(request, 'id')) })],
    [
      'POST',
      '/v1/connectors/:name/login/cancel',
      async (request) => {
        const { attempt } = await request.body(Attempt);
        return ok({ connector: connectors.cancelLogin(permittedConnector(request), attempt) });
      },
    ],
    ['GET', '/v1/google', () => ok(google.overview())],
    ['POST', '/v1/google/login', async (request) => ok(google.startLogin(await request.body(StartGoogleLogin)), 202)],
    [
      'POST',
      '/v1/google/login/code',
      async (request) => {
        const { callbackUrl } = await request.body(FinishLogin);
        await google.finishLogin(new URL(callbackUrl).searchParams);
        return ok(google.overview());
      },
    ],
    ['POST', '/v1/google/login/cancel', async (request) => ok(google.cancelLogin((await request.body(Attempt)).attempt))],
    ['PUT', '/v1/google/accounts/:account/nickname', async (request) => ok(await google.rename(param(request, 'account'), (await request.body(GoogleNickname)).nickname))],
    ['PUT', '/v1/google/:service/default', async (request) => ok(google.setDefault(googleService(request), (await request.body(GoogleDefault)).account))],
    ['DELETE', '/v1/google/:service', async (request) => {
      const service = googleService(request);
      const result = await google.uninstall(service);
      policy.clearAppAllows(serverNameOf(service));
      return ok(result);
    }],
    ['DELETE', '/v1/google/:service/accounts/:account', async (request) => {
      const service = googleService(request);
      const result = removed(await google.remove(service, param(request, 'account')), 'account');
      if (!google.overview().services.find(item => item.id === service)?.accounts.length) policy.clearAppAllows(serverNameOf(service));
      return result;
    }],
    ['GET', '/v1/boxes', async () => ok({ hosts: await boxHosts.overview() })],
    ['POST', '/v1/boxes/hosts', async (request) => ok({ host: await boxHosts.attach(await request.body(NewHost)) }, 201)],
    ['POST', '/v1/boxes/hosts/check', async (request) => {
      return ok({ certificate: await boxHosts.check(await request.body(NewHost)) });
    }],
    ['GET', '/v1/boxes/discovery', async () => ok({ detected: boxHosts.network ? [] : await discover(boxHosts.home) })],
    ['GET', '/v1/boxes/network', () => ok({ network: boxHosts.network ? { connected: boxHosts.network.isConnected, sshKey: boxHosts.network.publicKey() } : null })],
    ['GET', '/v1/boxes/placement', () => ok({ placement: boxHosts.placement() })],
    ['PUT', '/v1/boxes/placement/default', async (request) => {
      await boxHosts.setDefault((await request.body(ChooseBox)).target);
      return ok({ placement: boxHosts.placement() });
    }],
    ['PUT', '/v1/boxes/placement/bots/:bot', async (request) => {
      await boxHosts.assign(BotKey.parse(param(request, 'bot')), (await request.body(ChooseBox)).target);
      return ok({ placement: boxHosts.placement() });
    }],
    ['POST', '/v1/boxes/placement/bots/:bot/screen', async (request) => ok({ connection: await boxHosts.screen(BotKey.parse(param(request, 'bot'))) })],
    ['POST', '/v1/boxes/hosts/:host/provision', async (request) => ok({ box: await boxHosts.provision(param(request, 'host'), await request.body(Provision)) }, 202)],
    ['DELETE', '/v1/boxes/hosts/:host', async (request) => removed(await boxHosts.detach(param(request, 'host')), 'host')],
    ['POST', '/v1/boxes/hosts/:host/boxes', async (request) => ok({ box: await boxHosts.createBox(param(request, 'host'), await request.body(BoxSpec)) }, 201)],
    ['GET', '/v1/boxes/hosts/:host/boxes/:box', async (request) => ok({ box: await boxProvider(request).status(boxName(request)) })],
    ['POST', '/v1/boxes/hosts/:host/boxes/:box/start', async (request) => ok({ box: await boxProvider(request).startBox(boxName(request)) })],
    ['POST', '/v1/boxes/hosts/:host/boxes/:box/stop', async (request) => ok({ box: await boxProvider(request).stopBox(boxName(request)) })],
    ['POST', '/v1/boxes/hosts/:host/boxes/:box/connect', async (request) => ok({ connection: await boxProvider(request).connectUrl(boxName(request)) })],
    ['DELETE', '/v1/boxes/hosts/:host/boxes/:box', (request) => {
      throw new HttpError(409, `Update Skydocked and select ${boxName(request)} again before deleting it.`);
    }],
    ['DELETE', '/v1/boxes/hosts/:host/boxes/:box/instances/:instance', (request) => removedAfter(boxHosts.destroy({ host: param(request, 'host'), box: boxName(request) }, param(request, 'instance')))],
    ['GET', '/v1/cron', () => ok({ jobs: cron.list() })],
    [
      'POST',
      '/v1/cron',
      async (request) => {
        const job = await request.body(CreateCronJob);
        await request.canStoreText();
        try {
          return ok(cron.add(job), 201);
        } catch (error) {
          throw new HttpError(400, errorMessage(error));
        }
      },
    ],
    ['DELETE', '/v1/cron/:id', (request) => removed(cron.remove(param(request, 'id')), 'cron job')],
    ['GET', '/v1/cron/:id/runs', (request) => ok({ runs: cron.runs(param(request, 'id')) })],
    [
      'GET',
      '/v1/routines',
      ({ url }) => ok({ routines: routines.list(), ...(url.searchParams.get('capabilities') === '1' && { batchHistories: true, restoreOwners: !home }) }),
    ],
    [
      'POST',
      '/v1/routine-owners',
      async (request) => {
        if (home) throw new HttpError(409, 'Skydocked Home already manages routine owners.');
        const owners = await request.body(RoutineOwners);
        return ok({ restored: routines.restoreOwners(owners.filter(({ botId }) => hasBot(botId))) });
      },
    ],
    [
      'POST',
      '/v1/routines',
      async (request) => {
        const routine = await request.body(CreateRoutine);
        await request.canStoreText();
        if (routine.schedule.kind === 'event') requireLocalEvents();
        if (routine.botId && !hasBot(routine.botId)) throw new HttpError(404, 'there is no such Bot');
        return ok(routines.create(routine), 201);
      },
    ],
    ['GET', '/v1/routines/:id', (request) => ok(known(routines.get(param(request, 'id'))))],
    [
      'PATCH',
      '/v1/routines/:id',
      async (request) => {
        const { baseUpdatedAt, ...change } = await request.body(UpdateRoutine);
        await request.canStoreText();
        const before = routineBeforeChange(request, baseUpdatedAt);
        if (change.schedule?.kind === 'event' || (!change.schedule && before.schedule.kind === 'event' && change.paused === false)) requireLocalEvents();
        const after = known(routines.update(before.id, change));
        await hooks.settle(before, after);
        return ok(after);
      },
    ],
    [
      'DELETE',
      '/v1/routines/:id',
      async (request) => {
        const before = routineBeforeChange(request, request.url.searchParams.get('baseUpdatedAt'));
        const found = await routines.remove(before.id);
        await hooks.settle(before, null);
        return removed(found, 'routine');
      },
    ],
    [
      'GET',
      '/v1/routines/:id/events',
      async (request) => {
        const { id, source } = onEvents(request);
        const hook = !home && source.kind === 'webhook' ? { url: `${publicUrl ?? request.origin}/hooks/${id}`, isPublic: publicUrl !== null, hasSecret: await hooks.hasSecret(id) } : null;
        return ok({ events: triggers.events(id), hook, poll: source.kind === 'webhook' ? null : pollers.state(id) });
      },
    ],
    [
      'POST',
      '/v1/routines/:id/review-skipped',
      async (request) => {
        const { through } = await request.body(z.strictObject({ through: z.int().positive() }));
        const id = known(routines.get(param(request, 'id'))).id;
        if (!routines.reviewSkipped(id, through)) throw new HttpError(409, 'Refresh this routine before reviewing skipped matches.');
        return ok({ reviewed: true });
      },
    ],
    [
      'POST',
      '/v1/routines/:id/hook-secret',
      async (request) => {
        requireLocalEvents();
        const secret = await hooks.rotate(onEvents(request).id);
        if (secret === null) throw new HttpError(409, 'this routine has no webhook');
        return ok({ secret }, 201);
      },
    ],
    ['POST', '/v1/triggers/test', async (request) => ok({ results: triggers.test(await request.body(TestFilter)) })],
    [
      'POST',
      '/v1/routines/:id/run',
      (request) => {
        const run = known(routines.runNow(param(request, 'id')));
        if (run === 'active') throw new HttpError(409, 'the last run of this routine is still active');
        return ok(run, 202);
      },
    ],
    [
      'GET',
      '/v1/routine-runs',
      async ({ url, signal }) => {
        const ids = new Set(HistoryIds.parse(url.searchParams.getAll('routine')));
        const histories = new Map<string, RoutineRun[]>();
        for (const id of ids) {
          // Give foreground requests a turn between potentially expensive histories.
          if (histories.size) await setImmediate();
          if (signal.aborted) break;
          if (routines.get(id)) histories.set(id, routines.runs(id));
        }
        return ok({ histories: Object.fromEntries(histories) });
      },
    ],
    ['GET', '/v1/routines/:id/runs', (request) => ok({ runs: routines.runs(known(routines.get(param(request, 'id'))).id) })],
    ['POST', '/v1/computer-use/check', async (request) => {
      const { selection, sessionId } = await request.body(z.strictObject({ selection: providers.selection, sessionId: z.string().min(1).max(200) }));
      const chat = engine.view(sessionId);
      if (home || !chat || chat.origin.kind !== 'chat' || placeOf(sessionId) || chat.status !== 'idle') {
        throw new HttpError(409, 'Computer Use needs an idle local Bot chat.');
      }
      // Resolve locally before any capture. This does not call the model or confer input rights.
      try {
        providers.resolve(selection);
      } catch (error) {
        throw new HttpError(400, errorMessage(error));
      }
      return ok({ ready: true });
    }],
    [
      'POST',
      '/v1/computer-use/plan',
      async (request) => {
        const { selection: chosen, ...frame } = await request.body(Plan, MAX_QUESTION_BYTES);
        return ok(await orBadGateway(() => propose(providers.resolve(chosen ?? null), frame, request.signal)));
      },
    ],
    [
      'POST',
      '/v1/point-and-chat',
      async (request) => {
        const { selection: chosen, ...asked } = await request.body(AskAboutScreen, MAX_QUESTION_BYTES);
        return ok(await orBadGateway(() => askAboutScreen(providers.resolve(chosen ?? null), asked, request.signal)));
      },
    ],
    ['GET', '/v1/speech-providers', async () => ok({ providers: await speech.overview() })],
    ['PUT', '/v1/speech-providers/:provider/key', async (request) => changeSpeechKey(request, (await request.body(SaveKey)).value)],
    ['DELETE', '/v1/speech-providers/:provider/key', (request) => changeSpeechKey(request, null)],
    [
      'POST',
      '/v1/transcriptions',
      async (request) => {
        const asked = await request.body(Transcription, MAX_TRANSCRIPTION_BYTES);
        return ok(await orBadGateway(() => speech.transcribe(asked, request.signal)));
      },
    ],
    ['GET', '/v1/link-preview', async (request) => ok(await linkPreviews.preview(request.url.searchParams.get('url') ?? ''))],
    ['GET', '/v1/byo-boxes', async () => ok({ clouds: await byoBoxes.overview() })],
    ['PUT', '/v1/byo-boxes/:cloud/token', async (request) => ok({ cloud: await byoBoxes.saveToken(cloudOf(request), (await request.body(SaveCloudToken)).value) })],
    ['DELETE', '/v1/byo-boxes/:cloud/token', async (request) => ok({ cloud: await byoBoxes.removeToken(cloudOf(request)) })],
    ['POST', '/v1/byo-boxes/:cloud/boxes', async (request) => ok({ box: await byoBoxes.create(cloudOf(request), await request.body(ByoBoxSpec)) }, 201)],
    ['POST', '/v1/byo-boxes/:cloud/boxes/:box/start', async (request) => ok({ box: await (await byoBoxes.provider(cloudOf(request))).startBox(param(request, 'box')) })],
    ['POST', '/v1/byo-boxes/:cloud/boxes/:box/stop', async (request) => ok({ box: await (await byoBoxes.provider(cloudOf(request))).stopBox(param(request, 'box')) })],
    ['POST', '/v1/byo-boxes/:cloud/boxes/:box/connect', async (request) => ok({ connection: await (await byoBoxes.provider(cloudOf(request))).connectUrl(param(request, 'box')) })],
    ['DELETE', '/v1/byo-boxes/:cloud/boxes/:box', (request) => removedAfter(byoBoxes.destroy(cloudOf(request), param(request, 'box')))],
    [
      'GET',
      '/v1/search',
      ({ url: { searchParams } }) => {
        const sessions = searchParams.has('session') ? searchParams.getAll('session') : undefined;
        return ok(search.find(FindMessages.parse({ ...Object.fromEntries(searchParams), sessions })));
      },
    ],
    ['GET', '/v1/dictionary', () => ok({ words: dictionary.list() })],
    ['POST', '/v1/dictionary', async (request) => {
      const { words } = await request.body(AddWords);
      await request.canStoreText();
      return ok({ words: dictionary.add(words) }, 201);
    }],
    ['DELETE', '/v1/dictionary/:word', (request) => removed(dictionary.remove(param(request, 'word')), 'word')],
    [
      'POST',
      '/v1/voice/preflight',
      async (request) => {
        const { selection: chosen, voiceCall } = await request.body(VoicePreflight);
        let provider;
        try {
          provider = providers.resolve(chosen ?? null, voiceCall);
        } catch (error) {
          throw new HttpError(400, errorMessage(error));
        }
        if (voiceCall === 'offline') {
          const deadline = AbortSignal.timeout(VOICE_PREFLIGHT_MS);
          try {
            const reply = await provider.complete({
              system: offlineCallSystem(OFFLINE_ASSISTANT), tools: [], allowTools: false,
              messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with only the word ready.' }] }],
            }, AbortSignal.any([request.signal, deadline]));
            if (reply.stopReason !== 'end_turn' || !reply.content.some((block) => block.type === 'text' && block.text.trim())) {
              throw new Error('The selected model did not return a text reply. Choose an installed Ollama chat model.');
            }
          } catch (error) {
            if (error instanceof OfflineRouteRefused) throw error;
            if (deadline.aborted) throw new HttpError(504, 'The local Ollama model did not answer in time. Check Ollama and try again.');
            throw new HttpError(502, `The offline call model is unavailable. ${errorMessage(error)}`);
          }
        }
        // The call does not wait for this. A turn finds out by itself what is wrong.
        else void provider.prepareCall?.().catch(() => {});
        return ok({ ok: true });
      },
    ],
    [
      'POST',
      '/v1/voice/cleanup',
      async (request) => {
        const { selection: chosen, voiceCall, ...spoken } = await request.body(CleanUp);
        await request.canStoreText();
        try {
          return ok({ text: await cleanTranscript(providers.resolve(chosen ?? null, voiceCall), secrets, spoken, request.signal) });
        } catch (error) {
          if (error instanceof OfflineRouteRefused) throw error;
          throw new HttpError(502, errorMessage(error));
        }
      },
    ],
    [
      'POST',
      '/v1/voice/cleanup/prepare',
      async (request) => {
        const { selection: chosen, ...asked } = await request.body(PrepareCleanUp);
        await request.canStoreText();
        try {
          await prepareCleanup(providers.resolve(chosen ?? null), secrets, asked);
          return ok({ ok: true });
        } catch (error) {
          throw new HttpError(502, errorMessage(error));
        }
      },
    ],
    [
      'POST',
      '/v1/voice/speech',
      async (request) => {
        const { text, ...asked } = await request.body(SpeechRequest);
        await request.canStoreText();
        const wanted = { ...asked, text: secrets.redact(text) };
        if (request.url.searchParams.get('stream') === '1') {
          const parts = await orBadGateway(() => speech.speakInParts(providers, wanted, request.signal));
          return { content: { stream: Readable.from(parts) } };
        }
        const samples = await orBadGateway(() => speech.speak(providers, wanted, request.signal));
        return { content: { size: samples.length, stream: Readable.from([samples]) } };
      },
    ],
    [
      'POST',
      '/v1/voice/sample',
      async (request) => {
        const asked = await request.body(VoiceSample);
        const samples = await orBadGateway(() => speech.sample(providers, asked));
        return { content: { size: samples.length, stream: Readable.from([samples]) } };
      },
    ],
    ['GET', '/v1/voice/voices', async () => ok({ voices: await speech.voices(providers) })],
    ['GET', '/v1/memories', (request) => ok({ memories: memory.search(FindMemories.parse(Object.fromEntries(request.url.searchParams)), ALL_SCOPES) })],
    [
      'POST',
      '/v1/memories',
      async (request) => {
        const given = await request.body(AddMemory);
        await request.canStoreText();
        // An import can hold a thousand facts, so it saves them as they are.
        const ask = request.url.searchParams.has('import') ? undefined : engine.asker(request.signal);
        const saved = await saveSettled(memory, given, { sessionId: 'api', callId: randomUUID(), scope: null, evidence: { kind: 'said' } }, ask);
        return ok(saved.memory, saved.isNew ? 201 : 200);
      },
    ],
    ['DELETE', '/v1/memories/:id', (request) => removed(memory.remove(MemoryId.parse(param(request, 'id'))), 'memory')],
    ['PUT', '/v1/skill-bundles/obsidian', async (request) => {
      const { installed } = await request.body(z.strictObject({ installed: z.boolean() }));
      await skills.setObsidian(installed);
      if (!installed) skillAccess.forgetObsidian();
      return ok({ installed });
    }],
    ['GET', '/v1/skills', async ({ url }) => ok(await availableSkills.list(url.searchParams.get('allBots') === '1' ? ALL_SCOPES : url.searchParams.get('botId')))],
    [
      'POST',
      '/v1/skills',
      async (request) => {
        const { slug, ...text } = await request.body(SkillDraft);
        await request.canStoreText();
        return ok(await skills.save(slug, text, { mustBeNew: true }), 201);
      },
    ],
    ['GET', '/v1/skills/:slug', async (request) => ok((await availableSkills.load(param(request, 'slug'), request.url.searchParams.get('botId'))).skill)],
    ['PUT', '/v1/skills/:slug', async (request) => {
      const text = await request.body(SkillText);
      await request.canStoreText();
      return ok(await skills.save(param(request, 'slug'), text));
    }],
    ['DELETE', '/v1/skills/:slug', async (request) => removed(await skills.remove(param(request, 'slug')), 'skill')],
    ['GET', '/v1/pulled-skills', async () => ok(await pulledSkills.overview())],
    [
      'POST',
      '/v1/pulled-skills/refresh',
      async () => {
        await pulledSkills.pull();
        return ok(await pulledSkills.overview());
      },
    ],
    ['GET', '/v1/pulled-skills/:id', async (request) => ok(await pulledSkills.review(param(request, 'id')))],
    [
      'POST',
      '/v1/pulled-skills/access',
      async (request) => {
        await pulledSkills.change(await request.body(AccessChange), hasBot);
        return ok(await pulledSkills.overview());
      },
    ],
    // Desktop apps from before the switches still offer Approve and Reject.
    ['POST', '/v1/pulled-skills/:id/decision', () => Promise.reject(new HttpError(409, NO_DECISION))],
    [
      'PUT',
      '/v1/attachments',
      async (request) => {
        const { name } = AttachmentQuery.parse(Object.fromEntries(request.url.searchParams));
        const bytes = await request.bytes(MAX_ATTACHMENT_BYTES);
        if (bytes.length === 0) throw new HttpError(400, 'the attachment is empty');
        return ok({ path: await attachments.save(name, bytes) }, 201);
      },
    ],
    [
      'POST',
      '/v1/attachments',
      async (request) => {
        const { name, data } = await request.body(LegacyAttachment, MAX_LEGACY_CHARS + 65_536);
        const bytes = Buffer.from(data, 'base64');
        if (bytes.length > MAX_LEGACY_BYTES) throw new HttpError(413, 'the attachment data is too large');
        return ok({ path: await attachments.save(name, bytes) }, 201);
      },
    ],
    ['GET', '/v1/library', async () => ok(await library.list())],
    ['GET', '/v1/library/preview', async (request) => {
      const result = await library.preview(filePath(request), request.url.searchParams.get('image') === 'binary');
      return 'content' in result ? result : ok(result);
    }],
    ['GET', '/v1/library/thumbnail', async (request) => ok(await library.thumbnail(filePath(request)))],
    ['GET', '/v1/library/content', async (request) => ({ content: await library.content(filePath(request)) })],
    ['DELETE', '/v1/library', (request) => removedAfter(library.remove(filePath(request)))],
  ];
}

async function sendStream(response: ServerResponse, follow: (closed: AbortSignal) => AsyncIterable<string | Buffer>): Promise<void> {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
  response.flushHeaders();
  const heartbeat = setInterval(() => response.write(': ping\n\n'), HEARTBEAT_MS);
  const closed = new AbortController();
  response.on('close', () => closed.abort());
  try {
    for await (const text of follow(closed.signal)) {
      if (!response.write(text)) await once(response, 'drain', { signal: closed.signal });
    }
  } catch (error) {
    if (!closed.signal.aborted) throw error;
  } finally {
    clearInterval(heartbeat);
  }
}

async function* newEvents(log: EventLog, tasks: ApiDeps['tasks'], sessionId: string | null, after: number, closed: AbortSignal, text: boolean): AsyncGenerator<Buffer> {
  let wake = () => {};
  closed.addEventListener('abort', () => wake());
  let pending = true;
  const unsubscribe = log.subscribe((changed) => {
    if (sessionId === null || changed === sessionId || tasks.parent(changed) === sessionId) {
      pending = true;
      wake();
    }
  });
  // A reconnect receives the latest snapshot after catching up. Its seq is only
  // the reader's existing cursor. Never assign an SSE id to an unsaved draft.
  const sent = new Map<string, string>();
  const drafts = text && sessionId ? log.watchDrafts(sessionId, () => wake()) : undefined;
  let cursor = after;
  try {
    while (!closed.aborted) {
      const changed = new Promise<void>((resolve) => {
        wake = resolve;
      });
      const page: AgentEvent[] = !pending ? [] : sessionId === null ? log.readAll(cursor, EVENT_PAGE) : log.readChat(sessionId, cursor, EVENT_PAGE);
      pending = page.length === EVENT_PAGE;
      for (const event of page) {
        cursor = event.seq;
        yield Buffer.from(formatEvent(event));
      }
      if (pending) continue;
      if (drafts) {
        const current = drafts.current();
        for (const id of sent.keys()) if (!current.some(d => d.turnId === id)) sent.delete(id);
        for (const { turnId, text } of current) {
          if (sent.get(turnId) === text) continue;
          sent.set(turnId, text);
          const snapshot = { kind: 'assistant_draft', sessionId, turnId, seq: cursor, at: new Date().toISOString(), text };
          yield Buffer.from(`event: assistant_draft\ndata: ${JSON.stringify(snapshot)}\n\n`);
        }
      }
      await changed;
    }
  } finally {
    drafts?.close();
    unsubscribe();
  }
}

/** A reader that is slow misses views in between, never the newest one. */
async function* newViews(browser: Browser, profile: string, closed: AbortSignal): AsyncGenerator<string> {
  let wake = () => {};
  let newest: BrowserView | null = null;
  closed.addEventListener('abort', () => wake());
  const stop = browser.watch(profile, (view) => {
    newest = view;
    wake();
  });
  try {
    while (!closed.aborted) {
      const view = newest;
      newest = null;
      if (view) yield `event: view\ndata: ${JSON.stringify(view)}\n\n`;
      else
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
    }
  } finally {
    stop();
  }
}

const formatEvent = (event: AgentEvent) => `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;

export function isLocal(incoming: IncomingMessage): boolean {
  const port = incoming.socket.localPort;
  return incoming.headers.host === `127.0.0.1:${port}` || incoming.headers.host === `localhost:${port}`;
}

export function hasToken(incoming: IncomingMessage, token: string): boolean {
  const given = Buffer.from(incoming.headers.authorization ?? '');
  const wanted = Buffer.from(`Bearer ${token}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

/* The protocol is in src/client.ts. The port must come from the socket: a program on another port chooses the Host header it passes on. */
function identityProof(incoming: IncomingMessage, token: string): string | null {
  const nonce = incoming.method === 'GET' ? IDENTITY_REQUEST.exec(incoming.url ?? '')?.[1] : undefined;
  if (nonce === undefined) return null;
  return createHmac('sha256', token).update(`${nonce}:${incoming.socket.localPort}`).digest('hex');
}

/* A proxy that maps this one path, such as Tailscale Funnel, can add the slash. */
const SLACK_HOOK = /^\/slack\/events\/?$/;

/** Slack calls this through a public address, so it has no token and any Host. The signature of the request takes their place. */
async function slackHook({ slack }: ApiDeps, incoming: IncomingMessage, response: ServerResponse, path: string): Promise<Extract<Reply, { status: number }> | null> {
  if (incoming.method !== 'POST' || !SLACK_HOOK.test(path)) return null;
  if (!(Number(incoming.headers['content-length']) <= MAX_BODY_BYTES)) {
    response.setHeader('connection', 'close');
    throw new HttpError(413, 'the request body is too large');
  }
  const header = (name: string) => String(incoming.headers[name] ?? '');
  return slack.receiveHook({ signature: header('x-slack-signature'), timestamp: header('x-slack-request-timestamp'), body: await readBytes(incoming, MAX_BODY_BYTES) });
}

const SKILL_STATUS: Record<SkillError['kind'], number> = { invalid: 400, missing: 404, exists: 409 };

const BYO_STATUS: Record<ByoProblem, number> = {
  invalid: 400,
  token_refused: 400,
  missing: 404,
  exists: 409,
  busy: 409,
  not_running: 409,
  image_missing: 409,
  out_of_stock: 409,
  limit: 409,
  unreachable: 502,
  failed: 502,
};

const LIBRARY_STATUS: Record<LibraryError['kind'], number> = { refused: 400, missing: 404 };

const BOX_STATUS: Record<BoxProblem, number> = {
  host_unreachable: 502,
  host_denied: 502,
  engine_failed: 502,
  image_missing: 409,
  missing: 404,
  exists: 409,
  not_running: 409,
  no_free_port: 409,
  in_use: 409,
};

function toHttpError(error: unknown): HttpError | null {
  if (error instanceof HttpError) return error;
  if (error instanceof OfflineRouteRefused) return new HttpError(400, error.message);
  if (error instanceof KeysLocked) return new HttpError(503, error.message);
  if (error instanceof CloudProblem) return new HttpError(error.kind === 'refused' ? 400 : 502, error.message);
  if (error instanceof ConnectorProblem) return new HttpError(PROBLEM_STATUS[error.kind], error.message);
  if (error instanceof BoxError) return new HttpError(BOX_STATUS[error.kind], error.message);
  if (error instanceof z.ZodError) return new HttpError(400, z.prettifyError(error));
  if (error instanceof InvalidSchedule || error instanceof MemoryRefused || error instanceof WordRefused || error instanceof InvalidAnswer) return new HttpError(400, error.message);
  if (error instanceof SkillError) return new HttpError(SKILL_STATUS[error.kind], error.message);
  if (error instanceof LibraryError) return new HttpError(LIBRARY_STATUS[error.kind], error.message);
  if (error instanceof ByoError) return new HttpError(BYO_STATUS[error.kind], error.message);
  if (error instanceof URIError) return new HttpError(400, 'the path is not valid');
  return null;
}

type SignInAnswer = { status: number; text: string; location?: string };

async function finishSignIn(finished: Promise<string | null>, response: ServerResponse, logger: Logger, service: 'google' | 'connector'): Promise<void> {
  const { status, text, location } = await finished.then(
    (next): SignInAnswer => (next === null ? { status: 200, text: 'You are signed in. You can close this page and go back to Skydocked.' } : { status: 302, text: 'Continue in your browser.', location: next }),
    (error: unknown): SignInAnswer => {
      logger.error('a browser sign-in failed', { service, ...describeError(error) });
      return { status: 400, text: 'The sign-in did not work. Go back to Skydocked to see why, then try again.' };
    },
  );
  response.writeHead(status, {
    ...(location !== undefined && { location }),
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'",
    'referrer-policy': 'no-referrer',
  });
  response.end(`<!doctype html><title>Skydocked</title>
<svg width="40" height="40" viewBox="0 0 100 100" role="img" aria-label="Skydocked"><path fill="#583ddd" d="M75 13.75A44 44 0 1 0 94 50V27L78 39Q69 36 60 39L43 28V51Q43 62 54 68C26 73 20 49 31 32Q44 14 75 13.75Z"/></svg>
<p>${text}</p>`);
}

export function createApi(deps: ApiDeps): Server {
  const canStoreText = async () => {
    await deps.ready?.().catch((error: unknown) => {
      throw new HttpError(503, errorMessage(error));
    });
  };
  const table = [...routes(deps), ...(deps.cardRoutes ?? [])];
  let hooksBeingRead = 0;

  async function receiveHook(id: string, incoming: IncomingMessage): Promise<{ status: number; body: unknown }> {
    if (!hasSignature(incoming.headers)) return HOOK_REPLIES.refused;
    if (hooksBeingRead >= MAX_HOOKS_AT_ONCE) throw new HttpError(503, 'too many webhooks at once; send it again later');
    hooksBeingRead++;
    const body = await readHook(incoming).finally(() => hooksBeingRead--);
    await deps.ready?.().catch(() => {
      throw new HttpError(503, 'cannot accept events right now; send it again later');
    });
    return HOOK_REPLIES[await deps.hooks.receive(id, incoming.headers, body)];
  }

  async function handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const proof = identityProof(incoming, deps.token);
    if (proof !== null) {
      response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      response.end(proof);
      return;
    }
    const url = new URL(incoming.url ?? '/', 'http://127.0.0.1');
    const hook = incoming.method === 'POST' ? matchPath('/hooks/:id', url.pathname) : null;
    if (hook) {
      routeOf.set(incoming, '/hooks');
      // A refused sender must not hold its connection open with a body that nobody reads.
      response.setHeader('connection', 'close');
      const reply = await receiveHook(hook.id ?? '', incoming);
      return send(response, reply);
    }
    if (isLocal(incoming) && incoming.method === 'GET' && url.pathname === CONNECTOR_CALLBACK_PATH) return finishSignIn(deps.connectors.finishBrowserLogin(url.searchParams), response, deps.logger, 'connector');
    if (isLocal(incoming) && incoming.method === 'GET' && url.pathname === GOOGLE_CALLBACK_PATH) return finishSignIn(deps.google.finishLogin(url.searchParams), response, deps.logger, 'google');
    const hooked = await slackHook(deps, incoming, response, url.pathname);
    if (hooked) return send(response, hooked);
    for (const answer of isLocal(incoming) ? (openHandlers.get(server) ?? []) : []) if (await answer(incoming, response)) return;
    if (!isLocal(incoming) || !hasToken(incoming, deps.token)) throw new HttpError(401, 'send the token from the daemon home as a Bearer token');
    const streamed = url.pathname === '/v1/stream' ? {} : matchPath('/v1/sessions/:id/stream', url.pathname);
    if (streamed && incoming.method === 'GET') {
      const sessionId = streamed.id ?? null;
      if (sessionId !== null && !deps.log.hasSession(sessionId)) throw new HttpError(404, 'there is no such session');
      const after = Cursor.parse(incoming.headers['last-event-id'] ?? url.searchParams.get('after') ?? undefined);
      return sendStream(response, (closed) => newEvents(deps.log, deps.tasks, sessionId, after, closed, url.searchParams.get('text') === '1'));
    }
    for (const [path, follow] of incoming.method === 'GET' ? (streams.get(server) ?? []) : []) {
      const params = matchPath(path, url.pathname);
      if (!params) continue;
      routeOf.set(incoming, path);
      return sendStream(response, (closed) => follow({ params, url }, closed));
    }
    const watched = incoming.method === 'GET' ? matchPath('/v1/browser/bots/:bot/stream', url.pathname) : null;
    if (watched) return sendStream(response, (closed) => newViews(deps.browser, profileOf(watched.bot ?? ''), closed));
    for (const [method, path, run] of table) {
      const params = method === incoming.method ? matchPath(path, url.pathname) : null;
      if (!params) continue;
      routeOf.set(incoming, path);
      if (params.id && params.callId && path.startsWith('/v1/sessions/:id/')) {
        params.id = deps.tasks.call(params.id, params.callId);
        if (!params.id) throw new HttpError(409, 'More than one request in this chat has the same call ID.');
      }
      const gone = new AbortController();
      response.on('close', () => gone.abort());
      const body: Request['body'] = async (schema, maxBytes = MAX_BODY_BYTES) => schema.parse(await readBody(incoming, maxBytes));
      const bytes = (maxBytes: number) => readBytes(incoming, maxBytes);
      const reply = await run({ canStoreText, params, url, origin: `http://127.0.0.1:${incoming.socket.localPort}`, viaHome: incoming.headers[VIA_HOME] !== undefined, homeDevice: String(incoming.headers[VIA_HOME] ?? ''), signal: gone.signal, body, bytes });
      return 'content' in reply ? sendFile(response, reply.content) : send(response, reply);
    }
    throw new HttpError(404, 'there is no such endpoint');
  }

  const server = createServer({ shouldUpgradeCallback: (incoming) => calledSession(incoming) !== null }, (incoming, response) => {
    const startedAt = performance.now();
    response.once('close', () => deps.logger.debug?.('request ended', { method: incoming.method, route: routeOf.get(incoming) ?? 'unknown', status: response.statusCode, ms: Math.round(performance.now() - startedAt) }));
    deps.writing(incoming.method ?? '', incoming.url ?? '', () => handle(incoming, response)).catch((error: unknown) => {
      const known = toHttpError(error);
      const about = { method: incoming.method, route: routeOf.get(incoming) ?? 'unknown', ...describeError(error) };
      // An error is what nobody expected. A missing key or a server that is off is an answer, with its reason.
      if (!known) deps.logger.error('request failed', about);
      else if (known.status !== 404) deps.logger.info('request refused', { ...about, status: about.status ?? known.status });
      if (response.headersSent) response.destroy();
      else send(response, { status: known?.status ?? 500, body: { error: deps.secrets.redact(known?.message ?? 'internal error') } });
    });
  });
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  tables.set(server, table);
  return server;
}

/** The pattern that a request matched. Its address can have names in it, so the log never gets that. */
const routeOf = new WeakMap<IncomingMessage, string>();
const tables = new WeakMap<Server, Route[]>();

/** For a feature that keeps its routes in its own folder. */
export const addRoutes = (server: Server, more: Route[]) => void tables.get(server)?.push(...more);

type Stream = [path: string, follow: (request: Pick<Request, 'params' | 'url'>, closed: AbortSignal) => AsyncIterable<string | Buffer>];
const streams = new WeakMap<Server, Stream[]>();
/** Adds server-sent events for modules that own them. The token check runs first. */
export const addStreams = (server: Server, more: Stream[]) => void streams.set(server, [...(streams.get(server) ?? []), ...more]);

/** Answers a request that needs no token, or returns false to leave it to the routes that do. */
export type OpenHandler = (incoming: IncomingMessage, response: ServerResponse) => Promise<boolean>;
const openHandlers = new WeakMap<Server, OpenHandler[]>();
export const addOpenHandler = (server: Server, answer: OpenHandler) => void openHandlers.set(server, [...(openHandlers.get(server) ?? []), answer]);

async function sendFile(response: ServerResponse, { size, stream }: Content): Promise<void> {
  response.writeHead(200, { ...(size !== undefined && { 'content-length': size }), 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  await pipeline(
    stream,
    async function* (chunks: AsyncIterable<Buffer>) {
      let sent = 0;
      for await (const chunk of chunks) {
        sent += chunk.length;
        yield chunk;
      }
      if (size !== undefined && sent !== size) throw new Error('the file was cut short while it was sent');
    },
    response,
  );
}

function send(response: ServerResponse, { status, body }: { status: number; body: unknown }): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export async function listen(server: Server, port: number): Promise<string> {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return urlOf(server);
}

export const urlOf = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
