/**
 * Reads figwig files over HTTP range requests.
 *
 * A figwig holds any number of per-base signal tracks over one genome, in
 * groups that are stored and decoded together, split into fixed tiles of bases.
 * Reading a region is: the 128-byte header, the four tables in one request, the
 * group's index record, then the chunks of the tiles the region covers - which
 * are contiguous in the file, so a region usually costs one request however
 * many bases it spans.
 *
 * The format specification is at
 * https://figwig.readthedocs.io/en/latest/format.html; this reader implements
 * version 1 in position order. Track-order files, which store each track's
 * entries in blocks rather than tiles, are refused: they are a different layout
 * for whole-chromosome scans, and a region read of one costs a whole block.
 *
 * Values are per base, and a base the file does not mention is 0 - the format
 * does not distinguish "no data" from a written zero. Records are run-length
 * merged across tiles, so adjacent bases of equal value arrive as one record
 * and zero-valued bases are left out entirely.
 */
import { Unzlib, unzlibSync } from "fflate";
import type { GenomicFile, GenomicRecord, GenomicRegion, ReadOptions } from "./genomicFile";
import { throwIfAborted } from "./internal/abort";
import { crc32 } from "./internal/crc32";
import { decodeChunkSlot, maximumChunkBytes, parseKindByte } from "./internal/figwig/chunk";
import {
  FIGWIG_HEADER_SIZE,
  FigWigFormatError,
  parseFigWigHeader,
  type FigWigHeader,
} from "./internal/figwig/header";
import {
  decodeLiveTiles,
  findLiveTile,
  fullLength,
  locateOnlyLength,
  parseRecordHeader,
  type FigWigLiveTiles,
  type FigWigRecordHeader,
} from "./internal/figwig/record";
import {
  parseFigWigTables,
  type FigWigChromosome,
  type FigWigTables,
  type FigWigTrackInfo,
} from "./internal/figwig/tables";
import type { ExactRangeMetadata } from "./internal/httpRange";
import { validateHttpUrl, validateRegion } from "./internal/inputValidation";
import { RequestRangeReader } from "./internal/requestRangeReader";

export { FigWigFormatError } from "./internal/figwig/header";
export type { FigWigChromosome, FigWigDtype, FigWigTrackInfo } from "./internal/figwig/tables";

export type FigWigFileOptions = {
  url: string;
};

export type FigWigValueRecord = GenomicRecord & {
  kind: "value";
  value: number;
};

export type FigWigReadOptions = ReadOptions & {
  /**
   * Which track to read, by name or by index in track order. Required for a
   * file holding more than one track; a single-track file defaults to its only
   * track.
   */
  track?: string | number;
};

export interface FigWigFile extends GenomicFile<FigWigValueRecord> {
  read(region: GenomicRegion, options?: FigWigReadOptions): Promise<FigWigValueRecord[]>;
  /** Every track in the file, in track order, with its metadata attributes. */
  tracks(options?: ReadOptions): Promise<readonly FigWigTrackInfo[]>;
  /** Every chromosome, in the file's own order, which fixes its tile numbering. */
  chromosomes(options?: ReadOptions): Promise<readonly FigWigChromosome[]>;
}

/** How much of a record to read before its runs are known. Covers one run and the stream header. */
const RECORD_PROBE_BYTES = 4096;

/** Contiguous chunk reads are merged up to this, as the bbi reader does. */
const MAX_MERGED_RANGE_SIZE = 256 * 1024;

type GroupIndex = {
  header: FigWigRecordHeader;
  live: FigWigLiveTiles;
};

type FigWigCache = {
  header?: FigWigHeader;
  tables?: FigWigTables;
  /**
   * The tables read, which overshoots into the index records that follow them.
   *
   * The first group's record begins immediately after the group directory, so
   * reading a little past the tables usually carries the record header too and
   * saves a round trip on every cold open.
   */
  tail?: { offset: number; bytes: Uint8Array };
  groups: Map<number, GroupIndex>;
  rangeMetadata: ExactRangeMetadata;
};

/**
 * Inflates the first `needed` bytes of a zlib stream, fetching it in pieces and
 * stopping as soon as that much output exists.
 *
 * The live-tile stream's useful prefix is a little over half its output, and
 * compression is even enough across it that this fetches roughly 40% of the
 * compressed bytes. Pieces are requested in sequence rather than at once
 * because the point is not to fetch the rest.
 */
