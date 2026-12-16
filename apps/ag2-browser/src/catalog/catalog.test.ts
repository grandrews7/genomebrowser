import { describe, expect, it } from "vitest";
import {
  CatalogError,
  catalogTrack,
  panelCounts,
  companionPath,
  companionUrl,
  facetCounts,
  facetValues,
  selectTracks,
  selectedAssemblies,
  trackPath,
  trackTitle,
  validateCatalog,
} from "./catalog";
import { FACET_NAMES, type CatalogDocument, type FacetName } from "./types";

/**
 * A catalog of six tracks, written out rather than generated, so a wrong facet
 * code or an off-by-one in a column is visible in the fixture itself.
 *
 * Row 4 is a methylation track whose file carries a suffix its id does not and
 * which has a companion file; row 5 is the mouse track.
 */
function makeCatalog(): CatalogDocument {
  const dictionaries: Record<FacetName, string[]> = {
    organism: ["human", "mouse"],
    modality: ["atac", "tf_chip", "methylation"],
    assay: ["ATAC-seq", "TF ChIP-seq CTCF", "WGBS"],
    biosample: ["K562", "GM12878", "liver"],
    condition: ["CL:0000001", "CL:0000002"],
    dataset: ["encode_atac", "encode_chip", "wgbs_loyfer"],
    strand: [".", "+"],
    endedness: ["paired", "single"],
    layer: ["", "1bp"],
    split: ["train", "test"],
    pipeline: ["encode", "geo"],
  };
  const columns = {
    organism: [0, 0, 0, 0, 0, 1],
    modality: [0, 0, 1, 1, 2, 0],
    assay: [0, 0, 1, 1, 2, 0],
    biosample: [0, 1, 0, 1, 2, 0],
    condition: [0, 1, 0, 1, 0, 1],
    dataset: [0, 0, 1, 1, 2, 0],
    strand: [0, 0, 0, 1, 0, 0],
    endedness: [0, 0, 1, 1, 0, 0],
    layer: [0, 0, 0, 1, 0, 0],
    split: [0, 0, 1, 0, 0, 0],
    pipeline: [0, 0, 0, 0, 1, 0],
    trackId: [
      "human.CL0000001.encode.ATACseq.paired.unstranded",
      "human.CL0000002.encode.ATACseq.paired.unstranded",
      "human.CL0000001.encode.TF_ChIPseq_CTCF.single.unstranded",
      "human.CL0000002.encode.TF_ChIPseq_CTCF.single.unstranded.1bp",
      "human.CL0000001.geo.WGBS.paired.unstranded",
      "mouse.CL0000002.encode.ATACseq.paired.unstranded",
    ],
    hasBigWig: [1, 1, 1, 0, 1, 1],
    nonzeroBases: [10, 20, 30, 40, 50, 60],
  };
  return {
    version: 1,
    generatedAt: "2026-12-15T00:00:00Z",
    source: { bucket: "test", prefix: "bulk/v1.0", tables: [] },
    assemblyDirectories: { human: "human_GRCh38", mouse: "mouse_mm10" },
    assemblies: { human: "GRCh38", mouse: "mm10" },
    count: 6,
    dictionaries,
    columns,
    fileOverrides: { "4": "methylation/human.CL0000001.geo.WGBS.paired.unstranded.total.fw" },
    companions: { "4": "methylation/human.CL0000001.geo.WGBS.paired.unstranded.methylated.fw" },
  };
}

describe("validateCatalog", () => {
  it("accepts a well-formed catalog and refuses structural damage", () => {
    expect(validateCatalog(makeCatalog()).count).toBe(6);
    expect(() => validateCatalog(null)).toThrow(CatalogError);
    expect(() => validateCatalog({ ...makeCatalog(), version: 2 })).toThrow(/version 2/);

    const shortColumn = makeCatalog();
    shortColumn.columns.modality = [0, 0, 1];
    expect(() => validateCatalog(shortColumn)).toThrow(/column "modality" has 3 entries/);

    const badCode = makeCatalog();
    badCode.columns.assay = [0, 0, 1, 1, 9, 0];
    expect(() => validateCatalog(badCode)).toThrow(/out-of-range code at row 4/);

    const badOverride = makeCatalog();
    badOverride.fileOverrides = { "99": "nope.fw" };
    expect(() => validateCatalog(badOverride)).toThrow(/row 99, which is out of range/);
  });

  it("covers every facet the picker can show", () => {
    const document = makeCatalog();
    for (const facet of FACET_NAMES) {
      expect(document.dictionaries[facet], facet).toBeDefined();
      expect(document.columns[facet], facet).toHaveLength(document.count);
    }
  });
});

