/**
 * Decoding one chunk, which holds one tile of every track in its group.
 *
 * A chunk comes in one of four layouts, chosen per tile by whichever is
 * smallest, in whichever element type holds that tile's values. A reader has to
 * accept any of them: the layout says nothing about the data beyond how it was
 * cheapest to store, and the values are the same whichever was used.
 *
 * Only the requested track's values are decoded. In sparse, runs and matrix
 * chunks the other tracks' bytes are stepped over without being parsed, which
 * is what makes reading one track of a group of fifty affordable.
 */
import { FigWigFormatError } from "./header";

/** Element codes, in the order the format numbers them; `one` stores no values. */
const ELEMENT_WIDTHS = [1, 2, 4, 1, 2, 4, 4, 0, 8] as const;

export type FigWigChunkKind = "zero" | "dense" | "sparse" | "matrix" | "runs";

const KINDS: Record<number, FigWigChunkKind> = {
  0: "zero",
  1: "dense",
  2: "sparse",
  3: "matrix",
  4: "runs",
};

export type FigWigKindByte = {
  kind: FigWigChunkKind;
  elementCode: number;
  /** In a codec 1 file, the chunk lies as its decoded bytes rather than a zlib stream. */
  stored: boolean;
};

export function parseKindByte(byte: number): FigWigKindByte {
  const kind = KINDS[byte & 0b111];
  const elementCode = (byte >> 3) & 0b1111;
  if (kind === undefined) {
    throw new FigWigFormatError(`figwig chunk kind ${byte & 0b111} is not defined`);
  }
  if (elementCode > 8) {
    throw new FigWigFormatError(`figwig chunk element code ${elementCode} is not defined`);
  }
  if ((kind === "dense" || kind === "runs") && elementCode === 7) {
    throw new FigWigFormatError(`figwig ${kind} chunk cannot use the one element code`);
  }
  return { kind, elementCode, stored: (byte & 0b1000_0000) !== 0 };
}

function readValue(view: DataView, offset: number, elementCode: number): number {
  switch (elementCode) {
    case 0:
      return view.getUint8(offset);
    case 1:
      return view.getUint16(offset, true);
    case 2:
      return view.getUint32(offset, true);
    case 3:
      return view.getInt8(offset);
    case 4:
      return view.getInt16(offset, true);
    case 5:
      return view.getInt32(offset, true);
    case 6:
      return view.getFloat32(offset, true);
    case 7:
      return 1;
    default:
      return view.getFloat64(offset, true);
  }
}

/** Reads one LEB128 varint. The format keeps them under three bytes. */
function readVarint(
  bytes: Uint8Array,
  offset: number,
  end: number,
): { value: number; next: number } {
  let shift = 0;
  let value = 0;
  let cursor = offset;
  while (cursor < end) {
    const byte = bytes[cursor] as number;
    cursor += 1;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) return { value, next: cursor };
    shift += 7;
    if (shift > 21) throw new FigWigFormatError("figwig varint is longer than the format allows");
  }
  throw new FigWigFormatError("figwig varint runs past its track's offsets");
}

/** Counts a track's entries without decoding them: one per byte with the high bit clear. */
function countEntries(bytes: Uint8Array, start: number, end: number): number {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    if (((bytes[index] as number) & 0x80) === 0) count += 1;
  }
  return count;
}

function requireLength(payload: Uint8Array, needed: number, what: string): void {
  if (payload.byteLength < needed) {
    throw new FigWigFormatError(
      `figwig ${what} needs ${needed} bytes, chunk holds ${payload.byteLength}`,
    );
  }
}

/**
 * Decodes one track's tile into a dense array of `tile` values.
 *
 * Bases the chunk does not mention are 0, which is also what a tile missing
 * from the live list means, so a caller can treat both the same way.
 */
