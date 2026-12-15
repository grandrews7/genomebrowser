/**
 * A group's index record: where the group's chunks are.
 *
 * The record begins with the runs - contiguous stretches of the file holding a
 * tile range's chunks - and then a zlib stream listing every live tile: its
 * number, its chunk's kind byte, the chunk's size in the file, its decoded
 * size, and its CRC-32, as five arrays one after another.
 *
 * Locating a chunk needs only the first three of those arrays, which is the
 * first 9/17 of the stream's output, so a reader that stops inflating there
 * fetches well under half the compressed bytes. On a whole-genome human track
 * that is the difference between about 570 KB and 1.5 MB before the first
 * chunk can be read, which matters because the figure is per group and
 * independent of how much of the genome is being looked at.
 *
 * The cost of stopping early is that the record's CRC-32, which covers the
 * whole stream, cannot be checked, and neither can a chunk's own CRC-32, which
 * lives in the fifth array. That only matters for chunks stored uncompressed -
 * every other chunk is a zlib stream whose Adler-32 is checked when it
 * inflates - so the full stream is read exactly when uncompressed chunks are
 * possible, and the decision is recorded on the result.
 */
import { FigWigFormatError } from "./header";

export type FigWigRun = {
  first: number;
  last: number;
  offset: number;
  bytes: number;
};

/** The fixed part of the record, read before the live-tile stream. */
export type FigWigRecordHeader = {
  runs: FigWigRun[];
  /** Live tiles: the tiles of this group that hold a chunk. */
  liveCount: number;
  /** Byte offset of the live-tile stream within the file. */
  streamOffset: number;
  /** Compressed bytes of the live-tile stream. */
  streamBytes: number;
};

export type FigWigLiveTiles = {
  /** Tile numbers, ascending. */
  tiles: Uint32Array;
  /** Kind byte per live tile. */
  kinds: Uint8Array;
  /** Bytes each chunk occupies in the file. */
  sizes: Uint32Array;
  /** Byte offset of each chunk, derived from the runs. */
  offsets: Float64Array;
  /** CRC-32 per chunk, present only when the whole stream was inflated. */
  crcs: Uint32Array | undefined;
};

/** Bytes of the stream's output needed to locate chunks: tile, kind and size. */
export function locateOnlyLength(liveCount: number): number {
  return 9 * liveCount;
}

/** Bytes of the stream's output in full: the five arrays. */
export function fullLength(liveCount: number): number {
  return 17 * liveCount;
}

/**
 * Parses the runs and the stream's extent from the start of a record.
 *
 * `bytes` may be a prefix of the record; the function reports how much it
 * needed so a caller that guessed short can read again rather than fetch the
 * whole record, which also holds the summary and zoom levels this reader does
 * not use.
 */
export function parseRecordHeader(
  bytes: Uint8Array,
  recordOffset: number,
  recordLength: number,
): FigWigRecordHeader | { needs: number } {
  if (bytes.byteLength < 8) return { needs: 8 };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const runCount = view.getUint32(0, true);
  const runsEnd = 8 + 32 * runCount;
  if (runsEnd + 8 > recordLength) {
    throw new FigWigFormatError("figwig record runs do not fit the record");
  }
  if (bytes.byteLength < runsEnd + 8) return { needs: runsEnd + 8 };

  const runs: FigWigRun[] = [];
  for (let index = 0; index < runCount; index += 1) {
    const offset = 8 + 32 * index;
    const first = Number(view.getBigUint64(offset, true));
    const last = Number(view.getBigUint64(offset + 8, true));
    const fileOffset = Number(view.getBigUint64(offset + 16, true));
    const runBytes = Number(view.getBigUint64(offset + 24, true));
    if (last < first) {
      throw new FigWigFormatError(`figwig run ${index} ends before it starts`);
    }
    runs.push({ first, last, offset: fileOffset, bytes: runBytes });
  }
  // Runs may not overlap, in tile range or in the file.
  const ordered = [...runs].sort((left, right) => left.first - right.first);
  for (let index = 1; index < ordered.length; index += 1) {
    if (ordered[index]!.first <= ordered[index - 1]!.last) {
      throw new FigWigFormatError("figwig runs overlap in tile range");
    }
  }
  const byOffset = [...runs].sort((left, right) => left.offset - right.offset);
  for (let index = 1; index < byOffset.length; index += 1) {
    const previous = byOffset[index - 1]!;
    if (previous.offset + previous.bytes > byOffset[index]!.offset) {
      throw new FigWigFormatError("figwig runs overlap in the file");
    }
  }

  const liveCount = view.getUint32(runsEnd, true);
  const streamBytes = view.getUint32(runsEnd + 4, true);
  if (runsEnd + 8 + streamBytes > recordLength) {
    throw new FigWigFormatError("figwig live-tile stream runs past the record");
  }
  return {
    runs,
    liveCount,
    streamOffset: recordOffset + runsEnd + 8,
    streamBytes,
  };
}

