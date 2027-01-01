import { z } from 'zod';

export const CONNECTOR_CALLBACK_PATH = '/oauth/callback';

/** An interface on another computer listens on this loopback port itself. It sends only the port, so no request can name another address. */
export const CallbackPort = z.int().min(1024).max(65_535);

export const callbackAddress = (origin: string, path: string, port?: number) => `${port === undefined ? origin : `http://127.0.0.1:${port}`}${path}`;
