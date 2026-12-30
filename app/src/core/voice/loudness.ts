/** Turns an RMS level into a height from 0 to 1. Speech lies between -54 and -12 dBFS, and quieter sound stays at 0. */
export const heightOf = (rms: number) => Math.max(0, Math.min(1, (20 * Math.log10(rms) + 54) / 42));
