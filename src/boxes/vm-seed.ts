const BLOCK = 2048;

// ISO 9660 stores each directory extent and length in both byte orders.
function both32(bytes: Buffer, offset: number, value: number) {
  bytes.writeUInt32LE(value, offset);
  bytes.writeUInt32BE(value, offset + 4);
}

function both16(bytes: Buffer, offset: number, value: number) {
  bytes.writeUInt16LE(value, offset);
  bytes.writeUInt16BE(value, offset + 2);
}

function entry(name: string, block: number, size: number, directory = false) {
  const record = Buffer.alloc(33 + name.length + (name.length % 2 === 0 ? 1 : 0));
  record[0] = record.length;
  both32(record, 2, block);
  both32(record, 10, size);
  record.set([126, 1, 1, 0, 0, 0, 0], 18);
  record[25] = directory ? 2 : 0;
  both16(record, 28, 1);
  record[32] = name.length;
  record.write(name, 33, 'ascii');
  return record;
}

/** A NoCloud CD with one directory, two files and no host-side ISO tool. */
export function seedIso(id: string, userData: string): Buffer {
  const metadata = Buffer.from(`instance-id: ${id}\nlocal-hostname: ${id}\n`);
  const data = Buffer.from(userData);
  const blocks = 22 + Math.ceil(data.length / BLOCK);
  const iso = Buffer.alloc(blocks * BLOCK);
  const primary = iso.subarray(16 * BLOCK, 17 * BLOCK);
  primary.write('\x01CD001\x01');
  primary.fill(' ', 8, 72);
  primary.write('CIDATA', 40);
  both32(primary, 80, blocks);
  both16(primary, 120, 1);
  both16(primary, 124, 1);
  both16(primary, 128, BLOCK);
  both32(primary, 132, 10);
  primary.writeUInt32LE(18, 140);
  primary.writeUInt32BE(19, 148);
  const root = entry('\x00', 20, BLOCK, true);
  root.copy(primary, 156);
  primary.fill(' ', 190, 813);
  for (const offset of [813, 830, 847, 864]) primary.write('0000000000000000', offset);
  primary[881] = 1;
  iso.write('\xffCD001\x01', 17 * BLOCK, 'latin1');
  iso.set([1, 0, 20, 0, 0, 0, 1, 0, 0, 0], 18 * BLOCK);
  iso.set([1, 0, 0, 0, 0, 20, 0, 1, 0, 0], 19 * BLOCK);
  Buffer.concat([
    root, entry('\x01', 20, BLOCK, true),
    entry('meta-data;1', 21, metadata.length), entry('user-data;1', 22, data.length),
  ]).copy(iso, 20 * BLOCK);
  metadata.copy(iso, 21 * BLOCK);
  data.copy(iso, 22 * BLOCK);
  return iso;
}
