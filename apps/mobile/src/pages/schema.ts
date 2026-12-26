import { z } from 'zod';

const Revision = z.object({ id: z.string(), version: z.number().int(), title: z.string(), updatedAt: z.string() });

export const PageShare = z.object({ share: z.object({ path: z.string() }).nullable() });
export const PageView = Revision.extend({ latest: z.number().int(), html: z.string(), revisions: z.array(Revision), share: PageShare.shape.share });
export type PageView = z.infer<typeof PageView>;
export const PageFile = z.object({ name: z.string(), text: z.string() });

export type PageFormat = 'markdown' | 'html';

/** The phone reaches the computer through the relay, so the address of the relay is the one that works on other devices too. */
export const shareLink = (relayUrl: string, share: PageView['share']): string | null => share && `${relayUrl}${share.path}`;

const LINK = /^(?:https?:\/\/|mailto:)/i;

/** A Page has no scripts, so everything it asks for after it is shown is a link that was tapped. */
export const routeOf = (url: string): 'show' | 'browser' | 'nowhere' => (/^about:(?:blank|srcdoc)$/.test(url) ? 'show' : LINK.test(url) ? 'browser' : 'nowhere');
