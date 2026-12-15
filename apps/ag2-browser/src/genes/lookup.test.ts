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
