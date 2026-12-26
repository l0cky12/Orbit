import type { IncomingMessage } from 'node:http';

const CALL_PATH = /^\/v1\/sessions\/([^/?]+)\/call$/;
export const calledSession = ({ url = '' }: Pick<IncomingMessage, 'url'>): string | null => CALL_PATH.exec(url)?.[1] ?? null;
