/**
 * CRC-32 as gzip, PNG and `zlib.crc32` compute it: the reflected polynomial
 * 0xEDB88320, initial value 0xFFFFFFFF, final complement.
 *
 * The figwig format checks its header, tables and index records with it, and
 * those checks are the difference between refusing a truncated or rewritten
 * file and reading its offsets as data.
 */

let table: Uint32Array | undefined;

function crcTable(): Uint32Array {
  if (table !== undefined) return table;
  const next = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
    }
    next[index] = value >>> 0;
  }
  table = next;
  return next;
}

/**
 * The CRC-32 of `bytes`, as an unsigned 32-bit number.
 *
 * `skip` names a half-open byte range read as zeros, which is how a structure
 * that stores its own checksum is verified: the field is zero while computing.
 */
export function crc32(bytes: Uint8Array, skip?: { start: number; end: number }): number {
  const lookup = crcTable();
  let crc = 0xffff_ffff;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    const byte =
      skip !== undefined && index >= skip.start && index < skip.end ? 0 : (bytes[index] as number);
    crc = lookup[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}
