import type { Conversation } from './items';

export const CONVERSATION_FORMAT = 'skydocked-conversation';
export const WORKSPACE_FORMAT = 'skydocked-workspace';
export const EXPORT_VERSION = 1;

export type ExportFile = { name: string; text: string };

const MAX_NAME = 60;
const two = (value: number) => String(value).padStart(2, '0');

/** `YYYY-MM-DD-HHMMSS` in local time. */
export const fileTime = (at: Date): string =>
  `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;

export function safeName(name: string): string {
  const words = name.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu) ?? ['conversation'];
  return [...words.join('-')].slice(0, MAX_NAME).join('').replace(/-$/, '');
}

/** The same file as "Back up all conversations" on the desktop. */
export const backupFile = (conversations: readonly Conversation[], now = new Date()): ExportFile => ({
  name: `skydocked-backup-${fileTime(now)}.json`,
  text: `${JSON.stringify({ format: WORKSPACE_FORMAT, version: EXPORT_VERSION, exportedAt: now.toISOString(), conversations }, null, 2)}\n`,
});
