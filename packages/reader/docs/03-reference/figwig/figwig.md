# Read figwig files

Use `createFigWigFile` to read per-base signal from a public HTTP(S)
[figwig](https://figwig.readthedocs.io/en/latest/format.html) file. The reader fetches only the
byte ranges needed for each genomic region.

A figwig holds any number of tracks over one genome, so one file can back many browser tracks.
Reading a region is the 128-byte header, the four tables in one request, the index record of the
group the track belongs to, and then the chunks the region covers — which lie back to back in the
file, so a region usually costs one request however many bases it spans.

## Install

Install the package and its Zod 4 peer dependency:

```sh
npm install @weng-lab/genomic-reader@2.0.0 zod@4
```

## Read values

Create a reusable file object, then read a zero-based, half-open region:

```ts
import { createFigWigFile } from "@weng-lab/genomic-reader";

const file = createFigWigFile({ url: "YOUR_URL_HERE" });
const region = { chromosome: "chr1", start: 100_000, end: 101_000 };

const records = await file.read(region);
```

`read()` returns `FigWigValueRecord` objects:

```ts
type FigWigValueRecord = {
  kind: "value";
  chromosome: string;
  start: number;
  end: number;
  value: number;
};
```

Values are per base and run-length merged, so adjacent bases of equal value arrive as one record.

**A base the file does not mention is 0, and the format does not distinguish that from a written
zero.** Records are only produced for nonzero values, so a region with no signal returns an empty
array rather than records of 0.

## Choose a track

A file holding one track needs no choice. A file holding more rejects a read that does not name
one, rather than guessing:

```ts
const tracks = await file.tracks();
// [{ index: 0, name: "k562.atac", dtype: "uint16", group: 0, attributes: { assay: "ATAC-seq" } }]

const records = await file.read(region, { track: "k562.atac" });
const sameRecords = await file.read(region, { track: 0 });
```

`tracks()` returns each track's name, storage type, group, and every other key of its metadata
record, which is where a writer puts its own attributes.

`chromosomes()` returns the file's chromosomes in its own order, with the tile layout the index
uses:

```ts
const chromosomes = await file.chromosomes();
// [{ id: 0, name: "chr1", size: 248_956_422, firstTile: 0, tileCount: 15_196 }]
```

## What a first read costs

A figwig's index covers the whole genome rather than the region, and it is per group, so the first
read of a track is larger than later ones:

|                           | first read of a track | every later region                     |
| ------------------------- | --------------------- | -------------------------------------- |
| requests                  | 4–6                   | 1 per contiguous run of tiles          |
| bytes, human whole genome | ~600 KB               | ~0.5–20 KB depending on signal density |

The reader fetches only the part of the index that locates chunks — a little over half its decoded
bytes, and about 40% of its compressed bytes — and keeps it on the file object. Create the file
once and reuse it; discarding it between reads pays that cost again.

## Failure behavior

Every structural check refuses the file rather than reading its offsets as data. `FigWigFormatError`
is thrown for a file that is not a figwig, a version or feature bit the reader does not know, a
header or table whose CRC-32 does not match, an index whose runs do not add up, and a chunk whose
payload does not fit its declared layout.

Two cases are worth knowing:

- **Track-order files are refused.** They store each track's entries in blocks rather than tiles,
  which is a layout for whole-chromosome scans: a region read of one costs a whole block. Rewrite
  with `figwig reorder <in> <out> --order positions`.
- **A chromosome the file does not hold returns an empty array**, not an error, because panning
  onto an unknown contig is normal. Chromosome names must match the file exactly — `chr1` and `1`
  are different names.

`RangeError` is thrown for a region with non-negative coordinates out of order, and for a track
name or index the file does not hold.
