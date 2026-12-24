import valid from 'semver/functions/valid.js';
import * as z from 'zod';

export const CHANNELS = ['stable', 'beta'] as const;
export type Channel = (typeof CHANNELS)[number];

export const manifestKey = (channel: Channel) => `channels/${channel}.json`;

// semver trims its input, but the updater in the app does not, so whitespace must fail here.
export const Version = z.string().regex(/^\S+$/).refine((version) => valid(version) !== null, 'must be a semantic version');

// An unsigned build has an empty signature. The app would download that package and then reject it.
const Signature = z
  .base64({ abort: true })
  .refine((signature) => atob(signature).startsWith('untrusted comment:'), 'must be the content of a .sig file');

const Release = z.object({
  killed: z.literal(false),
  rollout: z.int().min(0).max(100),
  version: Version,
  notes: z.string().default(''),
  pub_date: z.iso.datetime({ offset: true }),
  platforms: z.record(z.string(), z.object({ url: z.url({ protocol: /^https$/ }), signature: Signature })),
});

// A killed manifest needs no other field, so that `{"killed": true}` always works in an emergency.
const Manifest = z.discriminatedUnion('killed', [z.object({ killed: z.literal(true) }), Release]);
export type Manifest = z.infer<typeof Manifest>;

export async function readManifest(bucket: R2Bucket, channel: Channel): Promise<Manifest | null> {
  const object = await bucket.get(manifestKey(channel));
  return object && Manifest.parse(await object.json());
}
