const BUCKETS = 1024;

/**
 * Many installs share each bucket, and the month in the hash moves an install to an unrelated bucket every month.
 * Only this bucket is stored, never the install id or its full hash.
 */
export async function installBucket(installId: string, salt: string, now: Date): Promise<number> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(salt), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const month = now.toISOString().slice(0, 7);
  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${month}:${installId.toLowerCase()}`));
  return new DataView(digest).getUint32(0) % BUCKETS;
}
