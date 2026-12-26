import { z } from 'zod';
import { WebAddress } from './web-address.js';

const place = { x: z.number().min(0).max(10_000), y: z.number().min(0).max(10_000) };
const distance = z.number().min(-10_000).max(10_000);

const KEYS = {
  Enter: { windowsVirtualKeyCode: 13, text: '\r' },
  Tab: { windowsVirtualKeyCode: 9 },
  Backspace: { windowsVirtualKeyCode: 8 },
  Delete: { windowsVirtualKeyCode: 46 },
  Escape: { windowsVirtualKeyCode: 27 },
  PageUp: { windowsVirtualKeyCode: 33 },
  PageDown: { windowsVirtualKeyCode: 34 },
  End: { windowsVirtualKeyCode: 35 },
  Home: { windowsVirtualKeyCode: 36 },
  ArrowLeft: { windowsVirtualKeyCode: 37 },
  ArrowUp: { windowsVirtualKeyCode: 38 },
  ArrowRight: { windowsVirtualKeyCode: 39 },
  ArrowDown: { windowsVirtualKeyCode: 40 },
};
export type Key = keyof typeof KEYS;

export const keyEvent = (key: Key) => ({ key, code: key, ...KEYS[key] });

/** Places are in the pixels of the page, as `Frame` counts them. */
export const PersonAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('open'), url: WebAddress }),
  z.strictObject({ kind: z.enum(['back', 'forward', 'reload']) }),
  z.strictObject({ kind: z.literal('click'), ...place, count: z.number().int().min(1).max(3) }),
  z.strictObject({ kind: z.literal('scroll'), ...place, deltaX: distance, deltaY: distance }),
  z.strictObject({ kind: z.literal('text'), text: z.string().min(1).max(10_000) }),
  z.strictObject({ kind: z.literal('key'), key: z.enum(Object.keys(KEYS) as [Key, ...Key[]]) }),
]);
export type PersonAction = z.infer<typeof PersonAction>;

const LOADING = { limitMs: 45_000, isInput: false };
const INPUT = { limitMs: 10_000, isInput: true };
/** Input is only for the document that the person saw. Loading works on any document of the page, so that a person can leave one that never draws. */
export const RULES: Record<PersonAction['kind'], { limitMs: number; isInput: boolean }> = {
  open: LOADING,
  back: LOADING,
  forward: LOADING,
  reload: LOADING,
  click: INPUT,
  scroll: INPUT,
  text: INPUT,
  key: INPUT,
};
