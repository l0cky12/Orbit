import { z } from 'zod';

export type Logger = {
  info(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
};

export function createLogger(redactDeep: <T>(value: T) => T): Logger {
  const emit = (level: string) => (message: string, fields: Record<string, unknown> = {}) =>
    void process.stderr.write(`${JSON.stringify({ time: new Date().toISOString(), level, ...redactDeep({ message, ...fields }) })}\n`);
  return { info: emit('info'), error: emit('error') };
}

export const errorMessage = (error: unknown) => (error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error));
