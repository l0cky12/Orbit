import { z } from 'zod';

export const VoiceCall = z.enum(['offline', 'standard']);
export type VoiceCall = z.infer<typeof VoiceCall>;

export const SPOKEN_REPLY = 'This is a live voice call. Answer directly in one or two short sentences, under 25 words total unless asked for detail. Speak naturally. Skip lists, Markdown, links, code blocks and emoji.';
export const OFFLINE_NO_TOOLS = 'Tools are unavailable in offline calls. If you need one, say so briefly.';

export class OfflineRouteRefused extends Error {}
