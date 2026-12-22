import { cpus, loadavg } from 'node:os';

export function summarize(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] ?? NaN;
  const round = (n: number) => Number(n.toFixed(2));
  return { runs: sorted.length, medianMs: round(at(0.5)), minMs: round(at(0)), p95Ms: round(at(0.95)), maxMs: round(at(1)) };
}

export async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await fn();
  return { ms: performance.now() - start, value };
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function machine() {
  return { node: process.version, cores: cpus().length, load1m: Number((loadavg()[0] ?? 0).toFixed(2)) };
}
