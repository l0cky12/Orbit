import type { Scope } from '../memory.js';

/** Who asks. `isShared` says that another person can use this Bot too. No Bot can be shared yet, so today it is always false. */
export type Reader = { bot: Scope; isShared: boolean };

type Owned = { scope: Scope; savedBy: Scope };

/**
 * The only rule for who reads a fact or one of its sources. `scope` is the one Bot it belongs to, or null for all Bots of the user.
 * A Bot that another person can use reads only what it saved itself.
 */
export const canRead = ({ bot, isShared }: Reader, { scope, savedBy }: Owned): boolean =>
  isShared ? scope === bot || (bot !== null && savedBy === bot) : scope === null || scope === bot;

/** The other half of the rule: what a Bot that another person can use saves always stays with it. */
export const mayShare = ({ bot, isShared }: Reader): boolean => bot !== null && !isShared;
