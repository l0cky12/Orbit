import { join } from 'node:path';
import { AnthropicProvider } from './anthropic.js';
import { findApiKey, loadConfig, loadOrCreateToken, loadSecrets, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { FakeProvider } from './fake.js';
import { GeminiProvider } from './gemini.js';
import { createApi, listen } from './http.js';
import { createLogger, errorMessage } from './logger.js';
import { McpServers } from './mcp.js';
import { MemoryStore } from './memory.js';
import { OpenAICompatibleProvider } from './openai-compat.js';
import { killOwned, sandboxProblem } from './process.js';
import type { ApiKey, Provider } from './provider.js';
import { Secrets } from './secrets.js';
import { builtInTools, ToolRegistry } from './tools.js';
import { Workspace } from './workspace.js';

const CRON_TICK_MS = 1_000;

export type Daemon = { url: string; token: string; config: Config; stop(): Promise<void> };

function createProvider(config: Config['provider'], key: ApiKey | undefined): Provider {
  switch (config.kind) {
    case 'fake':
      return new FakeProvider();
    case 'anthropic':
      return new AnthropicProvider(config);
    case 'gemini':
      return new GeminiProvider(config, key);
    default:
      return new OpenAICompatibleProvider(config, key);
  }
}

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
  const engine = new Engine({ log, tools, memory, secrets, provider: override.provider ?? createProvider(config.provider, key), limits: config, logger });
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

  const server = createApi({ engine, log, cron, memory, token, logger });
  releases.push(() => void server.close());
  const url = await listen(server, config.port);
  writeEndpoint(config.home, url);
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
      await Promise.all([engine.stop(), mcp.close()]);
      killOwned(config.home);
      release(releases);
      logger.info('daemon stopped');
    },
  };
}
