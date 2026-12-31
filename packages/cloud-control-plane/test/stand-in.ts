import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { baseEnv } from './env.ts';
import { fakeFly } from './fake-fly.ts';
import { FakeStripe } from './fake-stripe.ts';

const { FLY_API_TOKEN: flyToken, STRIPE_WEBHOOK_SECRET: webhookSecret } = baseEnv;
const [stripe, fly] = await Promise.all([FakeStripe.start(webhookSecret), fakeFly(flyToken)]);
const folder = mkdtempSync(join(tmpdir(), 'skydocked-cloud-'));
const service = spawn(process.execPath, [fileURLToPath(new URL('../src/main.ts', import.meta.url))], {
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...baseEnv, DATABASE_PATH: join(folder, 'control-plane.sqlite'), STRIPE_API_ORIGIN: stripe.url, FLY_API_ORIGIN: fly.url },
});

createInterface({ input: service.stdout }).on('line', (line) => {
  const { event, url } = JSON.parse(line);
  if (event === 'started') {
    stripe.webhookUrl = `${url}/v1/stripe/webhook`;
    console.log(JSON.stringify({ cloud: url, fly: fly.url, flyToken }));
  } else console.error(line);
});
service.once('exit', (code) => {
  rmSync(folder, { recursive: true, force: true });
  process.exit(code ?? 1);
});
process.stdin.resume().once('end', () => service.kill('SIGTERM'));
