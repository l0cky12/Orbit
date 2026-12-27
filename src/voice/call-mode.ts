import { z } from 'zod';

export const VoiceCall = z.enum(['offline', 'standard']);
export type VoiceCall = z.infer<typeof VoiceCall>;

export const SPOKEN_REPLY = 'This is a live voice call. Lead with the answer and usually use one or two short sentences. Use plain, conversational language without Markdown, links, or code blocks. Give more detail if the user asks.';
export const OFFLINE_NO_TOOLS = 'Tools are unavailable in offline calls. If you need one, say so briefly.';

export class OfflineRouteRefused extends Error {}
