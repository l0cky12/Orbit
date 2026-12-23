import { join } from 'node:path';
import { CliRunner } from './cli-runner.js';
import { findApiKey, loadConfig, loadOrCreateToken, loadSecrets, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { createApi, listen } from './http.js';
import { createLogger, errorMessage } from './logger.js';
import { McpServers } from './mcp.js';
import { MemoryStore } from './memory.js';
import { killOwned, sandboxProblem } from './process.js';
import type { ApiKey, Provider } from './provider.js';
import { Providers } from './providers.js';
import { Routines } from './routines/routines.js';
import { Secrets } from './secrets.js';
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

export async function startDaemon(home: string, override: { provider?: Provider } = {}): Promise<Daemon> {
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

async function start(config: Config, override: { provider?: Provider }, releases: (() => void)[]): Promise<Daemon> {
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
  const routines = new Routines({ db, engine, secrets, logger });

  const server = createApi({ engine, providers, log, cron, routines, memory, token, logger });
  releases.push(() => void server.close());
  const url = await listen(server, config.port);
  writeEndpoint(config.home, url);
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
      await Promise.all([engine.stop(), providers.logins.close(), mcp.close()]);
      killOwned(config.home);
      release(releases);
      logger.info('daemon stopped');
    },
  };
}