async function inflatePrefix(
  reader: RequestRangeReader,
  offset: number,
  compressedLength: number,
  needed: number,
  totalOutput: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let produced = 0;
  let failure: Error | undefined;
  const inflater = new Unzlib((chunk) => {
    pieces.push(chunk);
    produced += chunk.byteLength;
  });
  // Ask for the whole prefix at once rather than discovering its length a page
  // at a time. The output length is known before anything is read, and the
  // stream's compression is even enough that scaling the compressed length by
  // the same fraction lands close: on a 176,442-tile index it predicted 873 KB
  // where 786 KB was needed. Three serialised reads became one, which matters
  // because this runs once per track and a view may open forty of them. A short
  // guess is not an error - the loop reads on in pages as it always did.
  const predicted =
    totalOutput > 0 ? Math.ceil((compressedLength * needed * 21) / (totalOutput * 20)) : Infinity;
  let step = Math.min(compressedLength, Math.max(predicted, 64 * 1024));
  let fetched = 0;
  while (fetched < compressedLength && produced < needed) {
    throwIfAborted(signal);
    const size = Math.min(step, compressedLength - fetched);
    step = 256 * 1024;
    const bytes = await reader.readExact(BigInt(offset + fetched), BigInt(size));
    fetched += size;
    try {
      inflater.push(bytes, fetched === compressedLength);
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
      break;
    }
  }
  if (failure !== undefined) {
    throw new FigWigFormatError(`figwig live-tile stream did not inflate: ${failure.message}`);
  }
  if (produced < needed) {
    throw new FigWigFormatError(
      `figwig live-tile stream inflated to ${produced} bytes, needs ${needed}`,
    );
  }
  const joined = new Uint8Array(produced);
  let cursor = 0;
  for (const piece of pieces) {
    joined.set(piece, cursor);
    cursor += piece.byteLength;
  }
  return joined;
}

async function loadHeader(
  reader: RequestRangeReader,
  cache: FigWigCache,
  signal: AbortSignal | undefined,
): Promise<FigWigHeader> {
  if (cache.header !== undefined) return cache.header;
  const bytes = await reader.readExact(0n, BigInt(FIGWIG_HEADER_SIZE));
  throwIfAborted(signal);
  const header = parseFigWigHeader(bytes);
  if (header.trackOrder) {
    throw new FigWigFormatError(
      "This figwig file is in track order, which this reader does not support. " +
        "Rewrite it with `figwig reorder <in> <out> --order positions`.",
    );
  }
  cache.header = header;
  return header;
}

async function loadTables(
  reader: RequestRangeReader,
  cache: FigWigCache,
  header: FigWigHeader,
  signal: AbortSignal | undefined,
): Promise<FigWigTables> {
  if (cache.tables !== undefined) return cache.tables;
  const end = header.indexOffset + 8 * header.groupCount;
  const length = end - header.chromosomesOffset;
  const bytes = await reader.readBounded(
    BigInt(header.chromosomesOffset),
    BigInt(length),
    BigInt(Math.min(length + RECORD_PROBE_BYTES, header.length - header.chromosomesOffset)),
  );
  throwIfAborted(signal);
  cache.tail = { offset: header.chromosomesOffset, bytes };
  const tables = parseFigWigTables(header, bytes.subarray(0, length));
  cache.tables = tables;
  return tables;
}

/** The part of a cached read covering a span, when it reaches that far. */
function sliceTail(
  tail: { offset: number; bytes: Uint8Array } | undefined,
  offset: number,
  length: number,
): Uint8Array | undefined {
  if (tail === undefined || offset < tail.offset) return undefined;
  const start = offset - tail.offset;
  if (start + length > tail.bytes.byteLength) return undefined;
  return tail.bytes.subarray(start, start + length);
}

