import { readConfig } from './config.ts';
import { log } from './errors.ts';
import { startService } from './service.ts';

try {
  const service = await startService(readConfig(process.env));
  log('started', { url: service.url });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void service.stop().then(() => process.exit(0)));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
