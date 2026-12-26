import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { ApiKeys, savedKeyName } from './api-keys.js';
import { Attachments } from './attachments.js';
import { ByoBoxes } from './boxes/byo-boxes.js';
import { Browser } from './browser/browser.js';
import { findChromium } from './browser/chromium.js';
import { SiteLogins } from './browser/logins.js';
import { isBrowsable } from './browser/proxy.js';
import { browserTools } from './browser/tools.js';
import { CliRunner } from './cli-runner.js';
import { OrbitCloud } from './cloud/cloud.js';
import { chromiumProfile, loadConfig, loadOrCreateToken, loadSecrets, providerConfigs, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { GoogleApps } from './google/apps.js';
import { CLIENT_ID_NAME, CLIENT_SECRET_NAME, findClient, GOOGLE_URLS, type GoogleUrls } from './google/oauth.js';
import { createApi, listen } from './http.js';
import { sharedKeychain, type Keychain, type KeychainKind } from './keychain.js';
import { Library } from './library.js';
import { LinkPreviews } from './link-preview.js';
import { createLogger, errorMessage } from './logger.js';
import { loadApns } from './notifications/apns.js';
import { Notifications } from './notifications/notifications.js';
import { addNotificationRoutes } from './notifications/routes.js';
import { CliAccounts } from './mcp/cli-accounts.js';
import { Connectors } from './mcp/connectors.js';
import { presets, type Preset } from './mcp/presets.js';
import { ConnectorStore } from './mcp/store.js';
import { McpServers } from './mcp.js';
import { MemoryStore } from './memory.js';
import { ToolPolicy } from './policy.js';
import { killOwned, sandboxProblem } from './process.js';
import type { Provider } from './provider.js';
import { Providers, skillProviders } from './providers.js';
import { Routines } from './routines/routines.js';
import { MessageSearch } from './search.js';
import { Secrets } from './secrets.js';
import { fold } from './session.js';
import { AvailableSkills } from './skills/available-skills.js';
import { PulledSkillStore } from './skills/pulled-skills.js';
import { SkillStore } from './skills/skills.js';
import { builtInTools, ToolRegistry } from './tools.js';
import { SPEECH_KEY_OWNERS, SpeechProviders } from './speech.js';
import { Workspace } from './workspace.js';

const CRON_TICK_MS = 1_000;

export type Daemon = { url: string; token: string; config: Config; stop(): Promise<void> };

export type Override = {
  provider?: Provider;
  presets?: Preset[];
  cliFolders?: string[];
  speechFetch?: typeof fetch;
  keychain?: KeychainKind;
  google?: { urls: GoogleUrls };
  isBrowsable?: (address: string) => boolean;
  openVault?: () => Promise<Keychain>;
};

export async function startDaemon(home: string, override: Override = {}): Promise<Daemon> {
  const config = loadConfig(home);
  const lock = lockHome(config.home);
  const releases = [() => void lock.close()];
  try {
    return await start(config, override, releases);
  } catch (error) {
    release(releases);
    throw error;
  }
}

function release(releases: (() => void)[]): void {
  for (const step of releases.reverse()) step();
}

async function start(config: Config, override: Override, releases: (() => void)[]): Promise<Daemon> {
  const token = loadOrCreateToken(config.home);
  const stored = loadSecrets(config.home);
  const configs = providerConfigs(config);
  const keyOwners = [...configs, ...SPEECH_KEY_OWNERS];
  const keyNames = [...keyOwners.map(savedKeyName), CLIENT_ID_NAME, CLIENT_SECRET_NAME];
  const googleClient = findClient(stored);
  const injectable = Object.fromEntries(Object.entries(stored).filter(([name]) => !keyNames.includes(name)));
  const secrets = new Secrets(injectable, { DAEMON_TOKEN: token, ...(googleClient && { [CLIENT_SECRET_NAME]: googleClient.secret }) });
  const keys = new ApiKeys(config.home, stored, secrets, keyOwners);
  const logger = createLogger(secrets.redactDeep);
  const orphans = killOwned(config.home);
  if (orphans > 0) logger.info('killed processes left by an earlier run', { count: orphans });

  const db = openDatabase(join(config.home, 'agentd.sqlite'));
  releases.push(() => void db.close());
  const log = new EventLog(db, secrets);
  const memory = new MemoryStore(db, secrets, config.memoryTokenBudget);
  const skills = new SkillStore(config.home, secrets);
  const pulledSkills = new PulledSkillStore(db, skillProviders, secrets, config.outputLimitBytes);
  void pulledSkills.pull();
  const availableSkills = new AvailableSkills(skills, pulledSkills);
  const callsOf = (id: string) => fold(log.read(id)).turn?.calls ?? [];
  const mcp = new McpServers({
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
    mcp,
    secrets,
    log: logger,
    presets: override.presets ?? presets,
    cliAccounts: new CliAccounts(cliRunner),
    hasOpenCall: (name) => log.sessionsWithOpenTurn().some((id) => callsOf(id).some((call) => !call.finished && call.tool.startsWith(`mcp__${name}__`))),
  });
  const openVault = override.openVault ?? sharedKeychain({ home: config.home, ...(override.keychain && { backend: override.keychain }) });
  const google = new GoogleApps({
    config,
    mcp,
    secrets,
    log: logger,
    client: googleClient,
    urls: GOOGLE_URLS,
    openVault,
    isTaken: (server) => Object.hasOwn(config.mcpServers, server) || connectorStore.get(server) !== undefined,
    ...override.google,
  });
  const problem = await sandboxProblem(config.home, config.workspace);
  if (problem !== null) logger.error('run_command is off, because bubblewrap (bwrap) cannot start', { reason: problem });
  const workspace = new Workspace(config.workspace);
  const policy = new ToolPolicy(config.home);
  rmSync(chromiumProfile(config.home), { recursive: true, force: true });
  const program = findChromium(config.browser.path);
  if (program === null) logger.info('the browser tools are off, because there is no Chromium', { path: config.browser.path ?? 'PATH' });
  const browser = program === null ? null : new Browser({ program, home: config.home, idleMs: config.browser.idleMs, logger, secrets, isAllowed: override.isBrowsable ?? isBrowsable });
  const attachments = new Attachments(workspace);
  const siteLogins = new SiteLogins(openVault, secrets);
  const builtIn = [...builtInTools({ config, workspace, secrets, memory, skills, availableSkills, canRunCommands: problem === null }), ...(browser ? browserTools({ browser, logins: siteLogins, attachments, config, secrets }) : [])];
  const tools = new ToolRegistry(builtIn, mcp, policy);
  const providers = new Providers(config.provider, configs, keys, cliRunner, override.provider);
  const engine = new Engine({ log, tools, memory, skills: availableSkills, secrets, providers, attachments, limits: config, logger });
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
  const routines = new Routines({ db, engine, secrets, logger });

  const byoBoxes = new ByoBoxes({ image: config.byoBoxImage, secrets, openKeychain: openVault });
  const cloud = new OrbitCloud({ url: config.cloudUrl, secrets, openKeychain: openVault });
  const server = createApi({ cloud, engine, providers, log, cron, routines, memory, search: new MessageSearch(db, secrets), skills, availableSkills, pulledSkills, library: new Library(workspace), attachments, browser, siteLogins, connectors, google, tools, policy, linkPreviews: new LinkPreviews(), speech: new SpeechProviders(keys, override.speechFetch), byoBoxes, token, logger });
  releases.push(() => void server.close());
  const notifications = new Notifications({ home: config.home, db, log, secrets, logger, apns: loadApns(config.home, secrets, logger) });
  releases.push(() => notifications.close());
  addNotificationRoutes(server, notifications);
  const url = await listen(server, config.port);
  writeEndpoint(config.home, url);
  connectors.start(url);
  google.start(url);
  engine.resume();
  const tick = () => {
    for (const [name, scheduler] of Object.entries({ cron, routines })) {
      try {
        scheduler.tick();
      } catch (error) {
        logger.error(`${name} tick failed`, { error: errorMessage(error) });
      }
    }
  };
  tick();
  const timer = setInterval(tick, CRON_TICK_MS);
  logger.info('daemon started', { url, workspace: config.workspace });

  return {
    url,
    token,
    config,
    async stop() {
      clearInterval(timer);
      server.close();
      server.closeAllConnections();
      await Promise.all([engine.stop(), providers.logins.close(), providers.installs.close(), mcp.close(), browser?.close()]);
      await Promise.all([connectors.close(), google.close()]);
      killOwned(config.home);
      release(releases);
      logger.info('daemon stopped');
    },
  };
}
