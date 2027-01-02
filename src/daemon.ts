import { ruleTool } from './app-settings/rule.js';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiKeys, savedKeyName } from './api-keys.js';
import { AppSettings } from './app-settings/app-settings.js';
import { addAppSettingsRoutes } from './app-settings/routes.js';
import { appSettingsTools } from './app-settings/tools.js';
import { Attachments } from './attachments.js';
import { computerTools } from './boxes/bot-tools.js';
import { ByoBoxes } from './boxes/byo-boxes.js';
import { MovedBots } from './boxes/moved-bots.js';
import { moveTool } from './boxes/move-tool.js';
import { Browser } from './browser/browser.js';
import { removeChromiumProfile } from './browser/chromium.js';
import { SiteLogins } from './browser/logins.js';
import { ManagedChrome } from './browser/managed-chrome.js';
import { startHomeRoute, startNetworkRoute } from './home-route.js';
import { PrivateNetwork } from './boxes/private-network.js';
import { isBrowsable, startPublicProxy } from './browser/proxy.js';
import { browserTools } from './browser/tools.js';
import { BotComputers } from './boxes/bot-computers.js';
import { BotBrowsers, botToolRoutes, isOpenBox } from './boxes/box-tools.js';
import { BoxHosts } from './boxes/hosts.js';
import { askQuestionTool } from './cards/question/tool.js';
import { CliRunner } from './cli-runner.js';
import { vaultFormRoutes } from './cards/vault-form/routes.js';
import { vaultFormTool } from './cards/vault-form/tool.js';
import { isUnfinished, VaultForms } from './cards/vault-form/vault-forms.js';
import { openInBrowser } from './open-in-browser.js';
import { UsageHistory } from './usage.js';
import { UsageLimits } from './usage-limits.js';
import { Vault } from './cards/vault-form/vault.js';
import { addChatFollowUpRoutes, addLocalQueueRoutes } from './chat-follow-up-routes.js';
import { ChatTasks } from './chat-tasks.js';
import { ChatFollowUps } from './chat-follow-ups.js';
import { SkydockedCloud } from './cloud/cloud.js';
import { loadConfig, loadOrCreateToken, loadSecrets, providerConfigs, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { GoogleApps } from './google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME, findClient, GOOGLE_URLS, type GoogleUrls } from './google/oauth.js';
import { SLACK_SETTINGS, SlackApps, type SlackSettings } from './connectors/slack/apps.js';
import { SLACK_SERVER } from './connectors/slack/tools.js';
import { addSlackRoutes } from './connectors/slack/routes.js';
import { bindAccount } from './home/account.js';
import { hostedOf, OWNS_FILE_KEY } from './hosted-providers.js';
import { startHomeGateway } from './home/gateway.js';
import { addHomeVault } from './home/vault.js';
import { Moves } from './home/move.js';
import { addImportRoutes } from './home/snapshot.js';
import { addProfileRoutes, HomeProfile } from './home/profile.js';
import { addSyncRoutes } from './home/sync.js';
import { addRoutes, createApi, HttpError, listen, ok } from './http.js';
import { sharedKeychain, type Keychain, type KeychainKind } from './keychain.js';
import { Library } from './library.js';
import { LinkPreviews } from './link-preview.js';
import { Calls } from './live-call/calls.js';
import { loopback } from './live-call/loopback.js';
import { addCallRoutes } from './live-call/routes.js';
import { VoiceCalls } from './voice-calls/calls.js';
import { addVoiceCallRoutes } from './voice-calls/routes.js';
import { CallWords } from './voice-calls/words.js';
import { createLogger } from './logger.js';
import { describeError } from './log-fields.js';
import { loadApns } from './notifications/apns.js';
import { Notifications } from './notifications/notifications.js';
import { addNotificationRoutes } from './notifications/routes.js';
import { CliAccounts } from './mcp/cli-accounts.js';
import { Connectors } from './mcp/connectors.js';
import { presets, type Preset } from './mcp/presets.js';
import { ConnectorStore } from './mcp/store.js';
import type { TailnetsDeps } from './mcp/tailnets.js';
import { McpServers } from './mcp.js';
import { ChatNotes } from './meet/chat-notes.js';
import { addRecordingRoutes } from './meet/recording-routes.js';
import { recordingTools } from './meet/recording-tools.js';
import { Recordings } from './meet/recordings.js';
import { SavedProfiles } from './meet/saved-profiles.js';
import { MemoryStore } from './memory.js';
import { SourceLinks } from './memories/links.js';
import { addMemoryRoutes } from './memories/routes.js';
import { memorySourceTool } from './memories/tool.js';
import { relayUrl } from './pages/relay.js';
import { PageRenderer } from './pages/render.js';
import { addPageRoutes } from './pages/routes.js';
import { PageStore } from './pages/store.js';
import { pageTools } from './pages/tools.js';
import { ToolPolicy } from './policy.js';
import { killOwned, sandboxProblem } from './process.js';
import type { Provider } from './provider.js';
import { ProviderAccounts } from './provider-accounts.js';
import { Orchestrator } from './multi-agent/orchestrator.js';
import { addMultiAgentRoutes } from './multi-agent/routes.js';
import { Providers, skillProviders } from './providers.js';
import { addSuggestionRoutes } from './routines/suggestion-routes.js';
import { RoutineSuggestions } from './routines/suggestions.js';
import { Reminders, addReminderRoutes } from './reminders/reminders.js';
import { Sources } from './reminders/sources.js';
import { Routines } from './routines/routines.js';
import { MessageSearch } from './search.js';
import { SavedKeys } from './saved-keys.js';
import { Secrets } from './secrets.js';
import { fold } from './session.js';
import { MarketCatalogs } from './skills/market-catalog.js';
import { addMarketRoutes } from './skills/market-routes.js';
import { SkillPacks } from './skills/skill-packs.js';
import { AvailableSkills } from './skills/available-skills.js';
import { PulledSkillStore } from './skills/pulled-skills.js';
import { SkillAccess } from './skills/skill-access.js';
import { sortSkills } from './skills/sorter.js';
import { SkillStore } from './skills/skills.js';
import { builtInTools, commandTools, ToolRegistry } from './tools.js';
import { initializeTrustedCAs } from './trusted-ca.js';
import { weather } from './weather.js';
import { webSearch } from './web-search.js';
import { addVaultRoutes } from './vault/routes.js';
import { vaultListTool } from './vault/tool.js';
import { VaultStore } from './vault/vault-store.js';
import { SPEECH_KEY_OWNERS, SpeechProviders } from './speech.js';
import { GITHUB_API, GitHubApi } from './triggers/github.js';
import { Hooks } from './triggers/hooks.js';
import { Pollers } from './triggers/pollers.js';
import { Triggers } from './triggers/triggers.js';
import { Workspace } from './workspace.js';
import { Dictionary } from './voice/dictionary.js';
import { DraftCards } from './cards/draft-send/cards.js';
import { sendWithGmail, sendWithSlack } from './cards/draft-send/connectors.js';
import { decisionIndex } from './decision-index.js';
import { pendingCards } from './pending-cards.js';
import { draftCardRoutes } from './cards/draft-send/routes.js';
import { draftTool } from './cards/draft-send/tool.js';
import { endedCleanly, logFolder, openJournal } from './journal.js';
import { ownVersion } from './version.js';

const CRON_TICK_MS = 1_000;
const KEYS_WAIT_MS = 2_000;

export type Daemon = { url: string; homeUrl: string | null; token: string; config: Config; stop(): Promise<void> };

export type Override = {
  managedAccountId?: string;
  provider?: Provider;
  presets?: Preset[];
  cliFolders?: string[];
  speechFetch?: typeof fetch;
  calls?: { leaseMs?: number; retryMs?: readonly number[] };
  vaultFetch?: typeof fetch;
  cloudFetch?: typeof fetch;
  movedBots?: { addressOf?: (address: string) => string; retryMs?: number; giveUpAfterMs?: number };
  keychain?: KeychainKind;
  google?: { urls: GoogleUrls; desktopClientFile?: URL };
  isBrowsable?: (address: string) => boolean;
  browserArgs?: string[];
  browserSource?: string;
  recordings?: { claimedWithinMs?: number };
  githubUrl?: string;
  openVault?: () => Promise<Keychain>;
  slack?: { settings: SlackSettings; openVault: () => Promise<Keychain> };
  tailnet?: Pick<TailnetsDeps, 'program' | 'openPage'>;
};

export async function startDaemon(home: string, override: Override = {}): Promise<Daemon> {
  const config = loadConfig(home);
  const lock = lockHome(config.home);
  const releases: Cleanup[] = [() => void lock.close()];
  try {
    return await start(config, override, releases);
  } catch (error) {
    await release(releases);
    throw error;
  }
}

const PRUNE_LOG_MS = 3_600_000;

type Cleanup = () => void | Promise<void>;

async function release(releases: Cleanup[]): Promise<void> {
  for (const step of releases.reverse()) await step();
}

async function start(config: Config, override: Override, releases: Cleanup[]): Promise<Daemon> {
  let reloadBrowserTrust = () => {};
  releases.push(initializeTrustedCAs(config.home, () => reloadBrowserTrust()));
  const token = loadOrCreateToken(config.home);
  const stored = loadSecrets(config.home);
  const configs = providerConfigs(config);
  const named = [config.provider, ...config.providers].map(({ kind }) => kind);
  // A Bot can have a secret such as HF_TOKEN in secrets.json, so agentd takes a name only for a provider that it always had or that config.json names.
  const leavesFile = ({ kind }: { kind: string }) => hostedOf(kind) !== undefined && !OWNS_FILE_KEY.has(kind) && !named.includes(kind as never);
  const keyOwners = [...configs, ...SPEECH_KEY_OWNERS];
  const fileOwners = keyOwners.filter((owner) => !leavesFile(owner));
  const keyNames = [...fileOwners.map(savedKeyName), CLIENT_ID_NAME, CLIENT_SECRET_NAME];
  const googleClient = findClient(stored, override.google?.desktopClientFile);
  const injectable = Object.fromEntries(Object.entries(stored).filter(([name]) => !keyNames.includes(name)));
  const secrets = new Secrets(injectable, { DAEMON_TOKEN: token, ...(googleClient && { [CLIENT_SECRET_NAME]: googleClient.secret }) });
  const journal = openJournal(logFolder(config.home));
  releases.unshift(() => journal.close());
  const logger = createLogger(secrets.redactDeep, journal);
  if (!endedCleanly(logFolder(config.home))) logger.error('the last run of agentd did not stop in order');
  const orphans = killOwned(config.home);
  if (orphans > 0) logger.info('killed processes left by an earlier run', { count: orphans });
  const openVault = override.openVault ?? sharedKeychain({ home: config.home, ...(override.keychain && { backend: override.keychain }) });
  const savedKeys = new SavedKeys({ home: config.home, names: fileOwners.flatMap((owner) => savedKeyName(owner) ?? []), openKeychain: openVault, secrets, logger });
  const keys = new ApiKeys(savedKeys, secrets, keyOwners);
  const opensKeys = savedKeys.ready().catch((error: unknown) => logger.error('no Bot can answer until the saved API keys open', describeError(error)));

  const db = openDatabase(join(config.home, 'agentd.sqlite'));
  releases.push(() => void db.close());
  const owner = bindAccount(config.home, db, override.managedAccountId);
  const accountId = override.managedAccountId ?? owner?.account.id;
  const privateHomeCli = !!accountId && (process.env.SKYDOCKED_PRIVATE_HOME_CLI ?? process.env.ORBIT_PRIVATE_HOME_CLI) === '1';
  const words = new CallWords(db, join(config.home, 'call-words.sqlite'));
  const log = new EventLog(db, secrets, words);
  const memory = new MemoryStore(db, secrets, config.memoryTokenBudget);
  const skills = new SkillStore(config.home, secrets);
  const skillAccess = new SkillAccess(db);
  const pulledSkills = new PulledSkillStore(skillAccess, skillProviders, secrets, config.outputLimitBytes, logger);
  void pulledSkills.pull();
  const callsOf = (id: string) => fold(log.read(id)).turn?.calls ?? [];
  const policy = new ToolPolicy(config.home);
  const mcp = new McpServers({
    onListing: (name, tools) => policy.clearAppAllows(name, tools),
    config,
    secrets,
    log: logger,
    wasApproved: ({ sessionId, callId }) => callsOf(sessionId).some((call) => call.callId === callId && call.access === 'needs_approval'),
  });
  const cliRunner = new CliRunner(config.home, override.cliFolders);
  const connectorStore = new ConnectorStore(config.home);
  const connectors = new Connectors({
    config,
    store: connectorStore,
    forgetGrants: name => policy.clearAppAllows(name),
    mcp,
    secrets,
    log: logger,
    presets: override.presets ?? presets,
    cliAccounts: new CliAccounts(cliRunner),
    tailnet: override.tailnet,
    hasOpenCall: (name, except) =>
      log.sessionsWithOpenTurn().some((id) => callsOf(id).some(({ finished, tool }) => !finished && tool.startsWith(`mcp__${name}__`) && tool !== `mcp__${name}__${except}`)),
  });
  const isTaken = (server: string) => Object.hasOwn(config.mcpServers, server) || connectorStore.get(server) !== undefined;
  const providers = new Providers(config.provider, configs, keys, cliRunner, new ProviderAccounts(config.home, savedKeys), config.home, config.workspace, override.provider);
  void providers.settleAll().catch((error: unknown) => logger.error('could not check the provider accounts', describeError(error)));
  const google = new GoogleApps({
    config,
    mcp,
    secrets,
    log: logger,
    client: googleClient,
    urls: override.google?.urls ?? GOOGLE_URLS,
    openVault,
    isTaken,
  });
  const vaultStore = new VaultStore({ home: config.home, openKeychain: openVault, secrets, logger, fetch: override.vaultFetch, isUnfinished: (savedBy) => isUnfinished(log, savedBy) });
  secrets.attach(vaultStore);
  const vault = new Vault(vaultStore, secrets);
  const ready = async () => {
    await Promise.all([vaultStore.ready(), savedKeys.ready()]);
  };
  const readsVault = vaultStore.migrate(Object.keys(injectable)).catch((error: unknown) => logger.error('secrets.json was not moved to the Vault', describeError(error))).then(vaultStore.ready);
  readsVault.catch((error: unknown) => logger.error('no Bot can answer until the Vault opens', describeError(error)));
  const workspace = new Workspace(config.workspace);
  const pages = { pages: new PageStore(db, secrets), renderer: new PageRenderer(secrets), findRelay: () => relayUrl(token) };
  let activeGitHub: GitHubApi | undefined;
  const github = () => {
    if (!activeGitHub?.current()) activeGitHub = new GitHubApi({ url: override.githubUrl ?? GITHUB_API, ...connectors.githubSession() });
    return activeGitHub;
  };
  const packs = new SkillPacks(db, new MarketCatalogs(github, config.skillCatalogs, { home: !!accountId }), secrets);
  const availableSkills = new AvailableSkills(skills, pulledSkills, packs, skillAccess);
  const homeRoute = override.managedAccountId ? startHomeRoute(config.home) : undefined;
  if (homeRoute) releases.push(() => homeRoute.close());
  const networkRoute = homeRoute && startNetworkRoute();
  const network = networkRoute && new PrivateNetwork(config.home, networkRoute);
  if (network) {
    releases.push(() => networkRoute.close(), () => network.close());
    // Home also works without its hosts, so a missing ssh must not keep it from starting.
    await network.open().catch((error: unknown) => logger.error('Home cannot use hosts on the network of its owner', describeError(error)));
  }
  const builtIn = builtInTools({ config, workspace, secrets, memory, skills, availableSkills });
  const tools = new ToolRegistry([...builtIn, memorySourceTool({ memory, log }), ...commandTools({ config, workspace, secrets, isLocal: false }), webSearch(secrets, config.outputLimitBytes, homeRoute?.dial), openInBrowser(secrets, process.platform === 'win32' && !homeRoute), weather(secrets, config.outputLimitBytes, homeRoute?.dial), askQuestionTool(), ...pageTools({ ...pages, outputLimitBytes: config.outputLimitBytes })], mcp, policy);
  const stopping = new AbortController();
  releases.push(() => stopping.abort());
  const checkedCommandTools = async () => {
    const problem = await sandboxProblem(config.home, config.workspace, stopping.signal);
    if (stopping.signal.aborted) return [];
    if (problem !== null) {
      logger.error(`run_command is off, because ${process.platform === 'win32' ? 'the Windows sandbox' : 'bubblewrap (bwrap)'} cannot start`, { reason: problem });
      return [];
    }
    const commandProxy = homeRoute && join(config.home, 'command-egress.sock');
    if (commandProxy) {
      rmSync(commandProxy, { force: true });
      const proxy = await startPublicProxy(isBrowsable, homeRoute.dial, commandProxy);
      releases.push(() => proxy.close());
    }
    return commandTools({ config, workspace, secrets, isLocal: true, ...(commandProxy && { commandProxy }) });
  };
  // The check starts processes, which takes a while on Windows. agentd already answers, but no Bot takes a step before the check ends.
  const localCommands = checkedCommandTools().catch((error: unknown) => {
    logger.error('run_command is off, because its proxy cannot start', describeError(error));
    return [];
  });
  tools.addLater(localCommands);
  const readyForBots = async () => {
    await tools.settled;
    await ready();
  };
  const dictionary = new Dictionary(db, secrets);
  const sorting = new AbortController();
  releases.push(() => sorting.abort());
  pulledSkills.sortWith(sortSkills(() => providers.resolve(config.approvalReviewer ?? null)), sorting.signal);
  await removeChromiumProfile(config.home);
  const chrome = new ManagedChrome({
    home: config.home, configured: config.browser.path, logger, args: override.browserArgs, source: override.browserSource,
    // Google has this Chrome for 64-bit x86 only. A cloud computer comes with its own Chromium.
    canInstall: !accountId && process.platform === 'linux' && process.arch === 'x64',
  });
  const hasTools = chrome.canInstall || chrome.find() !== null;
  if (!hasTools) logger.info('the browser tools are off, because there is no Chromium', { configured: config.browser.path !== undefined });
  const browser = new Browser({ ...(homeRoute && { route: homeRoute.dial }), program: () => chrome.find(), args: override.browserArgs ?? [], home: config.home, idleMs: config.browser.idleMs, logger, secrets, isAllowed: override.isBrowsable ?? isBrowsable });
  const attachments = new Attachments(workspace);
  const botBrowsers = !isOpenBox() ? null : new BotBrowsers({ program: () => chrome.find(true), args: override.browserArgs ?? [], home: config.home, idleMs: config.browser.idleMs, logger, secrets, isAllowed: override.isBrowsable ?? isBrowsable });
  reloadBrowserTrust = () => {
    void browser.reloadTrust().catch((error: unknown) => logger.error('browser trust could not reload', describeError(error)));
  };
  const siteLogins = new SiteLogins(openVault, secrets, vaultStore.requireUnlocked);
  chrome.onInstalled(() => browser.recheck());
  chrome.keepUpdated();
  tools.add(browserTools({ browser: hasTools ? browser : null, logins: siteLogins, attachments, config, secrets }));
  tools.add([vaultFormTool(vault), vaultListTool(vaultStore, config.outputLimitBytes, secrets)]);
  const suggestions = new RoutineSuggestions({
    db, google, tools, providers,
    owns: (botId, sessionId) => team.roster.get(botId)?.sessionId === sessionId,
    pause: (id) => {
      if (routines.get(id)?.paused === false) routines.update(id, { paused: true });
    },
  });
  const followUps = new ChatFollowUps(db, accountId ?? 'local', secrets);
  const boxHosts = new BoxHosts({ home: config.home, source: { image: config.byoBoxImage, repository: config.boxSource }, secrets, openKeychain: openVault, hasBot: (id) => !!team.roster.get(id), network });
  releases.push(() => boxHosts.close());
  const botComputers = new BotComputers({ hosts: boxHosts, workspace, attachments, logins: siteLogins });
  const usage = new UsageHistory(db, secrets);
  const usageLimits = new UsageLimits(db, usage, (selection) => providers.isFree(selection));
  const engine = new Engine({ google, workspace, usageLimits, computers: botComputers, approvalReviewer: config.approvalReviewer, suggestions, log, tools, memory, skills: availableSkills, secrets, providers, attachments, limits: config, logger, ready: readyForBots, holdFollowUps: (id) => followUps.setPaused(id, true) });
  const news = new ChatNotes(engine, log);
  releases.push(() => news.close());
  // The recorder of the desktop app works on Linux only.
  const recordings = accountId || process.platform === 'win32' ? null : new Recordings({
    db, providers, tools, google, secrets, logger, reviewer: config.approvalReviewer, profiles: new SavedProfiles(config.home),
    bots: { get: (id) => team.roster.get(id), list: () => team.roster.list() }, say: news.post.bind(news), ...override.recordings,
  });
  let moved: MovedBots | null = null;
  const team = new Orchestrator({ saveBot: (design) => profile.createBot(design), cards: () => cards(), db, log, engine, tools, secrets, logger, followUps, outputLimitBytes: config.outputLimitBytes, onBotCleared: (bot) => { reminders.forget(bot); recordings?.forget(bot); moved?.forget(bot); }, isOnCall: (sessionId) => voiceCalls.isLive(sessionId) });
  // Skydocked Home has no single desktop that owns these settings.
  const appSettings = accountId ? null : new AppSettings({ db, bots: team.roster, secrets });
  if (appSettings) tools.add([...appSettingsTools(appSettings), ruleTool(policy.permissions)]);
  if (recordings) {
    const botOf = (sessionId: string) => {
      const agent = team.roster.ofSession(sessionId);
      return agent && !team.rooms.isSeat(sessionId) ? agent : null;
    };
    const typedIn = (sessionId: string) => {
      const events = log.read(sessionId);
      const { turn } = fold(events);
      const started = events.find((event) => event.kind === 'turn_started' && event.turnId === turn?.turnId);
      return started?.kind === 'turn_started' && started.userStarted && !started.from && !started.card && !started.voiceCall ? started.text : null;
    };
    tools.add(recordingTools({ recordings, botOf, typedIn, secrets, outputLimitBytes: config.outputLimitBytes }));
  }
  const cron = new CronScheduler({
    db,
    secrets,
    logger,
    wake(job, scheduledFor) {
      const sessionId = engine.createSession(`Scheduled: ${secrets.redact(job.prompt).slice(0, 60)}`, { kind: 'cron', jobId: job.id, scheduledFor });
      engine.post(sessionId, job.prompt);
      return sessionId;
    },
  });
  const byoBoxes = new ByoBoxes({ image: config.byoBoxImage, secrets, openKeychain: openVault, ...(override.cloudFetch && { send: override.cloudFetch }) });
  // A box has no keychain of the user, and it cannot reach the clouds for them.
  const computers = accountId ? null : computerTools(byoBoxes);
  moved = accountId ? null : new MovedBots({
    db, log, logger, policy, secrets, boxes: byoBoxes, bots: team.roster, isIdle: (id) => engine.view(id)?.status === 'idle', ...override.movedBots,
  });
  if (moved) engine.useRemote(moved);
  const move = moved && moveTool(moved, team.roster);
  if (computers && move) tools.add([...computers.tools, move.tool]);
  const vaultForms = new VaultForms({ engine, log, vault, ...(computers && move && { appForms: new Map([...computers.forms, ...move.forms]) }) });
  const routines = new Routines({ db, engine, secrets, logger, suggestions });
  const triggers = new Triggers({ db, routines, secrets });
  const hooks = new Hooks({ routines, triggers, secrets, openVault, logger });
  const pollers = new Pollers({ db, routines, triggers, google, github, secrets, logger, ready });
  const publicUrl = config.publicUrl?.replace(/\/+$/, '') ?? null;
  const slack = new SlackApps({ home: config.home, routines, events: log, mcp, secrets, log: logger, settings: SLACK_SETTINGS, openVault, isTaken, ...override.slack });
  releases.push(() => slack.close());
  const draftCards = new DraftCards({ db, secrets, google, policy, connectors: { gmail: sendWithGmail(google), slack: sendWithSlack(slack) } });
  tools.add([draftTool(draftCards.create.bind(draftCards), secrets, (wanted) => google.draftAddress(wanted))]);

  const cloud = new SkydockedCloud({ url: config.cloudUrl, secrets, openKeychain: openVault });
  const tasks = new ChatTasks(db, log, engine, team.roster, secrets, logger, recordings);
  const profile = new HomeProfile({ db, team, engine, tasks, secrets, selection: providers.selection });
  const storage = { db, profile, log, secrets };
  const moves = new Moves(db, followUps);
  const reminders = new Reminders({
    db, owner: accountId ?? 'local', secrets, meetings: recordings, sources: new Sources(google, tools),
    owns: (bot, session) => team.roster.get(bot)?.sessionId === session,
    active: () => !moves.frozen, failed: (error) => logger.error('Could not check a private reminder', describeError(error)),
    unavailable: (error) => logger.error('the source of a reminder could not be read', describeError(error)),
    due: (kind) => logger.info('a reminder is due', { kind }),
  });
  const index = decisionIndex(db, secrets);
  const cards = pendingCards({ index, drafts: draftCards, log, secrets });
  const voiceCalls = new VoiceCalls({ db, log, words, engine, secrets, logger, hasWorker: (sessionId) => team.hasWorker(sessionId), ...override.calls });
  const server = createApi({ tasks, placeOf: (id) => moved?.placeOf(id) ?? null, home: !!accountId, isPrivateHome: !!owner, privateHomeCli, writing: moves.writing.bind(moves), cloud, engine, providers, log, cron, routines, hasBot: (id) => !!team.roster.get(id), memory, dictionary, search: new MessageSearch(db, secrets), usage, usageLimits, skills, availableSkills, pulledSkills, skillAccess, library: new Library(workspace), attachments, browser, chrome, siteLogins, connectors, google, slack, tools, policy, secrets, linkPreviews: new LinkPreviews(), boxHosts, speech: new SpeechProviders(keys, config.home, override.speechFetch), byoBoxes, triggers, hooks, pollers, publicUrl, token, logger, cardRoutes: [...vaultFormRoutes(vaultForms, moved ?? undefined), ...draftCardRoutes(draftCards)], approvalRefusal: vaultForms.approvalRefusal, ready });
  releases.push(() => void server.close());
  const dispatch = followUps.connect({ engine, log, ready, logger, active: () => !moves.frozen });
  releases.push(dispatch.close);
  addChatFollowUpRoutes(server, { engine, queue: followUps, selection: providers.selection, kick: dispatch.kick });
  if (!accountId) addLocalQueueRoutes(server, followUps);
  if (appSettings && moved) addAppSettingsRoutes(server, appSettings, moved);
  const notifications = new Notifications({ home: config.home, db, log, secrets, logger, apns: loadApns(config.home, secrets, logger) });
  releases.push(() => notifications.close());
  addReminderRoutes(server, reminders);
  addSuggestionRoutes(server, suggestions, routines);
  addNotificationRoutes(server, notifications);
  addMemoryRoutes(server, { memory, links: new SourceLinks(db, (id) => team.roster.list().find((bot) => bot.sessionId === id)?.id ?? null) });
  addMarketRoutes(server, packs, (id) => !!team.roster.get(id));
  addSlackRoutes(server, slack, () => policy.clearAppAllows(SLACK_SERVER));
  addVoiceCallRoutes(server, { calls: voiceCalls, selection: providers.selection });
  if (isOpenBox()) addRoutes(server, botToolRoutes({ tools: [...builtIn, ...await localCommands], browsers: botBrowsers, workspace, config, secrets }));
  // The app asks this before it restarts for an update.
  addRoutes(server, [['GET', '/v1/working', () => ok({ working: engine.isWorking || voiceCalls.hasLiveCall || recordings?.isWorking === true })]]);
  addVaultRoutes(server, vaultStore);
  if (accountId) addHomeVault(server, { home: config.home, accountId, logger, fetch: override.vaultFetch });
  addPageRoutes(server, pages);
  const calls = new Calls(loopback);
  addCallRoutes(server, { calls, log, token, logger });
  if (recordings) addRecordingRoutes(server, recordings);
  addProfileRoutes(server, profile, keys);
  if (accountId) addSyncRoutes(server, db, accountId);
  homeRoute?.attach(server, token);
  networkRoute?.attach(server, token);
  // An open keyring answers at once, so the first requests find the keys. A locked one must not hold back the start.
  await Promise.race([opensKeys, sleep(KEYS_WAIT_MS, undefined, { ref: false })]);
  const url = await listen(server, config.port);
  const gateway = await startHomeGateway(owner, { url, token }, logger, privateHomeCli);
  let started = false;
  const resume = () => {
    if (!started) {
      connectors.start(url);
      google.start(url);
      slack.start(() => !moves.frozen);
      engine.resume();
      releases.push(tasks.connect(() => !moves.frozen));
      started = true;
    }
    team.start();
  };
  if (gateway) releases.push(() => gateway.close());
  if (accountId) {
    if (moves.frozen) throw new Error('This copy is paused after a move. It cannot host another Skydocked Home.');
    addImportRoutes(server, storage, accountId, () => notifications.skipImportedHistory());
  } else {
    moves.addRoutes(server, storage, {
      settle: () => {
        if (voiceCalls.isBusy) throw new HttpError(409, 'Hang up and wait for the report of your last call before moving.');
        recordings?.beforeMove();
        return Promise.all([reminders.settled(), pollers.settled(), draftCards.followUps.settled()]).then(() => {});
      },
      pause: () => { followUps.pauseAll(); team.stop(); },
      resume,
    });
  }
  addMultiAgentRoutes(server, team, providers.selection, () => !!accountId || profile.shared(), () => appSettings?.hasWaiting() ?? false);
  writeEndpoint(config.home, url, workspace.root);
  if (!moves.frozen) {
    voiceCalls.recover();
    recordings?.recover();
    resume();
  }
  const tick = () => {
    if (moves.frozen) return;
    team.reconcile();
    for (const [name, scheduler] of Object.entries({ cron, routines, triggers: pollers, reminders, suggestions, notifications, gmail: draftCards.followUps })) {
      try {
        scheduler.tick();
      } catch (error) {
        logger.error('a scheduler failed', { service: name, ...describeError(error) });
      }
    }
  };
  tick();
  const timer = setInterval(tick, CRON_TICK_MS);
  void providers.localAi.resume().catch((error: unknown) => logger.error('Ollama did not start', describeError(error)));
  journal.prune();
  const pruning = setInterval(journal.prune, PRUNE_LOG_MS).unref();
  logger.info('daemon started', { version: ownVersion(), provider: config.provider.kind, url, homeUrl: gateway?.url });

  return {
    url,
    homeUrl: gateway?.url ?? null,
    token,
    config,
    async stop() {
      clearInterval(timer);
      clearInterval(pruning);
      dispatch.close();
      stopping.abort();
      await moves.close();
      team.stop();
      calls.close();
      await voiceCalls.close();
      server.close();
      server.closeAllConnections();
      await Promise.all([tools.settled, reminders.close(), draftCards.close(), pollers.close(), engine.stop(), providers.logins.close(), providers.installs.close(), providers.agents.close(), providers.localAi.close(), mcp.close(), browser.close(), botBrowsers?.close(), chrome.close(), recordings?.close()]);
      await Promise.all([connectors.close(), google.close()]);
      await cliRunner.close();
      killOwned(config.home);
      await release(releases);
      logger.info('daemon stopped');
      journal.close();
    },
  };
}
