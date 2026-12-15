/**
 * The four tables, which lie back to back from `chroms` to the end of the index
 * directory and are covered by one CRC-32 in the header.
 *
 * They are read in a single range request: together they are a few kilobytes
 * even for a genome of hundreds of chromosomes, and `tables_crc` spans all of
 * them, so splitting the read would mean either checking nothing or fetching
 * the same bytes twice.
 */
import { crc32 } from "../crc32";
import { FigWigFormatError, type FigWigHeader } from "./header";

export type FigWigChromosome = {
  /** Position in the table, which is the id the index's tile numbering uses. */
  id: number;
  name: string;
  size: number;
  /** Tile number of this chromosome's first tile, counted over the genome. */
  firstTile: number;
  tileCount: number;
};

export type FigWigTrackInfo = {
  /** Position in track order, which is the slot order within a group's chunks. */
  index: number;
  name: string;
  dtype: FigWigDtype;
  group: number;
  /** Every other key of the track's metadata record, as the file carries them. */
  attributes: Record<string, unknown>;
};

export type FigWigStatistics = {
  sum: number;
  nonzero: number;
  min: number;
  max: number;
};

export const FIGWIG_DTYPES = [
  "uint8",
  "uint16",
  "uint32",
  "int8",
  "int16",
  "int32",
  "float32",
  "float64",
] as const;

export type FigWigDtype = (typeof FIGWIG_DTYPES)[number];

export type FigWigTables = {
  chromosomes: FigWigChromosome[];
  chromosomesByName: Map<string, FigWigChromosome>;
  tracks: FigWigTrackInfo[];
  statistics: FigWigStatistics[];
  /** Track slots of each group, in track order. */
  groups: number[][];
  genome: string | undefined;
  attributes: Record<string, unknown>;
  /** Offset of each group's index record, from the directory. */
  directory: number[];
  /** Tiles over the genome, which every tile number must be below. */
  tileCount: number;
};

const textDecoder = new TextDecoder("utf-8", { fatal: true });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parses the tables from the bytes spanning `chroms` to the directory's end.
 *
 * `tables_crc` is checked first, so a stale or truncated table is a refusal
 * rather than a chromosome with a nonsense length.
 */
