import { request } from 'node:http';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { isDesktopBot } from './ticket.js';

/** Resolve the same screen as the signed viewer for a trusted Bot scope. Only use these
 * variables for GUI children. Sandboxed commands must not have access to X11. */
export async function botDesktop(bot: string) {
  const run = process.env.ORBIT_RUN;
  if (!run || process.env.ORBIT_HOME_ACCOUNT_ID !== undefined) return undefined;
  if (!isDesktopBot(bot)) throw new Error('Invalid Bot id for a desktop');
  const options = { method: 'POST', socketPath: join(run, 'desktops.sock'), path: `/${bot}`, agent: false, signal: AbortSignal.timeout(20_000) };
  const number = await new Promise<string>((resolve, reject) => {
    request(options, (response) => resolve(text(response))).on('error', reject).end();
  });
  if (!/^\d{1,3}$/.test(number)) throw new Error('The box could not start this Bot desktop');
  return { DISPLAY: `:${number}`, XAUTHORITY: join(run, `xauthority-${number}`) };
}
