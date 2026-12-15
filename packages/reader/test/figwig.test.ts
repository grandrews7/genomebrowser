import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";
import {
  createFigWigFile,
  FigWigFormatError,
  type FigWigFile,
  type FigWigFileOptions,
  type FigWigReadOptions,
  type FigWigValueRecord,
  type GenomicFile,
  type GenomicRegion,
} from "../src/lib";

const url = "https://example.test/basic.fw";

/**
 * What figwig's own reader returns for each fixture and window, as
 * `[slot, start, end, value]` runs. Generated beside the fixtures; see their
 * README. Comparing against the package that wrote the files is the point -
 * this reader is checked against figwig, not against a second opinion of the
 * specification written by the same hand.
 */
type Expectations = Record<
  string,
  { tracks: string[]; windows: Record<string, [number, number, number, number][]> }
>;

let fixtures: Record<string, Uint8Array>;
let expectations: Expectations;

beforeAll(async () => {
  const names = ["basic.fw", "basic-unc.fw", "multi.fw", "basic-trackorder.fw"];
  const files = await Promise.all(
    names.map((name) => readFile(new URL(`./fixtures/figwig/${name}`, import.meta.url))),
  );
  fixtures = Object.fromEntries(names.map((name, index) => [name, files[index]!]));
  expectations = JSON.parse(
    await readFile(new URL("./fixtures/figwig/expectations.json", import.meta.url), "utf8"),
  ) as Expectations;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function installFixtureFetch(bytes: Uint8Array): ReturnType<typeof vi.fn<typeof fetch>> {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation((_input, init) => {
    const range = new Headers(init?.headers).get("Range");
    const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");
    if (match === null) throw new Error(`Unexpected Range header: ${range}`);
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= bytes.byteLength) {
      throw new Error(`Unexpected byte request: ${range}`);
    }
    const responseEnd = Math.min(end, bytes.byteLength - 1);
    return Promise.resolve(
      new Response(bytes.slice(start, responseEnd + 1), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${responseEnd}/${bytes.byteLength}` },
      }),
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The window keys of expectations.json, as regions. */
function parseWindow(key: string): GenomicRegion {
  const match = /^(.+):(\d+)-(\d+)$/.exec(key);
  if (match === null) throw new Error(`Bad window key: ${key}`);
  return { chromosome: match[1]!, start: Number(match[2]), end: Number(match[3]) };
}

function asRuns(records: FigWigValueRecord[], slot: number): [number, number, number, number][] {
  return records.map((record) => [slot, record.start, record.end, record.value]);
}

describe("createFigWigFile", () => {
  it("exposes the public API and makes no request until something is read", () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    const options: FigWigFileOptions = { url };
    const file = createFigWigFile(options);

    expectTypeOf(file).toEqualTypeOf<FigWigFile>();
    expectTypeOf(file).toMatchTypeOf<GenomicFile<FigWigValueRecord>>();
    expectTypeOf(file.read).toEqualTypeOf<
      (region: GenomicRegion, options?: FigWigReadOptions) => Promise<FigWigValueRecord[]>
    >();
    expect(fetchMock).not.toHaveBeenCalled();

    for (const invalid of [null, undefined, "url", 1]) {
      expect(() => createFigWigFile(invalid as never)).toThrow(TypeError);
    }
    expect(() => createFigWigFile({ url: "ftp://example.test/x.fw" })).toThrow();
  });

  it("reads a single-track file exactly as figwig does", async () => {
    installFixtureFetch(fixtures["basic.fw"]!);
    const file = createFigWigFile({ url });
    for (const [key, runs] of Object.entries(expectations["basic.fw"]!.windows)) {
      const records = await file.read(parseWindow(key));
      expect(asRuns(records, 0), key).toEqual(runs);
    }
  });

  it("reads a file whose chunks are stored uncompressed, checking their CRC-32", async () => {
    installFixtureFetch(fixtures["basic-unc.fw"]!);
    const file = createFigWigFile({ url });
    for (const [key, runs] of Object.entries(expectations["basic-unc.fw"]!.windows)) {
      const records = await file.read(parseWindow(key));
      expect(asRuns(records, 0), key).toEqual(runs);
    }
  });

  it("reads each track of a group by name and by index", async () => {
    installFixtureFetch(fixtures["multi.fw"]!);
    const file = createFigWigFile({ url });
    const { tracks, windows } = expectations["multi.fw"]!;
    expect((await file.tracks()).map((track) => track.name)).toEqual(tracks);

    for (const [key, runs] of Object.entries(windows)) {
      for (let slot = 0; slot < tracks.length; slot += 1) {
        const expected = runs.filter((run) => run[0] === slot);
        const byName = await file.read(parseWindow(key), { track: tracks[slot]! });
        const byIndex = await file.read(parseWindow(key), { track: slot });
        expect(asRuns(byName, slot), `${key} ${tracks[slot]}`).toEqual(expected);
        expect(asRuns(byIndex, slot), `${key} #${slot}`).toEqual(expected);
      }
    }
  });

  it("reports the file's chromosomes and tile layout", async () => {
    installFixtureFetch(fixtures["basic.fw"]!);
    const file = createFigWigFile({ url });
    const chromosomes = await file.chromosomes();
    expect(chromosomes.map((chromosome) => [chromosome.name, chromosome.size])).toEqual([
      ["chr1", 200_000],
      ["chr2", 50_000],
    ]);
    // Tiles are numbered over the genome, so chr2 starts after chr1's.
    expect(chromosomes[0]!.firstTile).toBe(0);
    expect(chromosomes[1]!.firstTile).toBe(chromosomes[0]!.tileCount);
  });

  it("carries each track's metadata attributes", async () => {
    installFixtureFetch(fixtures["basic.fw"]!);
    const tracks = await createFigWigFile({ url }).tracks();
    expect(tracks).toHaveLength(1);
    expect(tracks[0]).toMatchObject({ index: 0, name: "signal", dtype: "uint16", group: 0 });
    expect(tracks[0]!.attributes).toBeTypeOf("object");
  });

  it("reads contiguous tiles in one request and caches the index across reads", async () => {
    const fetchMock = installFixtureFetch(fixtures["basic.fw"]!);
    const file = createFigWigFile({ url });
    // chr1:0-2048 spans two tiles of 1,024, whose chunks are adjacent in the file.
    await file.read({ chromosome: "chr1", start: 0, end: 2048 });
    const firstReadCalls = fetchMock.mock.calls.length;
    await file.read({ chromosome: "chr1", start: 0, end: 2048 });
    const secondReadCalls = fetchMock.mock.calls.length - firstReadCalls;
    expect(secondReadCalls).toBe(1);
    expect(firstReadCalls).toBeLessThanOrEqual(4);
  });

  it("opens a cold file without paging the live-tile stream", async () => {
    const fetchMock = installFixtureFetch(fixtures["multi.fw"]!);
    const file = createFigWigFile({ url });
    await file.read({ chromosome: "chr1", start: 0, end: 2048 }, { track: 0 });
    // The header, the tables (overshooting into the record header that follows
    // them), the live-tile stream, and the chunk. The stream's length is
    // predicted from the output it has to produce rather than discovered a
    // page at a time: on a real index that turned seven serialised requests
    // into four, which is what a view opening forty tracks pays for.
    const ranges = fetchMock.mock.calls.map(
      ([, init]) => (init?.headers as Record<string, string>).Range,
    );
    expect(ranges.length).toBeLessThanOrEqual(4);
  });

  it("returns nothing for a chromosome the file does not hold, or an empty region", async () => {
    installFixtureFetch(fixtures["basic.fw"]!);
    const file = createFigWigFile({ url });
    expect(await file.read({ chromosome: "chrZ", start: 0, end: 1000 })).toEqual([]);
    // An empty region is a caller error, as it is for every reader here.
    await expect(file.read({ chromosome: "chr1", start: 300, end: 300 })).rejects.toThrow(
      RangeError,
    );
    // A region of only zero-valued bases holds no records: the format does not
    // distinguish a written zero from a base it never mentions.
    expect(await file.read({ chromosome: "chr1", start: 200, end: 400 })).toEqual([]);
  });

  it("requires a track name when the file holds more than one", async () => {
    installFixtureFetch(fixtures["multi.fw"]!);
    const file = createFigWigFile({ url });
    const region = { chromosome: "chr1", start: 0, end: 2048 };
    await expect(file.read(region)).rejects.toThrow(RangeError);
    await expect(file.read(region, { track: "nope" })).rejects.toThrow(RangeError);
    await expect(file.read(region, { track: 3 })).rejects.toThrow(RangeError);
  });

  it("refuses a track-order file, naming the command that rewrites it", async () => {
    installFixtureFetch(fixtures["basic-trackorder.fw"]!);
    const file = createFigWigFile({ url });
    await expect(file.read({ chromosome: "chr1", start: 0, end: 2048 })).rejects.toThrow(
      /track order/i,
    );
  });

  it("refuses a file that is not a figwig, and one whose header is damaged", async () => {
    const notFigwig = new Uint8Array(fixtures["basic.fw"]!);
    notFigwig[0] = 0;
    installFixtureFetch(notFigwig);
    await expect(createFigWigFile({ url }).tracks()).rejects.toThrow(FigWigFormatError);

    vi.unstubAllGlobals();
    const damagedHeader = new Uint8Array(fixtures["basic.fw"]!);
    damagedHeader[8] = (damagedHeader[8]! + 1) % 256; // tile, covered by header_crc
    installFixtureFetch(damagedHeader);
    await expect(createFigWigFile({ url }).tracks()).rejects.toThrow(/CRC-32/);
  });

  it("refuses a file whose tables have been altered", async () => {
    const file = new Uint8Array(fixtures["basic.fw"]!);
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const chromosomesOffset = Number(view.getBigUint64(32, true));
    file[chromosomesOffset + 2] = 88; // the first byte of "chr1"
    installFixtureFetch(file);
    await expect(createFigWigFile({ url }).chromosomes()).rejects.toThrow(/tables CRC-32/);
  });

  it("stops reading when the signal aborts", async () => {
    installFixtureFetch(fixtures["basic.fw"]!);
    const file = createFigWigFile({ url });
    const controller = new AbortController();
    controller.abort();
    await expect(
      file.read({ chromosome: "chr1", start: 0, end: 2048 }, { signal: controller.signal }),
    ).rejects.toThrow();
  });
});
