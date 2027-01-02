import { waitUntil } from '@vercel/functions';
import { handle, type Settings } from './index';

export default {
  fetch: (request: Request) => handle(request, process.env as Settings, waitUntil),
};
