/**
 * The figwig header: 128 bytes at offset 0, holding every offset the rest of
 * the file is found through.
 *
 * Checks follow the order the format specification gives, because several of
 * them exist to make the later ones safe: the magic before anything, the
 * header's own CRC before any field is trusted, the version and the `required`
 * bits before a layout is assumed, and the offsets before they are used to size
 * a read. A file that fails any of them is refused rather than read as data.
 */
import { crc32 } from "../crc32";

export const FIGWIG_HEADER_SIZE = 128;

/** "FIGW" read as a little-endian u4. */
const FIGWIG_MAGIC = 0x5747_4946;

export type FigWigHeader = {
  version: number;
  /** Bit 0 of `flags`: the file stores each track's entries in blocks. */
  trackOrder: boolean;
  /** Bases per tile: a power of two from 16 to 65,536. */
  tile: number;
  /** 0: chunks are stored bytes. 1: each is a zlib stream unless its kind byte says otherwise. */
  codec: number;
  level: number;
  chromosomeCount: number;
  trackCount: number;
  groupCount: number;
  tablesCrc: number;
  chromosomesOffset: number;
  statisticsOffset: number;
  indexOffset: number;
  dataOffset: number;
  metadataOffset: number;
  metadataLength: number;
  /** The bytes of the file the format uses; anything past it is not part of it. */
  length: number;
  required: number;
  optional: number;
};

export class FigWigFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FigWigFormatError";
  }
}

/**
 * Reads a u8 as a number, refusing anything past 2**53 - 1.
 *
 * Every u8 in the header is a byte offset into a file, so a value JavaScript
 * cannot represent exactly is a file this reader cannot address rather than a
 * value to round.
 */
function readOffset(view: DataView, offset: number, field: string): number {
  const value = view.getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new FigWigFormatError(`figwig ${field} offset ${value} exceeds the addressable range`);
  }
  return Number(value);
}

export function parseFigWigHeader(bytes: Uint8Array): FigWigHeader {
  if (bytes.byteLength < FIGWIG_HEADER_SIZE) {
    throw new FigWigFormatError(
      `figwig header needs ${FIGWIG_HEADER_SIZE} bytes, received ${bytes.byteLength}`,
    );
  }
  const header = bytes.subarray(0, FIGWIG_HEADER_SIZE);
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);

  if (view.getUint32(0, true) !== FIGWIG_MAGIC) {
    throw new FigWigFormatError("Not a figwig file: the magic number is not FIGW");
  }
  const headerCrc = view.getUint32(104, true);
  const computed = crc32(header, { start: 104, end: 108 });
  if (headerCrc !== computed) {
    throw new FigWigFormatError(
      `figwig header CRC-32 is ${headerCrc}, computed ${computed}: the header is damaged`,
    );
  }
  const version = view.getUint16(4, true);
  if (version !== 1) {
    throw new FigWigFormatError(`figwig version ${version} is not supported`);
  }
  const required = view.getUint32(96, true);
  if (required !== 0) {
    throw new FigWigFormatError(
      `figwig file requires features this reader does not know (required bits 0x${required.toString(16)})`,
    );
  }
  const flags = view.getUint16(6, true);
  if ((flags & ~1) !== 0) {
    throw new FigWigFormatError(
      `figwig flags 0x${flags.toString(16)} set bits unknown in version 1`,
    );
  }
  const tile = view.getUint32(8, true);
  if (tile < 16 || tile > 65_536 || (tile & (tile - 1)) !== 0) {
    throw new FigWigFormatError(`figwig tile ${tile} is not a power of two from 16 to 65,536`);
  }
  const codec = view.getUint16(12, true);
  if (codec !== 0 && codec !== 1) {
    throw new FigWigFormatError(`figwig codec ${codec} is not supported`);
  }

  const length = readOffset(view, 88, "length");
  if (length < FIGWIG_HEADER_SIZE) {
    throw new FigWigFormatError(`figwig length ${length} is shorter than its header`);
  }
  const chromosomesOffset = readOffset(view, 32, "chroms");
  const statisticsOffset = readOffset(view, 40, "tracks");
  const metadataOffset = readOffset(view, 64, "metadata");
  const indexOffset = readOffset(view, 48, "index");
  if (
    !(
      FIGWIG_HEADER_SIZE <= chromosomesOffset &&
      chromosomesOffset <= statisticsOffset &&
      statisticsOffset <= metadataOffset &&
      metadataOffset <= indexOffset &&
      indexOffset <= length
    )
  ) {
    throw new FigWigFormatError("figwig tables are not in the order the format requires");
  }
  const chromosomeCount = view.getUint32(16, true);
  const trackCount = view.getUint32(20, true);
  const groupCount = view.getUint32(24, true);
  if (chromosomeCount === 0 || trackCount === 0 || groupCount === 0) {
    throw new FigWigFormatError("figwig header counts a table with no entries");
  }
  if (indexOffset + 8 * groupCount > length) {
    throw new FigWigFormatError("figwig index directory runs past the end of the file");
  }
  const metadataLength = readOffset(view, 72, "metadata_length");
  if (metadataOffset + metadataLength > indexOffset) {
    throw new FigWigFormatError("figwig metadata runs into the index");
  }

  return {
    version,
    trackOrder: (flags & 1) === 1,
    tile,
    codec,
    level: view.getUint16(14, true),
    chromosomeCount,
    trackCount,
    groupCount,
    tablesCrc: view.getUint32(28, true),
    chromosomesOffset,
    statisticsOffset,
    indexOffset,
    dataOffset: readOffset(view, 56, "data"),
    metadataOffset,
    metadataLength,
    length,
    required,
    optional: view.getUint32(100, true),
  };
}
