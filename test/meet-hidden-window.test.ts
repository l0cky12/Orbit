import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it, vi } from 'vitest';
import { canHideWindow, hiddenWindow } from '../src/meet/hidden-window.js';
import { makeHome } from './helpers.js';

/** A stand-in for hyprctl. It answers `eval` with the reply and lists the window on the given workspace. */
function desktop(reply = 'ok') {
  const folder = join(makeHome().path, 'bin');
  const file = (name: string) => join(folder, name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file('log'), '');
  writeFileSync(file('clients'), '[]');
  writeFileSync(file('hyprctl'), `#!/bin/sh
    if [ "$1" = eval ]; then echo "$2" >> '${file('log')}'; echo '${reply}'; else cat '${file('clients')}'; fi`, { mode: 0o700 });
  vi.stubEnv('PATH', folder + ':/usr/bin:/bin');
  vi.stubEnv('HYPRLAND_INSTANCE_SIGNATURE', 'test');
  return {
    log: () => readFileSync(file('log'), 'utf8'),
    place: (flag: string, name: string) => writeFileSync(file('clients'), JSON.stringify([
      { class: 'firefox', workspace: { name: '1' } }, { class: flag.replace('--class=', ''), workspace: { name } },
    ])),
  };
}

describe.runIf(process.platform === 'linux')('a guest window out of sight', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('needs Hyprland', ({ expect }) => {
    desktop();
    expect(canHideWindow()).toBe(true);
    vi.stubEnv('HYPRLAND_INSTANCE_SIGNATURE', '');
    expect(canHideWindow()).toBe(false);
    vi.stubEnv('HYPRLAND_INSTANCE_SIGNATURE', 'test');
    vi.stubEnv('PATH', makeHome().path);
    expect(canHideWindow()).toBe(false);
  });

  it('reports an error that hyprctl prints with a successful exit code', async ({ expect }) => {
    desktop('error: unknown command');
    await expect(hiddenWindow()).rejects.toThrow('refused');
  });

  it('moves only its own window and trusts where Hyprland says it is', async ({ expect }) => {
    const { log, place } = desktop();
    const window = await hiddenWindow();
    expect(log()).toContain('special:skydocked silent');
    place(window.flag, 'special:skydocked');
    expect(await window.locate()).toBe(false);
    place(window.flag, '1');
    await window.move(true);
    expect(window.visible).toBe(true);
    expect(log()).toContain(window.flag.replace('--class=', 'class:^'));
    await expect(window.move(false)).rejects.toThrow('did not move');
    expect(window.visible).toBe(true);
  });
});
