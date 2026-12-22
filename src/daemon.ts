import { join } from 'node:path';
import { AnthropicProvider } from './anthropic.js';
import { loadConfig, loadOrCreateToken, loadSecrets, writeEndpoint, type Config } from './config.js';
import { CronScheduler } from './cron.js';
import { lockHome, openDatabase } from './db.js';
import { Engine } from './engine.js';
import { EventLog } from './events.js';
import { FakeProvider } from './fake.js';
import { createApi, listen } from './http.js';
import { createLogger, errorMessage } from './logger.js';
import { McpServers } from './mcp.js';
import { MemoryStore } from './memory.js';
import { killOwned } from './process.js';
import type { Provider } from './provider.js';
import { Secrets } from './secrets.js';
import { builtInTools, ToolRegistry } from './tools.js';
import { Workspace } from './workspace.js';

const CRON_TICK_MS = 1_000;

export type Daemon = { url: string; token: string; config: Config; stop(): Promise<void> };

function createProvider(config: Config['provider']): Provider {
  return config.kind === 'fake' ? new FakeProvider() : new AnthropicProvider(config);
}

function apiCredentials(): Record<string, string> {
  const names = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
  return Object.fromEntries(names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
}

export async function startDaemon(home: string, override: { provider?: Provider } = {}): Promise<Daemon> {
  const config = loadConfig(home);
  const lock = lockHome(config.home);
  const token = loadOrCreateToken(config.home);
  const secrets = new Secrets(loadSecrets(config.home), { DAEMON_TOKEN: token, ...apiCredentials() });
  const logger = createLogger(secrets.redact);
  const orphans = killOwned(config.home, null);
  if (orphans > 0) logger.info('killed processes left by an earlier run', { count: orphans });

  const db = openDatabase(join(config.home, 'agentd.sqlite'));
  const log = new EventLog(db, secrets);
  const memory = new MemoryStore(db, config.memoryTokenBudget);
  const mcp = new McpServers({ config, secrets, log: logger });
  const tools = new ToolRegistry(builtInTools({ config, workspace: new Workspace(config.workspace), secrets, memory }), mcp);
  const engine = new Engine({ log, tools, memory, secrets, provider: override.provider ?? createProvider(config.provider), limits: config, logger });
  const cron = new CronScheduler(db, secrets, (job, scheduledFor) => {
    const sessionId = engine.createSession(`Scheduled: ${job.prompt.slice(0, 60)}`, { kind: 'cron', jobId: job.id, scheduledFor });
    engine.post(sessionId, job.prompt);
    return sessionId;
  });

  const server = createApi({ engine, log, cron, memory, token, logger });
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
      await engine.stop();
      await mcp.close();
      killOwned(config.home, null);
      db.close();
      lock.close();
      logger.info('daemon stopped');
    },
  };
}
