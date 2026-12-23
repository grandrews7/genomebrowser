/**
 * Loading, filtering and addressing tracks in the catalog.
 *
 * Everything here works on the columnar document described in ./types.ts: a
 * query resolves to a sorted array of row indices, and only what is displayed
 * is turned into a `CatalogTrack`. At 14,000 rows a filter is a few hundred
 * thousand integer comparisons, which is cheap enough to run on every keystroke
 * without memoising anything.
 */
import {
  FACET_NAMES,
  type CatalogDocument,
  type CatalogQuery,
  type CatalogTrack,
  type FacetName,
} from "./types";

export class CatalogError extends Error {}

/**
 * Checks the document's structure before anything indexes into it.
 *
 * Deliberately not a zod schema: the columns hold about 160,000 numbers, and
 * the failures worth catching are structural - a stale artifact, a column of
 * the wrong length, a code pointing past its dictionary - not per-element type
 * errors. A wrong code would otherwise surface as `undefined` in a label, which
 * is the kind of quiet wrongness this repo's CLAUDE.md warns about.
 */
export function validateCatalog(document: unknown): CatalogDocument {
  if (typeof document !== "object" || document === null) {
    throw new CatalogError("Catalog is not an object");
  }
  const candidate = document as CatalogDocument;
  if (candidate.version !== 1) {
    throw new CatalogError(`Catalog version ${String(candidate.version)} is not supported`);
  }
  if (!Number.isInteger(candidate.count) || candidate.count < 0) {
    throw new CatalogError("Catalog count is not a count");
  }
  const { columns, dictionaries } = candidate;
  if (typeof columns !== "object" || columns === null)
    throw new CatalogError("Catalog has no columns");
  if (typeof dictionaries !== "object" || dictionaries === null) {
    throw new CatalogError("Catalog has no dictionaries");
  }
  const lengths: [string, number][] = [
    ["trackId", columns.trackId?.length ?? -1],
    ["hasBigWig", columns.hasBigWig?.length ?? -1],
    ["nonzeroBases", columns.nonzeroBases?.length ?? -1],
  ];
  for (const facet of FACET_NAMES) {
    lengths.push([facet, columns[facet]?.length ?? -1]);
    if (!Array.isArray(dictionaries[facet])) {
      throw new CatalogError(`Catalog facet "${facet}" has no dictionary`);
    }
  }
  for (const [name, length] of lengths) {
    if (length !== candidate.count) {
      throw new CatalogError(
        `Catalog column "${name}" has ${length} entries, expected ${candidate.count}`,
      );
    }
  }
  for (const name of ["fileOverrides", "companions"] as const) {
    const map = candidate[name];
    if (typeof map !== "object" || map === null || Array.isArray(map)) {
      throw new CatalogError(`Catalog "${name}" is not an object`);
    }
    for (const key of Object.keys(map)) {
      const row = Number(key);
      if (!Number.isInteger(row) || row < 0 || row >= candidate.count) {
        throw new CatalogError(`Catalog "${name}" names row ${key}, which is out of range`);
      }
    }
  }
  for (const facet of FACET_NAMES) {
    const size = dictionaries[facet].length;
    const column = columns[facet];
    for (let i = 0; i < column.length; i += 1) {
      const code = column[i];
      if (!Number.isInteger(code) || code < 0 || code >= size) {
        throw new CatalogError(`Catalog facet "${facet}" has an out-of-range code at row ${i}`);
      }
    }
  }
  return candidate;
}

/** Fetches and validates the catalog. */
export async function loadCatalog(url: string, signal?: AbortSignal): Promise<CatalogDocument> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new CatalogError(`Catalog request failed: ${response.status} ${response.statusText}`);
  }
  return validateCatalog(await response.json());
}

/** The distinct values of a facet, sorted for display. */
export function facetValues(document: CatalogDocument, facet: FacetName): string[] {
  return [...document.dictionaries[facet]].sort((a, b) => a.localeCompare(b));
}

