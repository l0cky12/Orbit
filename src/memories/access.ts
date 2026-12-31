import type { Scope } from '../memory.js';

/** Who asks. `isShared` says that another person can use this Bot too. No Bot can be shared yet, so today it is always false. */
export type Reader = { bot: Scope; isShared: boolean };

/**
 * The only rule for who reads a fact, a replaced fact or a source. Each has a `scope`: the one Bot it belongs to, or null for all Bots of the user.
 * A Bot that another person can use reads only what it saved itself, and `savedByIt` says so.
 */
export const readable = (row: string, savedByIt: string): string =>
  `(CASE WHEN @isShared THEN ${row}.scope IS @bot OR ${savedByIt} ELSE ${row}.scope IS NULL OR ${row}.scope IS @bot END)`;

export const readableFact = (fact: string): string =>
  readable(fact, `EXISTS (SELECT 1 FROM memory_sources AS own WHERE own.memory_id = ${fact}.id AND own.saved_by IS @bot)`);

export const readableSource = (source: string): string => readable(source, `${source}.saved_by IS @bot`);

/** The other half of the rule: what a Bot that another person can use saves always stays with it. */
export const mayShare = ({ bot, isShared }: Reader): boolean => bot !== null && !isShared;