async function loadGroupIndex(
  reader: RequestRangeReader,
  cache: FigWigCache,
  header: FigWigHeader,
  tables: FigWigTables,
  group: number,
  signal: AbortSignal | undefined,
): Promise<GroupIndex> {
  const cached = cache.groups.get(group);
  if (cached !== undefined) return cached;

  const recordOffset = tables.directory[group]!;
  const recordEnd =
    group + 1 < tables.directory.length ? tables.directory[group + 1]! : header.length;
  const recordLength = recordEnd - recordOffset;
  if (recordLength <= 8) {
    throw new FigWigFormatError(`figwig group ${group} has an empty index record`);
  }

  const probeLength = Math.min(RECORD_PROBE_BYTES, recordLength);
  let probe =
    sliceTail(cache.tail, recordOffset, probeLength) ??
    (await reader.readExact(BigInt(recordOffset), BigInt(probeLength)));
  throwIfAborted(signal);
  let parsed = parseRecordHeader(probe, recordOffset, recordLength);
  if ("needs" in parsed) {
    probe = await reader.readExact(
      BigInt(recordOffset),
      BigInt(Math.min(parsed.needs, recordLength)),
    );
    throwIfAborted(signal);
    parsed = parseRecordHeader(probe, recordOffset, recordLength);
    if ("needs" in parsed) {
      throw new FigWigFormatError("figwig record header is larger than the record");
    }
  }
  const recordHeader = parsed;

  // A codec 0 file stores every chunk as plain bytes, so nothing but the
  // index's own CRC-32 values can tell a damaged chunk from data. There the
  // whole live-tile stream is read; otherwise only the part that locates
  // chunks, and a chunk that turns out to be stored anyway is checked against
  // the file's length rather than a checksum.
  const groupTracks = tables.groups[group]!.length;
  const needed =
    header.codec === 0
      ? fullLength(recordHeader.liveCount)
      : locateOnlyLength(recordHeader.liveCount);
  const inflated =
    recordHeader.liveCount === 0
      ? new Uint8Array(0)
      : await inflatePrefix(
          reader,
          recordHeader.streamOffset,
          recordHeader.streamBytes,
          needed,
          fullLength(recordHeader.liveCount),
          signal,
        );
  throwIfAborted(signal);
  const live = decodeLiveTiles(
    inflated,
    recordHeader,
    tables.tileCount,
    maximumChunkBytes(groupTracks, header.tile),
  );
  for (let index = 0; index < live.tiles.length; index += 1) {
    if (live.offsets[index]! + live.sizes[index]! > header.length) {
      throw new FigWigFormatError(
        `figwig chunk for tile ${live.tiles[index]} runs past the end of the file`,
      );
    }
  }
  const index: GroupIndex = { header: recordHeader, live };
  cache.groups.set(group, index);
  return index;
}

/** The chunk bytes for a set of live-tile indices, fetched in merged ranges. */
async function readChunks(
  reader: RequestRangeReader,
  live: FigWigLiveTiles,
  indices: number[],
  signal: AbortSignal | undefined,
): Promise<Map<number, Uint8Array>> {
  const bytesByIndex = new Map<number, Uint8Array>();
  let batch: number[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const first = batch[0]!;
    const last = batch[batch.length - 1]!;
    const start = live.offsets[first]!;
    const end = live.offsets[last]! + live.sizes[last]!;
    const bytes = await reader.readExact(BigInt(start), BigInt(end - start));
    throwIfAborted(signal);
    for (const entry of batch) {
      const offset = live.offsets[entry]! - start;
      bytesByIndex.set(entry, bytes.subarray(offset, offset + live.sizes[entry]!));
    }
    batch = [];
  };
  for (const entry of indices) {
    if (batch.length > 0) {
      const previous = batch[batch.length - 1]!;
      const contiguous = live.offsets[previous]! + live.sizes[previous]! === live.offsets[entry];
      const span = live.offsets[entry]! + live.sizes[entry]! - live.offsets[batch[0]!]!;
      if (!contiguous || span > MAX_MERGED_RANGE_SIZE) await flush();
    }
    batch.push(entry);
  }
  await flush();
  return bytesByIndex;
}

function resolveTrack(tables: FigWigTables, track: string | number | undefined): number {
  if (track === undefined) {
    if (tables.tracks.length !== 1) {
      throw new RangeError(
        `This figwig file holds ${tables.tracks.length} tracks, so a read must name one: ` +
          tables.tracks
            .slice(0, 5)
            .map((entry) => JSON.stringify(entry.name))
            .join(", ") +
          (tables.tracks.length > 5 ? ", ..." : ""),
      );
    }
    return 0;
  }
  if (typeof track === "number") {
    if (!Number.isInteger(track) || track < 0 || track >= tables.tracks.length) {
      throw new RangeError(`figwig track index ${track} is out of range`);
    }
    return track;
  }
  const index = tables.tracks.findIndex((entry) => entry.name === track);
  if (index === -1)
    throw new RangeError(`This figwig file holds no track named ${JSON.stringify(track)}`);
  return index;
}

/**
 * Turns per-base values into records, merging equal adjacent bases.
 *
 * Zeros are dropped: the format stores no value for them, so a zero is the
 * absence of data rather than a measurement of none.
 */