export function parseFigWigTables(header: FigWigHeader, bytes: Uint8Array): FigWigTables {
  const directoryEnd = header.indexOffset + 8 * header.groupCount;
  const expectedLength = directoryEnd - header.chromosomesOffset;
  if (bytes.byteLength !== expectedLength) {
    throw new FigWigFormatError(
      `figwig tables need ${expectedLength} bytes, received ${bytes.byteLength}`,
    );
  }
  const computed = crc32(bytes);
  if (computed !== header.tablesCrc) {
    throw new FigWigFormatError(
      `figwig tables CRC-32 is ${header.tablesCrc}, computed ${computed}: the tables are damaged`,
    );
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = (offset: number) => offset - header.chromosomesOffset;

  // Chromosome table: u2 name length, the UTF-8 name, u8 size. Its order fixes
  // the tile numbering, so it is read in order and never sorted.
  const chromosomes: FigWigChromosome[] = [];
  const chromosomesByName = new Map<string, FigWigChromosome>();
  let cursor = at(header.chromosomesOffset);
  let tile = 0;
  for (let id = 0; id < header.chromosomeCount; id += 1) {
    if (cursor + 2 > at(header.statisticsOffset)) {
      throw new FigWigFormatError("figwig chromosome table ends mid-entry");
    }
    const nameLength = view.getUint16(cursor, true);
    const nameEnd = cursor + 2 + nameLength;
    if (nameLength === 0 || nameEnd + 8 > at(header.statisticsOffset)) {
      throw new FigWigFormatError(`figwig chromosome ${id} has an invalid name length`);
    }
    const name = textDecoder.decode(bytes.subarray(cursor + 2, nameEnd));
    const size = Number(view.getBigUint64(nameEnd, true));
    if (size < 1 || size > 0xffff_ffff) {
      throw new FigWigFormatError(`figwig chromosome "${name}" has length ${size}`);
    }
    if (chromosomesByName.has(name)) {
      throw new FigWigFormatError(`figwig chromosome table repeats "${name}"`);
    }
    const tileCount = Math.ceil(size / header.tile);
    const chromosome: FigWigChromosome = { id, name, size, firstTile: tile, tileCount };
    chromosomes.push(chromosome);
    chromosomesByName.set(name, chromosome);
    tile += tileCount;
    cursor = nameEnd + 8;
  }
  if (cursor !== at(header.statisticsOffset)) {
    throw new FigWigFormatError("figwig chromosome table does not end where the statistics begin");
  }
  if (tile > 2 ** 26) {
    throw new FigWigFormatError(`figwig genome has ${tile} tiles, past the format's limit`);
  }

  // Statistics table: 32 bytes per track, in track order.
  const statisticsLength = at(header.metadataOffset) - at(header.statisticsOffset);
  if (statisticsLength !== 32 * header.trackCount) {
    throw new FigWigFormatError(
      `figwig statistics table is ${statisticsLength} bytes, expected ${32 * header.trackCount}`,
    );
  }
  const statistics: FigWigStatistics[] = [];
  for (let index = 0; index < header.trackCount; index += 1) {
    const offset = at(header.statisticsOffset) + 32 * index;
    statistics.push({
      sum: view.getFloat64(offset, true),
      nonzero: Number(view.getBigUint64(offset + 8, true)),
      min: view.getFloat64(offset + 16, true),
      max: view.getFloat64(offset + 24, true),
    });
  }

  // Metadata: one JSON object, whose `tracks` list defines the groups.
  const metadataBytes = bytes.subarray(
    at(header.metadataOffset),
    at(header.metadataOffset) + header.metadataLength,
  );
  let metadata: unknown;
  try {
    metadata = JSON.parse(textDecoder.decode(metadataBytes)) as unknown;
  } catch (error) {
    throw new FigWigFormatError(
      `figwig metadata is not valid JSON: ${error instanceof Error ? error.message : "unknown error"}`,
    );
  }
  if (!isRecord(metadata)) throw new FigWigFormatError("figwig metadata is not an object");
  const trackRecords = metadata.tracks;
  if (!Array.isArray(trackRecords) || trackRecords.length !== header.trackCount) {
    throw new FigWigFormatError(
      `figwig metadata describes ${Array.isArray(trackRecords) ? trackRecords.length : "no"} tracks, expected ${header.trackCount}`,
    );
  }
  if (metadata.attributes !== undefined && !isRecord(metadata.attributes)) {
    throw new FigWigFormatError("figwig metadata attributes is not an object");
  }

  const tracks: FigWigTrackInfo[] = [];
  const groups: number[][] = Array.from({ length: header.groupCount }, () => []);
  const names = new Set<string>();
  for (let index = 0; index < trackRecords.length; index += 1) {
    const record: unknown = trackRecords[index];
    if (!isRecord(record)) throw new FigWigFormatError(`figwig track ${index} is not an object`);
    const { name, dtype, group, ...attributes } = record;
    if (typeof name !== "string" || name.length === 0) {
      throw new FigWigFormatError(`figwig track ${index} has no name`);
    }
    if (names.has(name)) throw new FigWigFormatError(`figwig metadata repeats track "${name}"`);
    names.add(name);
    if (typeof dtype !== "string" || !(FIGWIG_DTYPES as readonly string[]).includes(dtype)) {
      throw new FigWigFormatError(`figwig track "${name}" has dtype ${JSON.stringify(dtype)}`);
    }
    if (
      typeof group !== "number" ||
      !Number.isInteger(group) ||
      group < 0 ||
      group >= header.groupCount
    ) {
      throw new FigWigFormatError(`figwig track "${name}" names group ${JSON.stringify(group)}`);
    }
    tracks.push({ index, name, dtype: dtype as FigWigDtype, group, attributes });
    groups[group]!.push(index);
  }
  for (let group = 0; group < groups.length; group += 1) {
    if (groups[group]!.length === 0) {
      throw new FigWigFormatError(`figwig group ${group} holds no track`);
    }
  }

  // Index directory: one u8 per group, at `index`.
  const directory: number[] = [];
  for (let group = 0; group < header.groupCount; group += 1) {
    const offset = Number(view.getBigUint64(at(header.indexOffset) + 8 * group, true));
    if (offset < directoryEnd || offset > header.length) {
      throw new FigWigFormatError(`figwig group ${group} record lies outside the index`);
    }
    directory.push(offset);
  }
  for (let group = 1; group < directory.length; group += 1) {
    if (directory[group]! < directory[group - 1]!) {
      throw new FigWigFormatError("figwig index records are not in group order");
    }
  }

  return {
    chromosomes,
    chromosomesByName,
    tracks,
    statistics,
    groups,
    genome: typeof metadata.genome === "string" ? metadata.genome : undefined,
    attributes: isRecord(metadata.attributes) ? metadata.attributes : {},
    directory,
    tileCount: tile,
  };
}