describe("selectTracks", () => {
  const document = makeCatalog();

  it("returns everything when nothing is chosen", () => {
    expect(selectTracks(document, {})).toEqual([0, 1, 2, 3, 4, 5]);
    expect(selectTracks(document, { facets: { modality: [] } })).toHaveLength(6);
  });

  it("ORs values within a facet and ANDs across facets", () => {
    expect(selectTracks(document, { facets: { modality: ["atac"] } })).toEqual([0, 1, 5]);
    expect(selectTracks(document, { facets: { modality: ["atac", "methylation"] } })).toEqual([
      0, 1, 4, 5,
    ]);
    expect(selectTracks(document, { facets: { modality: ["atac"], organism: ["human"] } })).toEqual(
      [0, 1],
    );
    expect(
      selectTracks(document, { facets: { modality: ["atac"], biosample: ["liver"] } }),
    ).toEqual([]);
  });

  it("selects nothing for a value the catalog does not hold", () => {
    // A stale saved selection should empty the result, not ignore the facet.
    expect(selectTracks(document, { facets: { biosample: ["HeLa"] } })).toEqual([]);
  });

  it("searches the track id, assay and biosample, case-insensitively", () => {
    expect(selectTracks(document, { search: "ctcf" })).toEqual([2, 3]);
    expect(selectTracks(document, { search: "K562" })).toEqual([0, 2, 5]);
    expect(selectTracks(document, { search: "  WGBS " })).toEqual([4]);
    expect(selectTracks(document, { search: "nothing" })).toEqual([]);
  });

  it("applies the search and the facets together", () => {
    expect(selectTracks(document, { facets: { organism: ["human"] }, search: "atacseq" })).toEqual([
      0, 1,
    ]);
  });
});

describe("facetCounts", () => {
  const document = makeCatalog();

  it("counts over the rows given, not the whole catalog", () => {
    const human = selectTracks(document, { facets: { organism: ["human"] } });
    expect(facetCounts(document, "modality", human)).toEqual(
      new Map([
        ["atac", 2],
        ["tf_chip", 2],
        ["methylation", 1],
      ]),
    );
    expect(facetCounts(document, "modality", [])).toEqual(new Map());
  });

  it("counts a facet against the query without itself, so values stay switchable", () => {
    const document = makeCatalog();
    const query = { facets: { organism: ["human"], modality: ["tf_chip"] } };

    // Counted with the facet in its own query, every other value is zero and
    // the panel traps you on the value you ticked.
    const naive = facetCounts(document, "modality", selectTracks(document, query));
    expect(naive).toEqual(new Map([["tf_chip", 2]]));

    // Counted without it, the alternatives stay visible with the count that
    // ticking them would give.
    expect(panelCounts(document, "modality", query)).toEqual(
      new Map([
        ["atac", 2],
        ["tf_chip", 2],
        ["methylation", 1],
      ]),
    );
  });

  it("keeps the other facets constraining when counting one", () => {
    const document = makeCatalog();
    // The organism still applies, so the mouse ATAC track is not counted.
    expect(panelCounts(document, "modality", { facets: { organism: ["human"] } })).toEqual(
      new Map([
        ["atac", 2],
        ["tf_chip", 2],
        ["methylation", 1],
      ]),
    );
    // And the search still applies.
    expect(panelCounts(document, "modality", { search: "ctcf" })).toEqual(
      new Map([["tf_chip", 2]]),
    );
  });

  it("lists a facet's distinct values sorted for display", () => {
    expect(facetValues(document, "modality")).toEqual(["atac", "methylation", "tf_chip"]);
  });
});

