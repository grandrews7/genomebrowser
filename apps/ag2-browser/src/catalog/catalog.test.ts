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
  trackFormat,
  trackPath,
  trackTitle,
  trackUrl,
  validateCatalog,
} from "./catalog";
import { FACET_NAMES, type CatalogDocument, type FacetName } from "./types";

/**
 * A catalog of six tracks, written out rather than generated, so a wrong facet
 * code or an off-by-one in a column is visible in the fixture itself.
 *
 * Row 4 is a methylation track whose file carries a suffix its id does not and
 * which has a companion file; row 5 is the mouse track; row 6 is a single-cell
 * pseudobulk, which is in the other collection and so resolves its path by the
 * other rule; row 7 is a track the corpus declares broken - its plus and minus
 * files were written the wrong way round - kept so the fault can be shown;
 * row 8 is an AlphaGenome 1 track, which is a bigWig in a third collection and
 * so stores its whole filename rather than deriving one.
 */
function makeCatalog(): CatalogDocument {
  const dictionaries: Record<FacetName, string[]> = {
    collection: ["bulk", "sc", "ag1"],
    integrity: ["ok", "strand_swapped"],
    organism: ["human", "mouse"],
    modality: ["atac", "tf_chip", "methylation", "rna_seq", "dnase"],
    assay: [
      "ATAC-seq",
      "TF ChIP-seq CTCF",
      "WGBS",
      "scATAC-seq 10X",
      "polyA plus RNA-seq",
      "DNase-seq",
    ],
    biosample: ["K562", "GM12878", "liver", "cortical neuron", "blood T-cell"],
    condition: ["CL:0000001", "CL:0000002"],
    dataset: [
      "encode_atac",
      "encode_chip",
      "wgbs_loyfer",
      "zhu_cortex",
      "encode_rna",
      "alphagenome1",
    ],
    strand: [".", "+", "-"],
    endedness: ["paired", "single"],
    layer: ["", "1bp"],
    split: ["train", "test"],
    pipeline: ["encode", "geo", "cellranger", "alphagenome"],
    suspension: ["", "nuclear"],
    cellSet: ["", "ag2"],
  };
  const columns = {
    collection: [0, 0, 0, 0, 0, 0, 1, 0, 2],
    integrity: [0, 0, 0, 0, 0, 0, 0, 1, 0],
    organism: [0, 0, 0, 0, 0, 1, 0, 0, 0],
    modality: [0, 0, 1, 1, 2, 0, 0, 3, 4],
    assay: [0, 0, 1, 1, 2, 0, 3, 4, 5],
    biosample: [0, 1, 0, 1, 2, 0, 3, 0, 4],
    condition: [0, 1, 0, 1, 0, 1, 0, 0, 0],
    dataset: [0, 0, 1, 1, 2, 0, 3, 4, 5],
    strand: [0, 0, 0, 1, 0, 0, 0, 2, 0],
    endedness: [0, 0, 1, 1, 0, 0, 0, 1, 0],
    layer: [0, 0, 0, 1, 0, 0, 0, 0, 0],
    split: [0, 0, 1, 0, 0, 0, 0, 0, 0],
    pipeline: [0, 0, 0, 0, 1, 0, 2, 0, 3],
    suspension: [0, 0, 0, 0, 0, 0, 1, 0, 0],
    cellSet: [0, 0, 0, 0, 0, 0, 1, 0, 0],
    trackId: [
      "human.CL0000001.encode.ATACseq.paired.unstranded",
      "human.CL0000002.encode.ATACseq.paired.unstranded",
      "human.CL0000001.encode.TF_ChIPseq_CTCF.single.unstranded",
      "human.CL0000002.encode.TF_ChIPseq_CTCF.single.unstranded.1bp",
      "human.CL0000001.geo.WGBS.paired.unstranded",
      "mouse.CL0000002.encode.ATACseq.paired.unstranded",
      "human.UBERON0005343-CL0000679.zhu_cortex.scATAC-seq10X.nuclear.cellranger.ag2",
      "human.EFO0001187.encode.polyA_plus_RNAseq.single.minus",
      "ag1.human.dnase.col0001",
    ],
    hasBigWig: [1, 1, 1, 0, 1, 1, 0, 1, 1],
    nonzeroBases: [10, 20, 30, 40, 50, 60, 70, 80, 90],
    nCells: [0, 0, 0, 0, 0, 0, 1717, 0, 0],
  };
  return {
    version: 1,
    generatedAt: "2026-12-15T00:00:00Z",
    source: { bucket: "test", prefix: "bulk/v1.0", tables: [] },
    collections: {
      bulk: { prefix: "bulk/v1.0/tracks", label: "Bulk", format: "figwig" },
      sc: { prefix: "sc/v0", label: "Single-cell pseudobulk", format: "figwig" },
      ag1: { prefix: "ag1/v1/tracks", label: "AlphaGenome 1", format: "bigwig" },
    },
    assemblyDirectories: { human: "human_GRCh38", mouse: "mouse_mm10" },
    assemblies: { human: "GRCh38", mouse: "mm10" },
    count: 9,
    dictionaries,
    columns,
    fileOverrides: {
      "4": "methylation/human.CL0000001.geo.WGBS.paired.unstranded.total.fw",
      "8": "dnase/ag1_human_DNASE_col0001_CL0000084_T-cell_paired_unstranded.bw",
    },
    companions: { "4": "methylation/human.CL0000001.geo.WGBS.paired.unstranded.methylated.fw" },
  };
}