/** The row indices a query selects, in catalog order. */
export function selectTracks(document: CatalogDocument, query: CatalogQuery): number[] {
  // Facet values become code sets once per query rather than per row. A value
  // the dictionary does not hold selects nothing, which is what a stale saved
  // selection should do: show an empty result, not every track.
  const constraints: { column: number[]; codes: Set<number> }[] = [];
  for (const facet of FACET_NAMES) {
    const wanted = query.facets?.[facet];
    if (wanted === undefined || wanted.length === 0) continue;
    const dictionary = document.dictionaries[facet];
    const codes = new Set<number>();
    for (const value of wanted) {
      const code = dictionary.indexOf(value);
      if (code !== -1) codes.add(code);
    }
    constraints.push({ column: document.columns[facet], codes });
  }

  const needle = query.search?.trim().toLowerCase() ?? "";
  const { trackId } = document.columns;
  const assays = document.dictionaries.assay;
  const biosamples = document.dictionaries.biosample;
  const assayColumn = document.columns.assay;
  const biosampleColumn = document.columns.biosample;

  const selected: number[] = [];
  for (let i = 0; i < document.count; i += 1) {
    let keep = true;
    for (const { column, codes } of constraints) {
      if (!codes.has(column[i])) {
        keep = false;
        break;
      }
    }
    if (keep && needle.length > 0) {
      keep =
        trackId[i].toLowerCase().includes(needle) ||
        assays[assayColumn[i]].toLowerCase().includes(needle) ||
        biosamples[biosampleColumn[i]].toLowerCase().includes(needle);
    }
    if (keep) selected.push(i);
  }
  return selected;
}

/**
 * How many of `rows` each value of `facet` would keep.
 *
 * Counted over rows already selected by the other facets, which is what makes a
 * facet panel usable: a value showing 0 is one that would empty the result.
 */