describe("addressing", () => {
  const document = makeCatalog();

  it("derives a track's path from its modality and id", () => {
    expect(trackPath(document, 0, ".fw")).toBe(
      "human_GRCh38/atac/human.CL0000001.encode.ATACseq.paired.unstranded.fw",
    );
    expect(trackPath(document, 5, ".bw")).toBe(
      "mouse_mm10/atac/mouse.CL0000002.encode.ATACseq.paired.unstranded.bw",
    );
  });

  it("uses the override where the file does not follow the id", () => {
    expect(trackPath(document, 4, ".fw")).toBe(
      "human_GRCh38/methylation/human.CL0000001.geo.WGBS.paired.unstranded.total.fw",
    );
    // The override names a .fw; a bigWig request swaps the extension, not the suffix.
    expect(trackPath(document, 4, ".bw")).toBe(
      "human_GRCh38/methylation/human.CL0000001.geo.WGBS.paired.unstranded.total.bw",
    );
  });

  it("gives the companion file only for the tracks that have one", () => {
    expect(companionPath(document, 4)).toBe(
      "human_GRCh38/methylation/human.CL0000001.geo.WGBS.paired.unstranded.methylated.fw",
    );
    expect(companionPath(document, 0)).toBeUndefined();
    expect(companionUrl(document, 4, "https://cdn.test/tracks/")).toBe(
      "https://cdn.test/tracks/human_GRCh38/methylation/human.CL0000001.geo.WGBS.paired.unstranded.methylated.fw",
    );
    expect(companionUrl(document, 0, "https://cdn.test/tracks")).toBeUndefined();
  });

  it("refuses a row index outside the catalog", () => {
    expect(() => catalogTrack(document, 6)).toThrow(CatalogError);
    expect(() => catalogTrack(document, -1)).toThrow(CatalogError);
  });

  it("reports the assemblies a selection spans", () => {
    expect(selectedAssemblies(document, [0, 1])).toEqual(["GRCh38"]);
    expect(selectedAssemblies(document, [0, 5])).toEqual(["GRCh38", "mm10"]);
  });
});

describe("catalogTrack", () => {
  it("materialises a row with its facet values", () => {
    const track = catalogTrack(makeCatalog(), 3);
    expect(track).toEqual({
      index: 3,
      trackId: "human.CL0000002.encode.TF_ChIPseq_CTCF.single.unstranded.1bp",
      organism: "human",
      modality: "tf_chip",
      assay: "TF ChIP-seq CTCF",
      biosample: "GM12878",
      condition: "CL:0000002",
      dataset: "encode_chip",
      strand: "+",
      endedness: "single",
      layer: "1bp",
      split: "train",
      pipeline: "encode",
      nonzeroBases: 40,
      hasBigWig: false,
      binSize: 0,
    });
  });

  it("titles a track by what identifies it, leaving the per-base one unmarked", () => {
    const document = makeCatalog();
    expect(trackTitle(catalogTrack(document, 0))).toBe("K562 · ATAC-seq");
    // Row 3 is the `1bp` layer: per base, and so the one with nothing to say.
    expect(trackTitle(catalogTrack(document, 3))).toBe("GM12878 · TF ChIP-seq CTCF (+)");
  });

  it("says when a track's values are bins rather than bases", () => {
    // ChIP's unlabelled layer is 128 bp bins, so the track that looks like the
    // plain default is the coarse one. The bin size says so; the layer name
    // would not, because that layer has no name.
    const track = { ...catalogTrack(makeCatalog(), 2), binSize: 128, layer: "" };
    expect(trackTitle(track)).toBe("K562 · TF ChIP-seq CTCF [128 bp bins]");
    expect(trackTitle({ ...track, layer: "sliding128" })).toBe(
      "K562 · TF ChIP-seq CTCF [128 bp sliding]",
    );
  });

  it("names the methylation layers, which are not resolutions", () => {
    const track = catalogTrack(makeCatalog(), 4);
    expect(trackTitle({ ...track, layer: "fraction" })).toBe("liver · WGBS [fraction]");
    expect(trackTitle({ ...track, layer: "depth" })).toBe("liver · WGBS [depth]");
  });

  it("marks the stranded twin of a track, which the columns do not distinguish", () => {
    const document = makeCatalog();
    const track = catalogTrack(document, 0);
    // 490 splice-site usage tracks exist twice over, plain and `.stranded`,
    // with nothing in the catalog's columns telling them apart. Without this
    // the picker shows two rows reading exactly the same thing.
    expect(trackTitle({ ...track, trackId: `${track.trackId}.stranded` })).toBe(
      "K562 · ATAC-seq [stranded]",
    );
  });
});
