import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { isProgram } from '../cli-runner.js';

const run = promisify(execFile);
const program = () => (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(folder => join(folder, 'hyprctl')).find(isProgram);

/** Other desktops give an app no reliable way to hide a window, keep it drawing and bring it back. */
export const canHideWindow = () => !!process.env.HYPRLAND_INSTANCE_SIGNATURE && !!program();

async function hyprctl(...args: string[]): Promise<string> {
  const { HYPRLAND_INSTANCE_SIGNATURE, XDG_RUNTIME_DIR, PATH } = process.env;
  const found = program();
  if (!found) throw new Error('Hyprland is not available');
  const { stdout } = await run(found, args, { timeout: 2000, env: { HYPRLAND_INSTANCE_SIGNATURE, XDG_RUNTIME_DIR, PATH } });
  return stdout.trim();
}

/** Hyprland answers `ok`, or explains the error with a successful exit code. */
async function evaluate(lua: string) {
  if (await hyprctl('eval', lua) !== 'ok') throw new Error('Hyprland refused the window change');
}

export type HiddenWindow = Awaited<ReturnType<typeof hiddenWindow>>;

/** Call before the window opens, so it never appears or takes the focus. The rule only matches these windows
 * and lasts until Hyprland reloads its settings. */
export async function hiddenWindow() {
  const name = 'skydocked-meet-' + randomBytes(6).toString('hex');
  await evaluate(`hl.window_rule({ name = "skydocked-meet", match = { class = "^skydocked-meet-[0-9a-f]+$" },
    workspace = "special:skydocked silent", float = true, center = true, no_initial_focus = true, render_unfocused = true })`);
  let visible = false;
  /** The user can move the window too, so ask Hyprland where it is. */
  async function locate(): Promise<boolean> {
    const windows = JSON.parse(await hyprctl('clients', '-j')) as { class: string; workspace: { name: string } }[];
    const window = windows.find(entry => entry.class === name);
    return visible = !window?.workspace.name.startsWith('special:');
  }
  async function move(show: boolean) {
    await evaluate(`hl.dispatch(hl.dsp.window.move({ window = "class:^${name}$", workspace = "${show ? 'e+0' : 'special:skydocked'}", follow = ${show} }))`);
    if (await locate() !== show) throw new Error('Hyprland did not move the guest window');
  }
  return { flag: '--class=' + name, get visible() { return visible; }, locate, move };
}