/** Where each collection is served from, for the URL tests. */
const BASES = {
  bulk: "https://cdn.example/tracks",
  sc: "https://cdn.example/sc",
  ag1: "https://cdn.example/ag1/v1/tracks",
};

describe("validateCatalog", () => {
  it("accepts a well-formed catalog and refuses structural damage", () => {
    expect(validateCatalog(makeCatalog()).count).toBe(9);
    expect(() => validateCatalog(null)).toThrow(CatalogError);
    expect(() => validateCatalog({ ...makeCatalog(), version: 2 })).toThrow(/version 2/);

    const shortColumn = makeCatalog();
    shortColumn.columns.modality = [0, 0, 1];
    expect(() => validateCatalog(shortColumn)).toThrow(/column "modality" has 3 entries/);

    const badCode = makeCatalog();
    badCode.columns.assay = [0, 0, 1, 1, 9, 0, 3, 4, 5];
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
    expect(selectTracks(document, {})).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(selectTracks(document, { facets: { modality: [] } })).toHaveLength(9);
  });

  it("ORs values within a facet and ANDs across facets", () => {
    expect(selectTracks(document, { facets: { modality: ["atac"] } })).toEqual([0, 1, 5, 6]);
    expect(selectTracks(document, { facets: { modality: ["atac", "methylation"] } })).toEqual([
      0, 1, 4, 5, 6,
    ]);
    // Row 6 is human ATAC too - a pseudobulk, which the collection facet is for.
    expect(selectTracks(document, { facets: { modality: ["atac"], organism: ["human"] } })).toEqual(
      [0, 1, 6],
    );
    expect(
      selectTracks(document, { facets: { modality: ["atac"], collection: ["bulk"] } }),
    ).toEqual([0, 1, 5]);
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
    expect(selectTracks(document, { search: "K562" })).toEqual([0, 2, 5, 7]);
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
        ["atac", 3],
        ["dnase", 1],
        ["rna_seq", 1],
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
        ["atac", 3],
        ["dnase", 1],
        ["rna_seq", 1],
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
        ["atac", 3],
        ["dnase", 1],
        ["rna_seq", 1],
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
    expect(facetValues(document, "modality")).toEqual([
      "atac",
      "dnase",
      "methylation",
      "rna_seq",
      "tf_chip",
    ]);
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
    expect(companionUrl(document, 4, BASES)).toBe(
      "https://cdn.example/tracks/human_GRCh38/methylation/human.CL0000001.geo.WGBS.paired.unstranded.methylated.fw",
    );
    expect(companionUrl(document, 0, BASES)).toBeUndefined();
  });

  it("refuses a row index outside the catalog", () => {
    expect(() => catalogTrack(document, 9)).toThrow(CatalogError);
    expect(() => catalogTrack(document, -1)).toThrow(CatalogError);
  });

  it("derives a single-cell path by the other collection's rule", () => {
    // The corpus's own spellings: the ontology pair gains a dash, the space in
    // "scATAC-seq 10X" becomes an underscore, and the fields join with "__".
    expect(trackPath(document, 6, ".fw")).toBe(
      "zhu_cortex/atac/figwig/UBERON-0005343_CL-0000679__scATAC-seq_10X__nuclear__cellranger__ag2.fw",
    );
  });

  it("sends each collection to its own origin", () => {
    expect(trackUrl(document, 0, BASES)).toBe(
      "https://cdn.example/tracks/human_GRCh38/atac/human.CL0000001.encode.ATACseq.paired.unstranded.fw",
    );
    expect(trackUrl(document, 6, BASES)).toBe(
      "https://cdn.example/sc/zhu_cortex/atac/figwig/UBERON-0005343_CL-0000679__scATAC-seq_10X__nuclear__cellranger__ag2.fw",
    );
  });

  it("refuses a collection with no origin rather than guessing one", () => {
    // A wrong origin answers with the app's index.html, which renders an empty
    // track and no error at all - worth a thrown error instead.
    expect(() => trackUrl(document, 6, { bulk: BASES.bulk })).toThrow(CatalogError);
    expect(() => trackUrl(document, 6, { bulk: BASES.bulk })).toThrow(/collection "sc"/);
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
      suspension: "",
      cellSet: "",
      integrity: "ok",
      nonzeroBases: 40,
      nCells: 0,
      hasBigWig: false,
      binSize: 0,
      collection: "bulk",
    });
  });

  it("says how many cells a pseudobulk pooled, and nothing for a bulk track", () => {
    const document = makeCatalog();
    // 10 nuclei and 60,140 are drawn identically, so the count is in the title.
    expect(trackTitle(catalogTrack(document, 6))).toBe(
      "cortical neuron · scATAC-seq 10X [1,717 cells]",
    );
    expect(trackTitle(catalogTrack(document, 0))).toBe("K562 · ATAC-seq");
  });

  it("reads an AlphaGenome 1 track as a bigWig from its own origin", () => {
    const document = makeCatalog();
    // The filename is AG1's, carrying a slug of the ontology and biosample that
    // no rule here reproduces, so it is stored whole - extension included.
    expect(trackFormat(document, 8)).toBe("bigwig");
    expect(trackFormat(document, 0)).toBe("figwig");
    expect(trackPath(document, 8, ".fw")).toBe(
      "human_GRCh38/dnase/ag1_human_DNASE_col0001_CL0000084_T-cell_paired_unstranded.bw",
    );
    expect(trackUrl(document, 8, BASES)).toBe(
      "https://cdn.example/ag1/v1/tracks/human_GRCh38/dnase/" +
        "ag1_human_DNASE_col0001_CL0000084_T-cell_paired_unstranded.bw",
    );
  });

  it("marks an AlphaGenome 1 track, which is named after the corpus track it reproduces", () => {
    const document = makeCatalog();
    // Without the marker this reads exactly as its corpus counterpart does,
    // which is the point of the label and the problem with it.
    expect(trackTitle(catalogTrack(document, 8))).toBe("blood T-cell · DNase-seq [AG1]");
    expect(catalogTrack(document, 8).collection).toBe("ag1");
  });

  it("says in the title what the corpus declares is wrong with a track", () => {
    const document = makeCatalog();
    // The whole point of keeping it: a swapped minus track is indistinguishable
    // from a correct one until something is compared against it.
    expect(trackTitle(catalogTrack(document, 7))).toBe(
      "K562 · polyA plus RNA-seq (-) [strands swapped]",
    );
    expect(catalogTrack(document, 7).integrity).toBe("strand_swapped");
    expect(catalogTrack(document, 0).integrity).toBe("ok");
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
