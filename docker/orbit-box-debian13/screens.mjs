import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { isDesktopBot } from '../../dist/boxes/ticket.js';

// Keep desktops alive across viewer disconnects. A Bot may still be using its windows.
const displays = Array.from({ length: 16 }, (_, index) => index + 10);

export function botScreens(run) {
  const screens = new Map();

  async function ensure(bot) {
    const existing = screens.get(bot);
    if (existing) return existing.ready;
    const number = displays.pop();
    if (number === undefined) throw new Error('All Bot desktops are in use');

    const socket = join(run, `vnc-${number}.sock`);
    const env = { ...process.env, DISPLAY: `:${number}`, XAUTHORITY: join(run, `xauthority-${number}`), VNC_SOCKET: socket };
    const child = spawn(join(import.meta.dirname, 'desktop.sh'), { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => child.kill(), 15_000);
      child.stdout.once('data', () => {
        clearTimeout(timeout);
        resolve({ socket, number });
      });
      child.once('error', reject);
      child.once('close', () => {
        clearTimeout(timeout);
        screens.delete(bot);
        displays.push(number);
        reject(new Error('The Bot desktop stopped before it was ready'));
      });
    });
    screens.set(bot, { child, ready });
    return ready;
  }

  // Only the box's agentd needs this route. ORBIT_RUN is private and outside the command sandbox.
  const control = join(run, 'desktops.sock');
  rmSync(control, { force: true });
  const server = createServer(async (request, response) => {
    const bot = request.url.slice(1);
    if (request.method !== 'POST' || !isDesktopBot(bot)) return response.writeHead(400).end();
    try {
      const { number } = await ensure(bot);
      response.end(String(number));
    } catch {
      response.writeHead(503).end();
    }
  });
  server.listen(control);
  const stop = () => {
    server.close();
    for (const { child } of screens.values()) child.kill();
  };
  return { ensure, stop };
}
