/**
 * The track catalog: what the corpus holds, in one file the app loads once.
 *
 * `tools/build-catalog.mjs` writes it from the per-dataset `tracks.tsv` tables
 * in the bucket. Shape notes that matter to anything reading it:
 *
 *  - It is columnar, not a list of objects. Facet values repeat heavily across
 *    14,000 tracks, so each facet is a dictionary of distinct strings plus a
 *    column of integer codes into it. Filtering is integer comparison over
 *    parallel arrays; no row object is built unless something displays it.
 *  - Every column has `count` entries, in one order shared by all of them, so a
 *    track is identified by its row index everywhere in this app.
 *  - A track's file is derived from its id, with `fileOverrides` listing the
 *    rows where that derivation does not hold.
 */

/** Facet columns, in the order the picker shows them. */
export const FACET_NAMES = [
  "collection",
  "integrity",
  "organism",
  "modality",
  "assay",
  "biosample",
  "condition",
  "dataset",
  "strand",
  "endedness",
  "layer",
  "split",
  "pipeline",
  "suspension",
  "cellSet",
] as const;

export type FacetName = (typeof FACET_NAMES)[number];

/** The JSON artifact, exactly as the generator writes it. */
export type CatalogDocument = {
  version: number;
  generatedAt: string;
  source: {
    bucket: string;
    prefix: string;
    tables: { file: string; rows: number }[];
  };
  /**
   * The corpus's collections: which prefix of the bucket a track's file is
   * under, and what to call it.
   *
   * `bulk`, `sc` and `ag1` are different prefixes served by different
   * CloudFront behaviours, so a path alone does not locate a file - the
   * collection says which origin to ask. A catalog built without the optional
   * inputs has only `bulk`, and everything still works.
   *
   * `format` is which reader opens the files: the corpus publishes figwig, the
   * AlphaGenome 1 reconstruction bigWig. It is a property of the collection
   * rather than of a track because it decides the track module, and a module
   * given the wrong format renders an empty track without reporting anything.
   * Absent, it means figwig - the catalogs written before AG1 existed say
   * nothing and are all corpus figwigs.
   */
  collections: Record<string, { prefix: string; label: string; format?: string }>;
  /** Organism to the directory under `<prefix>/tracks/` holding its files. */
  assemblyDirectories: Record<string, string>;
  /** Organism to the assembly its coordinates are in. */
  assemblies: Record<string, string>;
  count: number;
  dictionaries: Record<FacetName, string[]>;
  columns: Record<FacetName, number[]> & {
    trackId: string[];
    hasBigWig: number[];
    nonzeroBases: number[];
    /** Bases per value, where the table says; 0 where it does not. */
    binSize?: number[];
    /** Cells pooled into a pseudobulk; 0 for bulk tracks, which are not one. */
    nCells?: number[];
  };
  /** Row index, as a string key, to the file path to use instead of the derived one. */
  fileOverrides: Record<string, string>;
  /**
   * Row index, as a string key, to a second file the track needs.
   *
   * Only methylation uses this: its `figwig` file counts the reads covering
   * each base and the companion counts the methylated ones, so a beta value
   * needs both. Nothing else in the corpus names these files.
   */
  companions: Record<string, string>;
};

/** One track, materialised for display. Built on demand, never stored in bulk. */
export type CatalogTrack = {
  /** Row index in the catalog's columns: this app's track identity. */
  index: number;
  trackId: string;
  /** Which prefix of the corpus holds this track's file: `bulk` or `sc`. */
  collection: string;
  /**
   * What is known to be wrong with this track, or "ok".
   *
   * Not a quality score: it records a fault the corpus itself declares, such as
   * a file whose plus and minus strands were written the wrong way round. A
   * track with one is still real data and is kept so the fault can be shown,
   * but it is not what its name says it is.
   */
  integrity: string;
  organism: string;
  modality: string;
  assay: string;
  biosample: string;
  condition: string;
  dataset: string;
  strand: string;
  endedness: string;
  layer: string;
  split: string;
  pipeline: string;
  /** Cells or nuclei, for single-cell tracks; "" for bulk. */
  suspension: string;
  /** The cell grouping a pseudobulk was taken over; "" for bulk. */
  cellSet: string;
  nonzeroBases: number;
  /** Cells pooled into this pseudobulk; 0 for a bulk track. */
  nCells: number;
  hasBigWig: boolean;
  /** Bases per value: 1 or 0 is per-base, 128 is binned. */
  binSize: number;
};

/**
 * A selection in the picker: chosen values per facet, plus free text.
 *
 * Values within one facet are ORed and facets are ANDed, which is what a facet
 * panel means by picking two assays and one organism. An absent or empty facet
 * does not constrain.
 */
export type CatalogQuery = {
  facets?: Partial<Record<FacetName, readonly string[]>>;
  /** Matched case-insensitively against the track id, assay and biosample. */
  search?: string;
};
