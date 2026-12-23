import { join } from 'node:path';
import { CliRunner } from './cli-runner.js';
import { findApiKey, loadConfig, loadOrCreateToken, loadSecrets, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { createApi, listen } from './http.js';
import { createLogger, errorMessage } from './logger.js';
import { Connectors } from './mcp/connectors.js';
import { presets, type Preset } from './mcp/presets.js';
import { ConnectorStore } from './mcp/store.js';
import { McpServers } from './mcp.js';
import { MemoryStore } from './memory.js';
import { killOwned, sandboxProblem } from './process.js';
import type { ApiKey, Provider } from './provider.js';
import { Providers } from './providers.js';
import { Secrets } from './secrets.js';
import { fold } from './session.js';
import { builtInTools, ToolRegistry } from './tools.js';
import { Workspace } from './workspace.js';

const CRON_TICK_MS = 1_000;

export type Daemon = { url: string; token: string; config: Config; stop(): Promise<void> };

function apiCredentials(): Record<string, string> {
  const names = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

function providerCredentials(key: ApiKey | undefined, stored: Record<string, string>): Record<string, string> {
  if (!key) return {};
  const inFile = stored[key.name];
  return { ...(key.value !== undefined && { [key.name]: key.value }), ...(inFile !== undefined && { [`${key.name} in secrets.json`]: inFile }) };
}

type Override = { provider?: Provider; presets?: Preset[] };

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
  const key = findApiKey(config.provider, stored);
  const injectable = Object.fromEntries(Object.entries(stored).filter(([name]) => name !== key?.name));
  const secrets = new Secrets(injectable, { DAEMON_TOKEN: token, ...apiCredentials(), ...providerCredentials(key, stored) });
  const logger = createLogger(secrets.redactDeep);
  const orphans = killOwned(config.home);
  if (orphans > 0) logger.info('killed processes left by an earlier run', { count: orphans });

  const db = openDatabase(join(config.home, 'agentd.sqlite'));
  releases.push(() => void db.close());
  const log = new EventLog(db, secrets);
  const memory = new MemoryStore(db, secrets, config.memoryTokenBudget);
  const mcp = new McpServers({ config, secrets, log: logger });
  const connectors = new Connectors({
    config,
    store: new ConnectorStore(config.home),
    mcp,
    secrets,
    log: logger,
    presets: override.presets ?? presets,
    hasOpenCall: (name) =>
      log.sessionsWithOpenTurn().some((id) => fold(log.read(id)).turn?.calls.some((call) => !call.finished && call.tool.startsWith(`mcp__${name}__`))),
  });
  const problem = await sandboxProblem(config.home, config.workspace);
  if (problem !== null) logger.error('run_command is off, because bubblewrap (bwrap) cannot start', { reason: problem });
  const tools = new ToolRegistry(builtInTools({ config, workspace: new Workspace(config.workspace), secrets, memory, canRunCommands: problem === null }), mcp);
  const providers = new Providers(config.provider, key, new CliRunner(config.home), override.provider);
  const engine = new Engine({ log, tools, memory, secrets, providers, limits: config, logger });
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

  const server = createApi({ engine, providers, log, cron, memory, connectors, token, logger });
  releases.push(() => void server.close());
  const url = await listen(server, config.port);
  writeEndpoint(config.home, url);
  connectors.start(url);
  engine.resume();
  const tick = () => {
    try {
      cron.tick();
    } catch (error) {
      logger.error('cron tick failed', { error: errorMessage(error) });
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
      await Promise.all([engine.stop(), providers.logins.close(), mcp.close()]);
      killOwned(config.home);
      release(releases);
      logger.info('daemon stopped');
    },
  };
}
