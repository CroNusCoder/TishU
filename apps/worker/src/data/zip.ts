/**
 * Step 5.06: the pieces of a zip file, written front to back so an export can be built a few megabytes at a time.
 * Entries are stored, not compressed: compressing costs CPU the Workers free plan doesn't have, and most of a team's
 * bytes are photos and PDFs that don't shrink. Each entry's CRC and size follow its data in a data descriptor, and the
 * central directory at the end lists them all. ZIP64 records are added only when the archive passes 4 GiB or 65,535
 * entries, so ordinary exports open everywhere.
 */

export type ZipEntry = { path: string; offset: number; crc: number; size: number };

/** Bit 3: sizes and CRC come after the data. Bit 11: names are UTF-8. */
const FLAGS = 0x0808;
const STORED = 0;
const VERSION = 20;
const VERSION_ZIP64 = 45;
/** Made by: Unix (3), spec 2.0, so the permissions below are read. */
const MADE_BY = (3 << 8) | VERSION;
const MADE_BY_ZIP64 = (3 << 8) | VERSION_ZIP64;
/** rw-r--r-- regular file. */
const FILE_ATTRIBUTES = (0o100644 << 16) >>> 0;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** The largest single entry this writer allows: a data descriptor holds 32-bit sizes. */
export const MAX_ENTRY_BYTES = MAX32 - 1;

const encoder = new TextEncoder();

export type DosTime = { time: number; date: number };

/** MS-DOS date and time, in UTC, as zip records them. Clamped to 1980, the earliest a zip can say. */
export function dosTime(ms: number): DosTime {
  const d = new Date(Math.max(ms, Date.UTC(1980, 0, 1)));
  return {
    time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | Math.floor(d.getUTCSeconds() / 2),
    date: ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate(),
  };
}

class Writer {
  readonly bytes: Uint8Array;
  private readonly view: DataView;
  private at = 0;
  constructor(length: number) {
    this.bytes = new Uint8Array(length);
    this.view = new DataView(this.bytes.buffer);
  }
  u16(value: number) {
    this.view.setUint16(this.at, value, true);
    this.at += 2;
    return this;
  }
  u32(value: number) {
    this.view.setUint32(this.at, value >>> 0, true);
    this.at += 4;
    return this;
  }
  u64(value: number) {
    this.view.setBigUint64(this.at, BigInt(value), true);
    this.at += 8;
    return this;
  }
  raw(bytes: Uint8Array) {
    this.bytes.set(bytes, this.at);
    this.at += bytes.length;
    return this;
  }
}

/** The header before an entry's data. CRC and sizes are zero here; the data descriptor after the data has them. */
export function localHeader(path: string, when: DosTime): Uint8Array {
  const name = encoder.encode(path);
  return new Writer(30 + name.length)
    .u32(0x04034b50)
    .u16(VERSION)
    .u16(FLAGS)
    .u16(STORED)
    .u16(when.time)
    .u16(when.date)
    .u32(0)
    .u32(0)
    .u32(0)
    .u16(name.length)
    .u16(0)
    .raw(name).bytes;
}

/** After an entry's data: its CRC-32 and size (stored, so compressed and uncompressed are the same). */
export function dataDescriptor(crc: number, size: number): Uint8Array {
  if (size > MAX_ENTRY_BYTES) throw new Error("Zip entry too large");
  return new Writer(16).u32(0x08074b50).u32(crc).u32(size).u32(size).bytes;
}

/** The central directory and the end records, for entries that start at `entries[i].offset`. `start` is where it goes. */
export function centralDirectory(entries: ZipEntry[], start: number, when: DosTime): Uint8Array {
  const records = entries.map((entry) => {
    const name = encoder.encode(entry.path);
    const far = entry.offset >= MAX32;
    const record = new Writer(46 + name.length + (far ? 12 : 0))
      .u32(0x02014b50)
      .u16(far ? MADE_BY_ZIP64 : MADE_BY)
      .u16(far ? VERSION_ZIP64 : VERSION)
      .u16(FLAGS)
      .u16(STORED)
      .u16(when.time)
      .u16(when.date)
      .u32(entry.crc)
      .u32(entry.size)
      .u32(entry.size)
      .u16(name.length)
      .u16(far ? 12 : 0)
      .u16(0)
      .u16(0)
      .u16(0)
      .u32(FILE_ATTRIBUTES)
      .u32(far ? MAX32 : entry.offset)
      .raw(name);
    // ZIP64 extra field: only the local header offset, the one value that didn't fit.
    if (far) record.u16(0x0001).u16(8).u64(entry.offset);
    return record.bytes;
  });
  const size = records.reduce((total, record) => total + record.length, 0);
  const zip64 = entries.length > MAX16 || size >= MAX32 || start >= MAX32;
  const tail = new Writer((zip64 ? 56 + 20 : 0) + 22);
  if (zip64) {
    const zip64EndAt = start + size;
    tail
      .u32(0x06064b50)
      .u64(44)
      .u16(MADE_BY_ZIP64)
      .u16(VERSION_ZIP64)
      .u32(0)
      .u32(0)
      .u64(entries.length)
      .u64(entries.length)
      .u64(size)
      .u64(start)
      .u32(0x07064b50)
      .u32(0)
      .u64(zip64EndAt)
      .u32(1);
  }
  tail
    .u32(0x06054b50)
    .u16(0)
    .u16(0)
    .u16(zip64 ? MAX16 : entries.length)
    .u16(zip64 ? MAX16 : entries.length)
    .u32(zip64 ? MAX32 : size)
    .u32(zip64 ? MAX32 : start)
    .u16(0);
  const out = new Uint8Array(size + tail.bytes.length);
  let at = 0;
  for (const record of records) {
    out.set(record, at);
    at += record.length;
  }
  out.set(tail.bytes, at);
  return out;
}

/**
 * A file name that is safe inside a zip on every system: no folders, no `..`, no characters Windows refuses, not
 * empty, and not too long.
 */
export function safeZipName(name: string): string {
  const cleaned = name
    // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return cleaned || "file";
}
