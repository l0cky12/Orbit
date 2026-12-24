import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';

/** What the relay must answer to `/identity?nonce=…`. Only a program that can read the token can work it out. */
export const proofOf = (token: string, nonce: string, port: string): string => bytesToHex(hmac(sha256, utf8ToBytes(token), utf8ToBytes(`${nonce}:${port}`)));

export const nonceFrom = (random: Uint8Array): string => bytesToHex(random);