export function decodeChunkSlot(
  payload: Uint8Array,
  kindByte: number,
  trackCount: number,
  slot: number,
  tile: number,
): Float64Array {
  const { kind, elementCode } = parseKindByte(kindByte);
  const width = ELEMENT_WIDTHS[elementCode] as number;
  const values = new Float64Array(tile);
  if (kind === "zero") return values;
  if (slot < 0 || slot >= trackCount) {
    throw new FigWigFormatError(`figwig chunk has no slot ${slot} in a group of ${trackCount}`);
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

  if (kind === "dense") {
    requireLength(payload, trackCount * tile * width, "dense chunk");
    const base = slot * tile * width;
    for (let index = 0; index < tile; index += 1) {
      values[index] = readValue(view, base + index * width, elementCode);
    }
    return values;
  }

  if (kind === "sparse" || kind === "runs") {
    requireLength(payload, 4 + 4 * trackCount, "sparse chunk header");
    const total = view.getUint32(0, true);
    const lengths = new Uint32Array(trackCount);
    let offsetBytes = 0;
    for (let track = 0; track < trackCount; track += 1) {
      lengths[track] = view.getUint32(4 + 4 * track, true);
      offsetBytes += lengths[track]!;
    }
    const offsetsStart = 4 + 4 * trackCount;
    const valuesStart = Math.ceil((offsetsStart + offsetBytes) / 4) * 4;
    requireLength(payload, valuesStart + total * width, "sparse chunk");

    // Step over the tracks before this one: their byte counts place this
    // track's offsets, and their entry counts place its values.
    let cursor = offsetsStart;
    let valueIndex = 0;
    for (let track = 0; track < slot; track += 1) {
      valueIndex += countEntries(payload, cursor, cursor + lengths[track]!);
      cursor += lengths[track]!;
    }
    const end = cursor + lengths[slot]!;
    if (end > offsetsStart + offsetBytes) {
      throw new FigWigFormatError("figwig chunk offsets run past the block");
    }

    const positions: number[] = [];
    let position = 0;
    let first = true;
    while (cursor < end) {
      const { value: delta, next } = readVarint(payload, cursor, end);
      cursor = next;
      position = first ? delta : position + delta;
      first = false;
      if (position >= tile) {
        throw new FigWigFormatError(`figwig chunk offset ${position} is past the tile`);
      }
      positions.push(position);
    }
    if (valueIndex + positions.length > total) {
      throw new FigWigFormatError("figwig chunk entries exceed the total it declares");
    }

    if (kind === "sparse") {
      for (let index = 0; index < positions.length; index += 1) {
        values[positions[index]!] = readValue(
          view,
          valuesStart + (valueIndex + index) * width,
          elementCode,
        );
      }
    } else {
      // Runs: each offset is where the value changes, holding until the next.
      for (let index = 0; index < positions.length; index += 1) {
        const value = readValue(view, valuesStart + (valueIndex + index) * width, elementCode);
        const runEnd = index + 1 < positions.length ? positions[index + 1]! : tile;
        values.fill(value, positions[index]!, runEnd);
      }
    }
    return values;
  }

  // Matrix: only the tracks with a value in this tile are present.
  requireLength(payload, 4, "matrix chunk header");
  const presentCount = view.getUint32(0, true);
  if (presentCount > trackCount) {
    throw new FigWigFormatError(
      `figwig matrix chunk lists ${presentCount} tracks in a group of ${trackCount}`,
    );
  }
  requireLength(payload, 4 + 4 * presentCount + 4 * (presentCount + 1), "matrix chunk header");
  let presentIndex = -1;
  let previousSlot = -1;
  for (let index = 0; index < presentCount; index += 1) {
    const value = view.getUint32(4 + 4 * index, true);
    if (value <= previousSlot || value >= trackCount) {
      throw new FigWigFormatError("figwig matrix chunk slots are not ascending and in range");
    }
    previousSlot = value;
    if (value === slot) presentIndex = index;
  }
  const pointersStart = 4 + 4 * presentCount;
  const pointers = new Uint32Array(presentCount + 1);
  for (let index = 0; index <= presentCount; index += 1) {
    pointers[index] = view.getUint32(pointersStart + 4 * index, true);
    if (index > 0 && pointers[index]! < pointers[index - 1]!) {
      throw new FigWigFormatError("figwig matrix chunk pointers decrease");
    }
  }
  if (pointers[0] !== 0)
    throw new FigWigFormatError("figwig matrix chunk pointers do not start at 0");
  const entryCount = pointers[presentCount]!;
  const offsetsStart = pointersStart + 4 * (presentCount + 1);
  const valuesStart = Math.ceil((offsetsStart + 2 * entryCount) / 4) * 4;
  requireLength(payload, valuesStart + entryCount * width, "matrix chunk");
  if (presentIndex === -1) return values;

  for (let index = pointers[presentIndex]!; index < pointers[presentIndex + 1]!; index += 1) {
    const position = view.getUint16(offsetsStart + 2 * index, true);
    if (position >= tile) {
      throw new FigWigFormatError(`figwig matrix offset ${position} is past the tile`);
    }
    values[position] = readValue(view, valuesStart + index * width, elementCode);
  }
  return values;
}

/**
 * The largest a group's chunk can be once decoded, from the format's bound.
 *
 * Used to refuse a size before allocating by it, so a damaged index cannot ask
 * for an arbitrary allocation.
 */
export function maximumChunkBytes(trackCount: number, tile: number): number {
  return 8 * trackCount * tile + 16 * trackCount + 64 + 64;
}
