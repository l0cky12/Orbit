import { readdirSync, readFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { plainEnv, runProcess } from '../process.js';

/** Sizes are in bytes. */
export type Gpu = { name: string; memory: number; maker: 'nvidia' | 'amd' | 'apple' | 'other' };
export type Computer = { memory: number; cores: number; gpus: Gpu[]; freeDisk: number };

const MIB = 1_048_576;
const QUERY_MS = 10_000;
/** Below this it is a chip that borrows the memory of the computer, which speeds up nothing here. */
const REAL_GPU = 2_000 * MIB;
const DISPLAY_CLASS = String.raw`HKLM\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`;

async function ask(file: string, args: string[]): Promise<string> {
  try {
    const { outcome, stdout } = await runProcess({
      file, args, cwd: process.cwd(), env: plainEnv(), inputFd: 0, feed: (input) => void input.end(),
      captureBytes: MIB, timeoutMs: QUERY_MS, signal: new AbortController().signal,
    });
    return outcome.kind === 'exited' && outcome.code === 0 ? stdout.bytes.toString() : '';
  } catch {
    return '';
  }
}

/** Reads `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits`. */
export const nvidiaGpus = (output: string): Gpu[] =>
  output.split('\n').flatMap((line) => {
    const [, name, mebibytes] = /^(.+), *(\d+)\s*$/.exec(line) ?? [];
    return name && mebibytes ? [{ name: name.trim(), memory: Number(mebibytes) * MIB, maker: 'nvidia' as const }] : [];
  });

/** Reads `reg query <display class> /s`, which has one block for each driver. */
export const registryGpus = (output: string): Gpu[] =>
  output.split(/\r?\n(?=HKEY_)/).flatMap((block) => {
    const name = /^\s+DriverDesc\s+REG_SZ\s+(.+?)\s*$/m.exec(block)?.[1];
    const size = /^\s+HardwareInformation\.qwMemorySize\s+REG_QWORD\s+(0x[\da-f]+)/im.exec(block)?.[1];
    if (!name || !size) return [];
    return [{ name, memory: Number(size), maker: /nvidia/i.test(name) ? ('nvidia' as const) : /amd|radeon/i.test(name) ? ('amd' as const) : ('other' as const) }];
  });

/** Reads the cards that the amdgpu driver describes below `root`. */
export function amdGpus(root = '/'): Gpu[] {
  const drm = join(root, 'sys/class/drm');
  const read = (card: string, file: string) => {
    try {
      return readFileSync(join(drm, card, 'device', file), 'utf8').trim();
    } catch {
      return '';
    }
  };
  let cards: string[] = [];
  try {
    cards = readdirSync(drm).filter((name) => /^card\d+$/.test(name));
  } catch {
    // A system without a display driver has no such folder.
  }
  return cards.flatMap((card) => {
    const memory = Number(read(card, 'mem_info_vram_total'));
    return read(card, 'vendor') === '0x1002' && memory > 0 ? [{ name: read(card, 'product_name') || 'AMD graphics card', memory, maker: 'amd' as const }] : [];
  });
}

async function gpusHere(): Promise<Gpu[]> {
  if (process.platform === 'darwin') return process.arch === 'arm64' ? [{ name: cpus()[0]?.model ?? 'Apple chip', memory: Math.floor((totalmem() * 2) / 3), maker: 'apple' }] : [];
  const nvidia = nvidiaGpus(await ask('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']));
  if (process.platform !== 'win32') return [...nvidia, ...amdGpus()];
  const others = registryGpus(await ask('reg.exe', ['query', DISPLAY_CLASS, '/s']));
  return [...nvidia, ...others.filter(({ maker }) => maker !== 'nvidia' || nvidia.length === 0)];
}

export async function thisComputer(folder: string): Promise<Computer> {
  const [gpus, disk] = await Promise.all([gpusHere(), statfs(folder)]);
  return { memory: totalmem(), cores: cpus().length, gpus: gpus.filter(({ memory }) => memory >= REAL_GPU), freeDisk: disk.bavail * disk.bsize };
}

/** Ollama spreads a model over the cards of one maker. */
export function bestGpus(gpus: readonly Gpu[]): { name: string; memory: number; maker: Gpu['maker'] } | null {
  const groups = (['nvidia', 'amd', 'apple'] as const).flatMap((maker) => {
    const cards = gpus.filter((gpu) => gpu.maker === maker);
    return cards[0] ? [{ maker, name: cards[0].name, memory: cards.reduce((sum, { memory }) => sum + memory, 0) }] : [];
  });
  return groups.toSorted((a, b) => b.memory - a.memory)[0] ?? null;
}