function appendRuns(
  records: FigWigValueRecord[],
  chromosome: string,
  start: number,
  values: Float64Array,
  from: number,
  to: number,
): void {
  let index = from;
  while (index < to) {
    const value = values[index]!;
    let end = index + 1;
    while (end < to && values[end] === value) end += 1;
    if (value !== 0) {
      const previous = records[records.length - 1];
      if (
        previous !== undefined &&
        previous.chromosome === chromosome &&
        previous.end === start + index &&
        previous.value === value
      ) {
        previous.end = start + end;
      } else {
        records.push({
          kind: "value",
          chromosome,
          start: start + index,
          end: start + end,
          value,
        });
      }
    }
    index = end;
  }
}

/**
 * Opens a figwig file. Creating it makes no request; the first read fetches the
 * header, tables and the index of whichever group the track belongs to, and
 * every later read of that track costs only its chunks.
 */
export function createFigWigFile(options: FigWigFileOptions): FigWigFile {
  if (typeof options !== "object" || options === null) {
    throw new TypeError("createFigWigFile requires an options object");
  }
  const url = validateHttpUrl(options.url);
  const cache: FigWigCache = { groups: new Map(), rangeMetadata: {} };

  const open = async (signal: AbortSignal | undefined) => {
    const rangeOptions = { signal, metadata: cache.rangeMetadata };
    const reader =
      cache.header === undefined
        ? await RequestRangeReader.withPrefix(
            url,
            BigInt(FIGWIG_HEADER_SIZE),
            2n * 1024n,
            rangeOptions,
          )
        : new RequestRangeReader(url, rangeOptions);
    throwIfAborted(signal);
    const header = await loadHeader(reader, cache, signal);
    const tables = await loadTables(reader, cache, header, signal);
    return { reader, header, tables };
  };

  return {
    async tracks(readOptions?: ReadOptions) {
      const { tables } = await open(readOptions?.signal);
      return tables.tracks;
    },

    async chromosomes(readOptions?: ReadOptions) {
      const { tables } = await open(readOptions?.signal);
      return tables.chromosomes;
    },

    async read(region: GenomicRegion, readOptions?: FigWigReadOptions) {
      validateRegion(region);
      const signal = readOptions?.signal;
      throwIfAborted(signal);
      const { reader, header, tables } = await open(signal);

      const trackIndex = resolveTrack(tables, readOptions?.track);
      const track = tables.tracks[trackIndex]!;
      const slot = tables.groups[track.group]!.indexOf(trackIndex);
      const chromosome = tables.chromosomesByName.get(region.chromosome);
      if (chromosome === undefined) return [];

      const start = Math.max(0, Math.trunc(region.start));
      const end = Math.min(chromosome.size, Math.trunc(region.end));
      if (end <= start) return [];

      const index = await loadGroupIndex(reader, cache, header, tables, track.group, signal);
      const firstTile = chromosome.firstTile + Math.floor(start / header.tile);
      const lastTile = chromosome.firstTile + Math.floor((end - 1) / header.tile);
      const wanted: number[] = [];
      for (let tile = firstTile; tile <= lastTile; tile += 1) {
        const liveIndex = findLiveTile(index.live.tiles, tile);
        if (liveIndex !== -1) wanted.push(liveIndex);
      }
      if (wanted.length === 0) return [];

      const chunkBytes = await readChunks(reader, index.live, wanted, signal);
      const groupTracks = tables.groups[track.group]!.length;
      const records: FigWigValueRecord[] = [];
      for (const liveIndex of wanted) {
        throwIfAborted(signal);
        const raw = chunkBytes.get(liveIndex);
        if (raw === undefined) continue;
        const kindByte = index.live.kinds[liveIndex]!;
        const { stored } = parseKindByte(kindByte);
        let payload: Uint8Array;
        if (header.codec === 0 || stored) {
          const expected = index.live.crcs?.[liveIndex];
          if (expected !== undefined) {
            const actual = crc32(raw);
            if (actual !== expected) {
              throw new FigWigFormatError(
                `figwig chunk for tile ${index.live.tiles[liveIndex]} fails its CRC-32`,
              );
            }
          }
          payload = raw;
        } else {
          payload = unzlibSync(raw);
        }
        const values = decodeChunkSlot(payload, kindByte, groupTracks, slot, header.tile);
        const tileStart = (index.live.tiles[liveIndex]! - chromosome.firstTile) * header.tile;
        const from = Math.max(start, tileStart) - tileStart;
        const to = Math.min(end, tileStart + header.tile) - tileStart;
        appendRuns(records, chromosome.name, tileStart, values, from, to);
      }
      return records;
    },
  };
}
