import { crc32 } from "../src/data/crc32";

/**
 * Step 5.06: reads a zip the way an unzip tool would, from its central directory, and checks every entry's CRC and
 * size against its bytes. Only what our zips use: stored entries, data descriptors and ZIP64 records.
 */
export type ReadEntry = { path: string; bytes: Uint8Array };

const decoder = new TextDecoder();

export function readZip(zip: Uint8Array): ReadEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 65535); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("No end of central directory");
  let count = view.getUint16(end + 10, true);
  let start = view.getUint32(end + 16, true);
  if (count === 0xffff || start === 0xffffffff) {
    const locator = end - 20;
    if (view.getUint32(locator, true) !== 0x07064b50) throw new Error("No ZIP64 locator");
    const record = Number(view.getBigUint64(locator + 8, true));
    if (view.getUint32(record, true) !== 0x06064b50) throw new Error("No ZIP64 end record");
    count = Number(view.getBigUint64(record + 32, true));
    start = Number(view.getBigUint64(record + 48, true));
  }
  const entries: ReadEntry[] = [];
  let at = start;
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error(`Bad central header ${i}`);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    let size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    let offset = view.getUint32(at + 42, true);
    const path = decoder.decode(zip.subarray(at + 46, at + 46 + nameLength));
    // ZIP64 extra: the fields that were 0xffffffff, in order.
    let extra = at + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra < extraEnd) {
      const id = view.getUint16(extra, true);
      const length = view.getUint16(extra + 2, true);
      if (id === 0x0001) {
        let field = extra + 4;
        if (size === 0xffffffff) {
          size = Number(view.getBigUint64(field, true));
          field += 8;
          field += 8; // compressed size
        }
        if (offset === 0xffffffff) offset = Number(view.getBigUint64(field, true));
      }
      extra += 4 + length;
    }
    if (method !== 0) throw new Error("Not stored");
    if (view.getUint32(offset, true) !== 0x04034b50) throw new Error(`Bad local header ${path}`);
    const localName = view.getUint16(offset + 26, true);
    const localExtra = view.getUint16(offset + 28, true);
    const data = offset + 30 + localName + localExtra;
    const bytes = zip.subarray(data, data + size);
    if (crc32(bytes) !== crc) throw new Error(`CRC mismatch in ${path}`);
    // The data descriptor after the bytes says the same.
    if (view.getUint32(data + size, true) !== 0x08074b50) throw new Error(`No descriptor ${path}`);
    if (view.getUint32(data + size + 4, true) !== crc) throw new Error(`Descriptor CRC ${path}`);
    entries.push({ path, bytes });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export const entryJson = (entries: ReadEntry[], path: string) => {
  const entry = entries.find((e) => e.path === path);
  if (!entry) throw new Error(`No ${path}`);
  return JSON.parse(decoder.decode(entry.bytes)) as Record<string, unknown>[];
};
