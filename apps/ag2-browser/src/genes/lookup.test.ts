import { describe, expect, it } from "vitest";
import { padRegion, pickMatch } from "./lookup";

/** A trimmed copy of what UCSC's endpoint returns for "SP1" on hg38. */
const SP1_RESPONSE = {
  genome: "hg38",
  positionMatches: [
    {
      trackName: "knownGene",
      matches: [
        { position: "chr22:27851669-27919256", posName: "PITPNB (ENST00000335272.10)" },
        { position: "chr12:53380176-53416446", posName: "SP1 (ENST00000327443.9)" },
      ],
    },
    {
      trackName: "hgnc",
      matches: [
        { position: "chr12:53380176-53416446", posName: "SP1" },
        { position: "chr2:230415942-230545606", posName: "SP100" },
      ],
    },
    {
      trackName: "mane",
      matches: [
        {
          position: "chr12:53380176-53416446",
          posName: "SP1 (NM_138473.3 &#x2F; ENST00000327443.9)",
        },
      ],
    },
  ],
};

describe("pickMatch", () => {
  it("prefers the curated symbol track over transcript tracks", () => {
    const match = pickMatch(SP1_RESPONSE, "SP1");
    expect(match).toEqual({
      symbol: "SP1",
      region: { chromosome: "chr12", start: 53_380_176, end: 53_416_446 },
    });
  });

  it("matches the symbol exactly, never a prefix", () => {
    // "SP1" must not resolve to SP100, which the endpoint returns alongside it.
    const prefixOnly = {
      positionMatches: [
        { trackName: "hgnc", matches: [{ position: "chr2:1-2", posName: "SP100" }] },
      ],
    };
    expect(pickMatch(prefixOnly, "SP1")).toBeUndefined();
  });

  it("ignores case and surrounding space", () => {
    expect(pickMatch(SP1_RESPONSE, "  sp1 ")?.symbol).toBe("SP1");
  });

  it("reads a symbol out of a transcript label", () => {
    const transcriptOnly = {
      positionMatches: [
        {
          trackName: "knownGene",
          matches: [{ position: "chr12:1-100", posName: "SP1 (ENST00000327443.9)" }],
        },
      ],
    };
    expect(pickMatch(transcriptOnly, "SP1")?.region.end).toBe(100);
  });

  it("returns nothing for an empty query, a bad shape, or an unusable position", () => {
    expect(pickMatch(SP1_RESPONSE, "   ")).toBeUndefined();
    expect(pickMatch(null, "SP1")).toBeUndefined();
    expect(pickMatch({ positionMatches: "nope" }, "SP1")).toBeUndefined();
    expect(
      pickMatch(
        {
          positionMatches: [
            { trackName: "hgnc", matches: [{ position: "chr1:5-5", posName: "SP1" }] },
          ],
        },
        "SP1",
      ),
    ).toBeUndefined();
  });
});

/** What the endpoint returns for a variant id, alt contigs and all. */
const RSID_RESPONSE = {
  genome: "hg38",
  positionMatches: [
    {
      trackName: "dbSnp153Common",
      matches: [
        { position: "chr15_KI270905v1_alt:253811-254011", posName: "rs12913832" },
        { position: "chr15:28120372-28120572", posName: "rs12913832" },
      ],
    },
  ],
};

describe("pickMatch on a variant id", () => {
  it("resolves an rsID, which needs no special handling", () => {
    expect(pickMatch(RSID_RESPONSE, "rs12913832")?.symbol).toBe("rs12913832");
  });

  it("skips an alt contig for the primary chromosome behind it", () => {
    // The corpus is built on the primary assembly, so landing on
    // chr15_KI270905v1_alt gives a correct coordinate and empty tracks.
    expect(pickMatch(RSID_RESPONSE, "rs12913832")?.region).toEqual({
      chromosome: "chr15",
      start: 28_120_372,
      end: 28_120_572,
    });
  });

  it("falls back to an alt contig when that is all there is", () => {
    const altOnly = {
      positionMatches: [
        {
          trackName: "dbSnp155",
          matches: [{ position: "chr15_KI270905v1_alt:253811-254011", posName: "rs999" }],
        },
      ],
    };
    expect(pickMatch(altOnly, "rs999")?.region.chromosome).toBe("chr15_KI270905v1_alt");
  });
});

describe("padRegion", () => {
  it("widens by a fraction of the span, with a floor", () => {
    expect(padRegion({ chromosome: "chr1", start: 1000, end: 2000 })).toEqual({
      chromosome: "chr1",
      start: 900,
      end: 2100,
    });
    // A short gene still gets a usable margin.
    expect(padRegion({ chromosome: "chr1", start: 1000, end: 1050 })).toEqual({
      chromosome: "chr1",
      start: 900,
      end: 1150,
    });
  });

  it("never pads past the start of a chromosome", () => {
    expect(padRegion({ chromosome: "chr1", start: 10, end: 20 }).start).toBe(0);
  });
});
