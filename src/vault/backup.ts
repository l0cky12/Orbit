import { randomBytes, scrypt } from 'node:crypto';
import { z } from 'zod';
import { Entry } from './entries.js';
import { VaultProblem } from './problem.js';
import { KEY_BYTES, seal, Sealed, unseal } from './seal.js';

/* OWASP's scrypt settings. Version 1 accepts no others, so a prepared file cannot make agentd use all its memory. */
const COST = { N: 131_072, r: 8, p: 1 } as const;
const MEMORY = 256 * 1_024 * 1_024;
/* The format also names the encryption context, so a backup opens only as the format that it was made in. */
const contextOf = (format: Bundle['format']) => `${format}-backup-v1`;

export const Passphrase = z.string().min(8, 'must have at least 8 characters').max(1_000);
export const Bundle = z.object({
  format: z.enum(['skydocked-vault', 'orbit-vault']),
  version: z.literal(1),
  kdf: z.object({ name: z.literal('scrypt'), N: z.literal(COST.N), r: z.literal(COST.r), p: z.literal(COST.p), salt: z.base64().length(24) }),
  cipher: z.literal('aes-256-gcm'),
  sealed: Sealed,
});
export type Bundle = z.infer<typeof Bundle>;
const TOO_LARGE = 'This Vault backup exceeds the 64 million character restore limit. Reduce the size of large entries before backing up.';
export const BundleText = z.string().max(64_000_000, TOO_LARGE);

const Contents = z.object({ entries: z.array(Entry) });

export const keyFrom = (passphrase: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(passphrase.normalize('NFKC'), salt, KEY_BYTES, { ...COST, maxmem: MEMORY }, (error, key) => (error ? reject(error) : resolve(key)));
  });

export async function sealBackup(entries: Entry[], passphrase: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await keyFrom(passphrase, salt);
  const contents: z.infer<typeof Contents> = {
    entries: entries.map(({ fields, ...entry }) => ({
      ...entry,
      lastUsed: null,
      fields: fields.category === 'form' ? { category: fields.category, name: fields.name, fields: fields.fields, savedBy: fields.savedBy } : fields,
    })),
  };
  const bundle: Bundle = {
    format: 'skydocked-vault',
    version: 1,
    kdf: { name: 'scrypt', ...COST, salt: salt.toString('base64') },
    cipher: 'aes-256-gcm',
    sealed: seal(key, JSON.stringify(contents), contextOf('skydocked-vault')),
  };
  const text = JSON.stringify(bundle);
  if (!BundleText.safeParse(text).success) throw new VaultProblem('invalid', TOO_LARGE);
  return text;
}

function readBundle(text: string): Bundle {
  try {
    return Bundle.parse(JSON.parse(text));
  } catch {
    throw new VaultProblem('invalid', 'This is not a Skydocked Vault backup, or it is from a newer version of Skydocked.');
  }
}

export async function openBackup(text: string, passphrase: string): Promise<Entry[]> {
  const { format, kdf, sealed } = readBundle(text);
  const key = await keyFrom(passphrase, Buffer.from(kdf.salt, 'base64'));
  let plain: string;
  try {
    plain = unseal(key, sealed, contextOf(format));
  } catch {
    throw new VaultProblem('invalid', 'This passphrase does not open the backup. Nothing was changed.');
  }
  const contents = Contents.safeParse(JSON.parse(plain));
  if (!contents.success) throw new VaultProblem('invalid', 'Skydocked could not read the entries in this backup. Nothing was changed.');
  return contents.data.entries;
}