export function facetCounts(
  document: CatalogDocument,
  facet: FacetName,
  rows: readonly number[],
): Map<string, number> {
  const dictionary = document.dictionaries[facet];
  const column = document.columns[facet];
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = dictionary[column[row]];
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

/**
 * What each value of `facet` would select, given the rest of the query.
 *
 * Counting a facet against a query that includes itself is the obvious thing
 * and the wrong one: once a value is ticked, every other value in that facet
 * counts zero and disappears, so the only way to change your mind is to untick
 * first. Excluding the facet from its own query makes each count "what you
 * would get if you ticked this", which is what a facet panel means.
 */
export function panelCounts(
  document: CatalogDocument,
  facet: FacetName,
  query: CatalogQuery,
): Map<string, number> {
  const facets = { ...query.facets };
  delete facets[facet];
  return facetCounts(document, facet, selectTracks(document, { ...query, facets }));
}

/**
 * Row numbers by track id, built once per catalog.
 *
 * Shared links name tracks by id, and resolving twenty of them against 14,000
 * rows by scanning would be 280,000 string comparisons for something a Map
 * answers once.
 */
const indexesById = new WeakMap<CatalogDocument, Map<string, number>>();

export function trackIndexById(document: CatalogDocument, trackId: string): number | undefined {
  let index = indexesById.get(document);
  if (index === undefined) {
    index = new Map(document.columns.trackId.map((id, row) => [id, row]));
    indexesById.set(document, index);
  }
  return index.get(trackId);
}

/** Materialises one row for display. */
export function catalogTrack(document: CatalogDocument, index: number): CatalogTrack {
  if (!Number.isInteger(index) || index < 0 || index >= document.count) {
    throw new CatalogError(`Catalog row ${index} is out of range`);
  }
  const value = (facet: FacetName) => document.dictionaries[facet][document.columns[facet][index]];
  return {
    index,
    trackId: document.columns.trackId[index],
    collection: value("collection"),
    integrity: value("integrity"),
    organism: value("organism"),
    modality: value("modality"),
    assay: value("assay"),
    biosample: value("biosample"),
    condition: value("condition"),
    dataset: value("dataset"),
    strand: value("strand"),
    endedness: value("endedness"),
    layer: value("layer"),
    split: value("split"),
    pipeline: value("pipeline"),
    suspension: value("suspension"),
    cellSet: value("cellSet"),
    nonzeroBases: document.columns.nonzeroBases[index],
    hasBigWig: document.columns.hasBigWig[index] === 1,
    // Absent in a catalog built before the manifest carried a bin size.
    binSize: document.columns.binSize?.[index] ?? 0,
    // Absent in a catalog built before the single-cell collection existed.
    nCells: document.columns.nCells?.[index] ?? 0,
  };
}

/**
 * How many cells a pseudobulk pooled, which is what says whether to believe it.
 *
 * These range from 10 cells to 60,140, with a median of 446, and a track from
 * 10 nuclei is mostly noise drawn exactly like signal. Bulk tracks are not
 * pseudobulks and carry 0, which is not shown.
 */
function cellCountMarker(track: CatalogTrack): string {
  return track.nCells > 0 ? ` [${track.nCells.toLocaleString()} cells]` : "";
}

/**
 * What the corpus says is wrong with a track, said in the title.
 *
 * A flagged track is on screen precisely to show its fault, so the title has to
 * carry it: a strand-swapped minus track looks exactly like a correct one until
 * something is compared against it, which is what made the HNF1A case cost an
 * afternoon.
 */
const INTEGRITY_MARKERS: Record<string, string> = {
  strand_swapped: " [strands swapped]",
  assay_label_wrong: " [assay mislabelled]",
  library_assay_mismatch: " [library/assay mismatch]",
};

function integrityMarker(track: CatalogTrack): string {
  return INTEGRITY_MARKERS[track.integrity] ?? "";
}

/**
 * Which corpus a track came from, where it is not the AG2 one.
 *
 * The AlphaGenome 1 tracks carry the label of the corpus track they were
 * matched to, so an AG1 track and its AG2 counterpart are called exactly the
 * same thing - which is what makes them easy to find together, and what makes
 * an unmarked pair impossible to tell apart once both are on screen. The
 * marker is on AG1 rather than on AG2 because this is the AG2 browser: the
 * corpus is the unmarked case.
 */
function collectionMarker(track: CatalogTrack): string {
  return track.collection === "ag1" ? " [AG1]" : "";
}

/** What the track is called in the browser: the two facets that identify it. */
export function trackTitle(track: CatalogTrack): string {
  const suffix = track.strand === "+" || track.strand === "-" ? ` (${track.strand})` : "";
  return (
    `${track.biosample} · ${track.assay}${suffix}` +
    `${resolutionMarker(track)}${strandedMarker(track)}${cellCountMarker(track)}` +
    `${integrityMarker(track)}${collectionMarker(track)}`
  );
}

/**
 * What a track's values actually measure, where that is not one base.
 *
 * ChIP exists three times over: `1bp` per base, the unlabelled layer binned to
 * 128 bp from a single offset, and `sliding128` binned from every 128 bp start.
 * Naming the layer was worse than saying nothing, because the layer with no
 * name is the binned one - the track that looks like the plain default is the
 * coarse one, and at 2 kb its 128 bp steps read as the shape of the data.
 *
 * So the bin size is what is shown, from the manifest rather than from the
 * layer name, and the per-base track is the one left unmarked.
 */
function resolutionMarker(track: CatalogTrack): string {
  if (track.layer === "fraction" || track.layer === "depth") return ` [${track.layer}]`;
  if (track.binSize > 1) {
    return track.layer === "sliding128"
      ? ` [${track.binSize} bp sliding]`
      : ` [${track.binSize} bp bins]`;
  }
  return track.layer === "" || track.layer === "1bp" ? "" : ` [${track.layer}]`;
}

/**
 * The marker for the `.stranded` variant of a splice-site usage track.
 *
 * 490 tracks, every one of them splice-site usage, exist twice: once plain and
 * once with a `.stranded` suffix on the file name. Nothing in the catalog's
 * columns tells them apart, so without this the picker shows two rows reading
 * exactly the same thing and no way to choose between them. The file's own
 * word is used rather than a friendlier one because what distinguishes the two
 * is not recorded anywhere this app can see.
 */
function strandedMarker(track: CatalogTrack): string {
  return track.trackId.endsWith(".stranded") ? " [stranded]" : "";
}

/** Which prefix of the corpus holds a track's file. */
export function trackCollection(document: CatalogDocument, index: number): string {
  return document.dictionaries.collection[document.columns.collection[index]];
}

/**
 * Which reader opens this track's file.
 *
 * The corpus is figwig; the AlphaGenome 1 reconstruction is bigWig, because
 * that is what AG1's published arrays were rebuilt as. It is read from the
 * collection rather than guessed from the extension so that the app picks the
 * track module from the same fact the path was built from - a bigWig handed to
 * the figwig module fails by drawing nothing, with no error anywhere.
 */
export function trackFormat(document: CatalogDocument, index: number): "figwig" | "bigwig" {
  const collection = document.collections[trackCollection(document, index)];
  return collection?.format === "bigwig" ? "bigwig" : "figwig";
}

/**
 * Where a single-cell track's file sits, relative to the collection root.
 *
 * The same rule `tools/build-catalog.mjs` derives the path by, and it has to
 * stay the same rule: the builder compares its own derivation against the
 * table's `figwig` column and records an override where they disagree, so a
 * path this function gets wrong is a path no override covers. The bulk rule
 * below works the same way, which is why both live in code rather than in
 * 14,000 stored strings.
 *
 * The spellings are the corpus's own: `UBERON0000948` becomes `UBERON-0000948`,
 * the space in `scATAC-seq 10X` becomes an underscore, and the fields join with
 * `__`. The ontology pair is the second dot-field of the track id, the only
 * part with no column of its own.
 */
function singleCellPath(
  document: CatalogDocument,
  index: number,
  extension: ".fw" | ".bw",
): string {
  const value = (facet: FacetName) => document.dictionaries[facet][document.columns[facet][index]];
  const pair = document.columns.trackId[index].split(".")[1] ?? "";
  const ontology = pair
    .split("-")
    .map((term) => term.replace(/^([A-Za-z]+)(\d+)$/, "$1-$2"))
    .join("_");
  const name = [
    ontology,
    value("assay").replace(/ /g, "_"),
    value("suspension"),
    value("pipeline"),
    value("cellSet"),
  ].join("__");
  return `${value("dataset")}/${value("modality")}/figwig/${name}${extension}`;
}

/**
 * The track's path within its collection, without a leading slash.
 *
 * A path alone does not locate a file: the two collections are different
 * prefixes of the bucket served by different origins, so `trackUrl` pairs this
 * with the base for `trackCollection(document, index)`.
 */
export function trackPath(
  document: CatalogDocument,
  index: number,
  extension: ".fw" | ".bw",
): string {
  const override = document.fileOverrides[String(index)];
  if (trackCollection(document, index) === "sc") {
    return override === undefined
      ? singleCellPath(document, index, extension)
      : override.replace(/\.fw$/, extension);
  }
  const organism = document.dictionaries.organism[document.columns.organism[index]];
  const directory = document.assemblyDirectories[organism];
  if (directory === undefined) {
    throw new CatalogError(`Catalog has no track directory for organism "${organism}"`);
  }
  // A bigWig collection has no figwig twin and no naming rule to derive: AG1's
  // filenames carry a slug of the ontology and biosample, so every one is
  // stored whole, with its own extension. Asking for a different extension
  // than the file has cannot be honoured, so it is ignored rather than used to
  // build a URL that 404s.
  if (trackFormat(document, index) === "bigwig") {
    if (override === undefined) {
      throw new CatalogError(`Catalog has no stored file path for bigWig track ${index}`);
    }
    return `${directory}/${override}`;
  }
  const file =
    override === undefined
      ? `${document.dictionaries.modality[document.columns.modality[index]]}/${document.columns.trackId[index]}${extension}`
      : override.replace(/\.fw$/, extension);
  return `${directory}/${file}`;
}

/**
 * Where each collection is served from: its public origin, by collection name.
 *
 * Both are CloudFront behaviours on one distribution, since the bucket is
 * private and these formats need range requests with CORS. They are separate
 * behaviours because they are separate key prefixes and one origin path cannot
 * cover both.
 */
export type CorpusBases = Readonly<Record<string, string>>;

/**
 * The URL the reader opens, given where each collection is served from.
 *
 * Throws rather than guessing when a collection has no base: a wrong origin
 * answers with the app's `index.html` instead of track bytes, which renders an
 * empty track and no error - the most expensive failure in this codebase to
 * diagnose.
 */
export function trackUrl(
  document: CatalogDocument,
  index: number,
  bases: CorpusBases,
  extension: ".fw" | ".bw" = ".fw",
): string {
  const collection = trackCollection(document, index);
  const base = bases[collection];
  if (base === undefined) {
    throw new CatalogError(`No corpus origin configured for collection "${collection}"`);
  }
  return `${base.replace(/\/$/, "")}/${trackPath(document, index, extension)}`;
}

/**
 * The track's second file, where it has one, as a path under `<prefix>/tracks/`.
 *
 * Methylation tracks are a pair: the main file holds the reads covering each
 * base, the companion how many were methylated. A caller wanting a beta value
 * reads both and divides; one wanting coverage reads only the main file.
 */
export function companionPath(
  document: CatalogDocument,
  index: number,
  extension: ".fw" | ".bw" = ".fw",
): string | undefined {
  const companion = document.companions[String(index)];
  if (companion === undefined) return undefined;
  const organism = document.dictionaries.organism[document.columns.organism[index]];
  const directory = document.assemblyDirectories[organism];
  if (directory === undefined) {
    throw new CatalogError(`Catalog has no track directory for organism "${organism}"`);
  }
  return `${directory}/${companion.replace(/\.fw$/, extension)}`;
}

/** As `trackUrl`, for the companion file. Methylation is bulk-only. */
export function companionUrl(
  document: CatalogDocument,
  index: number,
  bases: CorpusBases,
  extension: ".fw" | ".bw" = ".fw",
): string | undefined {
  const path = companionPath(document, index, extension);
  if (path === undefined) return undefined;
  const collection = trackCollection(document, index);
  const base = bases[collection];
  if (base === undefined) {
    throw new CatalogError(`No corpus origin configured for collection "${collection}"`);
  }
  return `${base.replace(/\/$/, "")}/${path}`;
}

/** Every assembly the selection spans. One is required; more is a mixed selection. */
export function selectedAssemblies(document: CatalogDocument, rows: readonly number[]): string[] {
  const organisms = new Set<string>();
  for (const row of rows)
    organisms.add(document.dictionaries.organism[document.columns.organism[row]]);
  return [...organisms].map((organism) => document.assemblies[organism] ?? organism).sort();
}