/**
 * Turns the inflated live-tile arrays into chunk locations.
 *
 * `inflated` holds at least the tile, kind and size arrays; when it holds all
 * five, the CRC-32 array is carried through so stored chunks can be checked.
 */
export function decodeLiveTiles(
  inflated: Uint8Array,
  header: FigWigRecordHeader,
  tileCount: number,
  maximumChunkSize: number,
): FigWigLiveTiles {
  const { liveCount, runs } = header;
  if (inflated.byteLength < locateOnlyLength(liveCount)) {
    throw new FigWigFormatError(
      `figwig live-tile stream inflated to ${inflated.byteLength} bytes, needs at least ${locateOnlyLength(liveCount)}`,
    );
  }
  const complete = inflated.byteLength >= fullLength(liveCount);
  const view = new DataView(inflated.buffer, inflated.byteOffset, inflated.byteLength);

  const tiles = new Uint32Array(liveCount);
  const kinds = new Uint8Array(liveCount);
  const sizes = new Uint32Array(liveCount);
  for (let index = 0; index < liveCount; index += 1) {
    tiles[index] = view.getUint32(4 * index, true);
  }
  for (let index = 0; index < liveCount; index += 1) {
    kinds[index] = inflated[4 * liveCount + index] as number;
  }
  for (let index = 0; index < liveCount; index += 1) {
    sizes[index] = view.getUint32(5 * liveCount + 4 * index, true);
  }
  let crcs: Uint32Array | undefined;
  if (complete) {
    crcs = new Uint32Array(liveCount);
    for (let index = 0; index < liveCount; index += 1) {
      crcs[index] = view.getUint32(13 * liveCount + 4 * index, true);
    }
  }

  for (let index = 0; index < liveCount; index += 1) {
    if (index > 0 && tiles[index]! <= tiles[index - 1]!) {
      throw new FigWigFormatError("figwig live tiles are not in ascending order");
    }
    if (tiles[index]! >= tileCount) {
      throw new FigWigFormatError(`figwig live tile ${tiles[index]} is past the genome's tiles`);
    }
    if ((kinds[index]! & 0b111) === 0) {
      throw new FigWigFormatError(`figwig live tile ${tiles[index]} has kind 0`);
    }
    if (sizes[index] === 0 || sizes[index]! > maximumChunkSize) {
      throw new FigWigFormatError(
        `figwig chunk for tile ${tiles[index]} is ${sizes[index]} bytes, outside the format's bounds`,
      );
    }
  }

  // A chunk's offset is its run's offset plus the sizes of the run's earlier
  // live tiles. Walking the runs once gives every offset, and checking each
  // run's total against its `bytes` catches a record whose runs do not add up.
  const offsets = new Float64Array(liveCount);
  const covered = new Uint8Array(liveCount);
  for (const run of runs) {
    let cursor = run.offset;
    let total = 0;
    for (let index = 0; index < liveCount; index += 1) {
      const tile = tiles[index]!;
      if (tile < run.first || tile > run.last) continue;
      if (covered[index] === 1) {
        throw new FigWigFormatError(`figwig tile ${tile} lies in more than one run`);
      }
      covered[index] = 1;
      offsets[index] = cursor;
      cursor += sizes[index]!;
      total += sizes[index]!;
    }
    if (total !== run.bytes) {
      throw new FigWigFormatError(
        `figwig run ${run.first}-${run.last} covers ${total} bytes of chunks but claims ${run.bytes}`,
      );
    }
  }
  for (let index = 0; index < liveCount; index += 1) {
    if (covered[index] === 0) {
      throw new FigWigFormatError(`figwig live tile ${tiles[index]} lies in no run`);
    }
  }

  return { tiles, kinds, sizes, offsets, crcs };
}

/** The index of `tile` among the live tiles, or -1. Binary search; they ascend. */
export function findLiveTile(tiles: Uint32Array, tile: number): number {
  let low = 0;
  let high = tiles.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const value = tiles[middle]!;
    if (value === tile) return middle;
    if (value < tile) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}
