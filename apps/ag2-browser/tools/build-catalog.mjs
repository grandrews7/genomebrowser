/**
 * Builds the track catalog the picker loads: one compact file describing every
 * track in the corpus, from the per-dataset `tracks.tsv` tables in the bucket.
 *
 * The app never reads a figwig header to find out what a track is. Opening
 * 14,000 files to populate a picker would cost a request each; the catalog
 * answers "what is there" in one request, and only the tracks a user actually
 * selects are ever opened.
 *
 * The corpus is three collections, and the catalog holds all of them. They
 * differ in more than content: `bulk/v1.0` publishes one manifest for
 * everything and names files after the track id, `sc/v0` publishes a table per
 * dataset and names files after the columns, and `ag1/v1` keeps AlphaGenome 1's
 * own filenames, holds bigWigs rather than figwigs, and publishes more bundles
 * than this browser yet offers. A `collection` facet
 * says which a track came from, and it selects the path rule, the file format
 * and the origin the app reads from - they are served by separate CloudFront
 * behaviours.
 *
 * Usage:
 *   aws s3 cp s3://lm-seoul-ag2-corpus/bulk/v1.0/manifest/tracks.tsv \
 *     tools/manifest/tracks.tsv
 *   for ds in $(aws s3 ls s3://lm-seoul-ag2-corpus/sc/v0/ | awk '$2 ~ /\/$/ {print $2}'); do
 *     aws s3 cp "s3://lm-seoul-ag2-corpus/sc/v0/${ds}tracks.tsv" \
 *       "tools/sc-manifest/${ds%/}.tsv"
 *   done
 *   aws s3 cp s3://lm-seoul-ag2-corpus/ag1/v1/manifest/ag1_tracks_manifest.tsv \
 *     tools/ag1-manifest/ag1_tracks_manifest.tsv
 *   node tools/build-catalog.mjs tools/manifest/tracks.tsv \
 *     --sc tools/sc-manifest --ag1 tools/ag1-manifest/ag1_tracks_manifest.tsv \
 *     -o public/catalog.json
 *
 * The single-cell and AG1 inputs are optional: left off, the catalog is the
 * bulk corpus alone and every consumer still works, because the collection
 * facet simply has one value.
 *
 * The output is gitignored along with the rest of `public/`: it is data, built
 * from the bucket and served beside it, not part of the bundle.
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Columns copied to the catalog as dictionary-encoded facets.
 *
 * `collection` is not a column in either table - it is which table the row came
 * from, filled in below. The rest are read by name, and a name absent from a
 * table yields "" for every row of it: `strand`, `endedness` and `layer` are
 * bulk-only, `suspension` and `cellSet` single-cell-only, and an empty value
 * does not constrain a query, so a facet one collection does not have simply
 * does not narrow it.
 */
const FACETS = /** @type {const} */ ([
  ["collection", "collection"],
  ["integrity", "integrity"],
  ["dataset", "dataset"],
  ["organism", "organism"],
  ["modality", "modality"],
  ["assay", "assay"],
  ["biosample", "biosample_name"],
  ["condition", "condition"],
  ["strand", "strand"],
  ["endedness", "endedness"],
  ["layer", "layer"],
  ["split", "imputation_split"],
  ["pipeline", "pipeline"],
  ["suspension", "suspension"],
  ["cellSet", "cell_set"],
]);

/**
 * Deviations that mean a track is not what it says it is, and what to call each.
 *
 * The distinction this draws is between a track that is *different* and one
 * that is *wrong*. `aligner_differs` is the common exclusion - 454 rows - and
 * is a legitimate difference from AG2's pipeline, not an error. These three are
 * errors: the file does not hold what its name claims. They are kept so the
 * fault can be shown rather than only described, which is what finding the
 * HNF1A minus-strand signal took.
 *
 * Matched as substrings because the column is a `;`-joined list and these
 * appear beside other deviations - `files_by_rule;bigwig_strand_swapped` is 16
 * of the 38 swapped rows.
 */
const KNOWN_PROBLEMS = /** @type {const} */ ([
  ["bigwig_strand_swapped", "strand_swapped"],
  ["ag_assay_label_wrong", "assay_label_wrong"],
  ["library_assay_mismatch", "library_assay_mismatch"],
]);

/** The problem a row's deviations record, or "ok" where they record none. */
function integrityOf(row) {
  const deviations = row.deviations_from_ag ?? "";
  for (const [needle, name] of KNOWN_PROBLEMS) {
    if (deviations.includes(needle)) return name;
  }
  return "ok";
}

/**
 * Which rows the browser offers.
 *
 * `keep_for_fixed_reproduction = Y` is the corpus's own answer, and the one
 * its authors asked for: it is the fixed reproduction of AG2, with the
 * superseded rows already resolved. The GTEx pairs are the example - a
 * `v11_kept` track and an AG2-identical twin measure the same tissue, and the
 * twin is `N`, because v11 dropped samples that v8 kept.
 *
 * One addition. The methylation `fraction` and `depth` layers are `N` because
 * they are not AG2 tracks at all - they were derived here and are not used for
 * training - but a fraction is what methylation is actually read as, and the
 * depth beside it is what says whether to believe it. They are kept, and
 * `derived` in their flags is how they are recognised.
 */
function excludeReason(row) {
  // The single-cell tables have no `keep_for_fixed_reproduction` column at all,
  // so the rule below would read every row as unkept and exclude the entire
  // collection - silently, since an excluded track looks the same as one that
  // was never there. What AG2 uses is recorded instead in `cell_set`, which is
  // a facet rather than a filter: `ag2` is the grouping AG2 trains on and the
  // rest are extra cell sets and QC-failed ones, all of them real tracks worth
  // looking at. The picker offers the facet; nothing is dropped here.
  if (row.collection === "sc") return undefined;
  // AG1's manifest is the published release in full, one row per object, with
  // no "kept" column to read and nothing superseded. What it does hold is
  // bundles this browser has not taken on yet, and those are excluded by name
  // so the count is printed rather than silently absent.
  if (row.collection === "ag1") return row.ag1_exclude || undefined;
  if ((row.keep_for_fixed_reproduction ?? "").trim() === "Y") return undefined;
  if (isDerivedMethylationLayer(row)) return undefined;
  // A track known to be wrong is kept, not dropped. Excluding it leaves the
  // fault undemonstrable: the HNF1A case was a minus-strand track carrying the
  // plus strand's signal, and the only way to show that is to put it on screen
  // beside a clean pair. The `integrity` facet says what is wrong with each,
  // and the picker does not offer them unless asked.
  if (integrityOf(row) !== "ok") return undefined;
  const deviations = (row.deviations_from_ag ?? "").trim();
  const flags = (row.flags ?? "").trim();
  return deviations || flags || "(no reason given)";
}

/**
 * A file path as the catalog stores it: relative to the organism's directory.
 *
 * The manifest writes paths from the corpus root - `tracks/human_GRCh38/atac/x.fw`
 * - while `trackPath` builds `<directory>/<modality>/<id>.fw` and so stores only
 * the part after the directory. Left unstripped, every row looks like a file
 * whose path is not derivable from its id, and all 13,261 become overrides:
 * a correct catalog, ten times the size, with the exceptions no longer visible
 * among the rule.
 */
function relativePath(path, organism) {
  const withoutRoot = (path ?? "").replace(/^tracks\//, "");
  const directory = `${ASSEMBLY_DIRECTORIES[organism] ?? ""}/`;
  return withoutRoot.startsWith(directory) ? withoutRoot.slice(directory.length) : withoutRoot;
}

/**
 * Where a single-cell track's file sits, relative to `sc/v0`.
 *
 * The bulk corpus names a file after its track id; the single-cell corpus names
 * it after the columns, with its own spellings - `UBERON0000948` becomes
 * `UBERON-0000948`, the space in `scATAC-seq 10X` becomes an underscore, and
 * the fields are joined by `__` rather than `.`. The ontology pair is the only
 * part not in a column of its own, and it is the second dot-field of the id.
 *
 * Derived rather than copied from the table's `figwig` column because a rule
 * that holds is worth more than 1,063 literal paths: an exception then shows up
 * as an override instead of hiding among them. It was checked against a full
 * listing of the bucket - all 1,063 files match, with none missing and none
 * orphaned - and the builder re-checks every row against the column it was
 * derived from, so a corpus that changes its mind says so.
 */
function singleCellPath(row) {
  const pair = (row.track_id ?? "").split(".")[1] ?? "";
  const ontology = pair
    .split("-")
    .map((term) => term.replace(/^([A-Za-z]+)(\d+)$/, "$1-$2"))
    .join("_");
  const assay = (row.assay ?? "").replace(/ /g, "_");
  const name = [ontology, assay, row.suspension, row.pipeline, row.cell_set].join("__");
  return `${row.dataset}/${row.modality}/figwig/${name}.fw`;
}

/**
 * AlphaGenome 1's manifest, translated into catalog rows.
 *
 * Unlike the other two collections this one is not the corpus's own table: it
 * describes a reconstruction of AG1's published training arrays, rebuilt as
 * bigWigs, and its columns are AG1's rather than AG2's. The manifest is one
 * row per published object - the filenames were listed from the bucket rather
 * than reconstructed - so a row here is a file that exists. The translation is
 * mechanical, and four decisions in it are worth stating.
 *
 * **The id is ours, not AG1's.** AG1 names a file for its column index and a
 * slug of its ontology; the corpus names a track for its biosample and assay.
 * Neither belongs to the other, and the manifest's own README says the slug is
 * "readable but not joinable". So the id is built from `column`, AlphaGenome's
 * track index within the bundle, which is the unambiguous key back to the
 * public release. It also cannot collide with a corpus track id, which matters
 * because a shared link names tracks by id and a collision would silently
 * resolve to whichever row was indexed last.
 *
 * **The file path is stored, not derived.** AG1's filenames carry a slug that
 * no rule here reproduces, so every row is an override. That is the honest
 * shape: there is no rule to find an exception to.
 *
 * **The label is the corpus's where the corpus has one.** The manifest names a
 * biosample as Table 2 does - `T-cell` - where the corpus names the tissue too:
 * `blood T-cell`. Taking the manifest's text for every row would rename 101 of
 * the tracks already published here and introduce 80 names the corpus does not
 * use, so the two collections would stop meeting in a facet. `corpus_filename`
 * names the paired corpus track outright, so its label is used, and the
 * manifest's own `biosample_name` is the fallback where nothing pairs. That
 * fallback is sound in a way the filename slug was not: all 350 unpaired CAGE
 * names are already in the corpus's vocabulary, where un-slugging would have
 * made `3T3-L1` into `3T3 L1`.
 *
 * **Bundles are carried one at a time.** The manifest covers all six of AG1's,
 * 5,120 objects; this browser serves the three whose metadata it can present
 * honestly. The ChIP bundles are held back for a reason that is theirs rather
 * than ours: `bin_size` is 128 and `reconstruction` is
 * `phase_averaged_estimate`, about 256 bp of smoothing, so a track drawn
 * beside a 1 bp corpus track would misrepresent itself until the browser says
 * so. The rest are excluded by name and counted, not dropped quietly.
 */

/**
 * The bundles this browser carries, by the manifest's `bundle`.
 *
 * `assay_dir`, `assay_title` and `modality` all come from the manifest rather
 * than from a table here: `assay_dir` is already the corpus's modality
 * vocabulary (`cage`, `dnase`, `tf_chip`) and `assay_title` already its assay
 * vocabulary (`hCAGE`, `DNase-seq`), verified against all 738 corpus CAGE rows.
 * So adding a bundle is one entry, and nothing else.
 */
const AG1_BUNDLES = new Set(["DNASE", "ATAC", "CAGE"]);

/** Why a row is here but not offered, keyed by the bundle it belongs to. */
const AG1_BUNDLE_HELD_BACK = {
  CHIP_HISTONE: "ag1_chip_128bp_estimate",
  CHIP_TF: "ag1_chip_128bp_estimate",
  RNA_SEQ: "ag1_bundle_not_yet_added",
};

/** The corpus track id inside a `corpus_filename`, or "" where there is none. */
function ag1PairedTrackId(corpusFilename) {
  const file = (corpusFilename ?? "").split("/").pop() ?? "";
  return file.replace(/\.(bw|fw)$/, "");
}

/**
 * Whether AG1's ontology term is consistent with the corpus's condition.
 *
 * A corpus `condition` is a `_`-joined set of terms and AG1's is a single one:
 * `UBERON:0000178_CL:0000767` against `CL:0000767`. So consistency is
 * containment rather than equality, which still catches a pairing that names a
 * different cell type while letting the coarser spelling through. The
 * manifest's own matching refuses to reduce a composite to one of its terms,
 * which is why 350 of the 734 CAGE rows pair with nothing rather than wrongly.
 */
function ag1OntologyAgrees(ontology, condition) {
  if (ontology === "" || condition === "") return true;
  const corpusTerms = new Set(condition.split("_"));
  return ontology.split("_").every((term) => corpusTerms.has(term));
}

/**
 * The strand an AG1 filename ends in, written as the manifest writes it.
 *
 * Checked against the manifest's own `strand` rather than trusted from either
 * side alone. The corpus carries 38 tracks whose bigWig strands were swapped,
 * and CAGE is the first AG1 bundle where that class of fault is possible at
 * all; a name and a column that disagree is the cheapest sign of it. The plus
 * and minus files were also read at the GAPDH and ACTB promoters before this
 * was written, and carry the signal their names claim.
 */
const AG1_STRANDS = { plus: "+", minus: "-", unstranded: "." };

function ag1Rows(path, corpusByTrackId, mismatches) {
  return parseTsv(readFileSync(path, "utf8")).map((row) => {
    const file = row.ag1_filename;
    const held = AG1_BUNDLE_HELD_BACK[row.bundle];
    if (!AG1_BUNDLES.has(row.bundle)) {
      if (held === undefined) {
        throw new Error(`AG1 manifest has an unknown bundle "${row.bundle}" at ${file}`);
      }
      return { collection: "ag1", ag1_exclude: held };
    }
    // The id is built from the manifest's column and the file is taken from
    // its own cell, so a manifest numbering its rows differently from the
    // files it lists would quietly give a track somebody else's signal. Both
    // state the column, and the name states the strand; they are made to agree.
    const named = /_col(\d+)_/.exec(file)?.[1];
    if (named === undefined || Number(named) !== Number(row.column)) {
      throw new Error(`AG1 row ${row.column} lists "${file}", named for another column`);
    }
    const namedStrand = AG1_STRANDS[file.replace(/\.bw$/, "").split("_").pop() ?? ""];
    if (namedStrand === undefined || namedStrand !== row.strand) {
      throw new Error(`AG1 file "${file}" is not named for strand "${row.strand}"`);
    }
    const paired = corpusByTrackId.get(ag1PairedTrackId(row.corpus_filename));
    if (paired !== undefined) {
      if (!ag1OntologyAgrees(row.ontology_curie, paired.condition)) {
        mismatches.push(`${file}: AG1 ${row.ontology_curie} vs corpus ${paired.condition}`);
      } else if (paired.assay !== row.assay_title || paired.strand !== row.strand) {
        mismatches.push(
          `${file}: AG1 ${row.assay_title} ${row.strand} vs corpus ${paired.assay} ${paired.strand}`,
        );
      }
    }
    return {
      collection: "ag1",
      track_id: `ag1.${row.organism}.${row.assay_dir}.col${String(row.column).padStart(4, "0")}`,
      organism: row.organism,
      modality: row.assay_dir,
      assay: row.assay_title,
      biosample_name: paired?.biosample_name || row.biosample_name,
      condition: row.ontology_curie,
      // Taken verbatim, including the blank AG1 writes for CAGE. Filling it in
      // from the pair would make 384 of the 734 answer an endedness filter and
      // 350 indistinguishable ones vanish from it, which reads as a bug rather
      // than as the absence of a recorded fact.
      endedness: row.endedness,
      strand: row.strand,
      dataset: "alphagenome1",
      pipeline: "alphagenome",
      layer: "",
      nonzero_bases: "",
      // Relative to the organism's directory, like every other collection: the
      // bundle is `tracks/<genome>/<assay_dir>/<file>` and the genome directory
      // is added by `trackPath`.
      ag1_file: `${row.assay_dir}/${file}`,
    };
  });
}

/** A methylation layer this project derived, which AG2 has no counterpart for. */
function isDerivedMethylationLayer(row) {
  return (
    row.modality === "methylation" &&
    (row.layer === "fraction" || row.layer === "depth") &&
    /\bderived\b/.test(row.flags ?? "")
  );
}

/** Where each organism's tracks live under `<prefix>/tracks/`. */
const ASSEMBLY_DIRECTORIES = { human: "human_GRCh38", mouse: "mouse_mm10" };

/** Assembly each organism's coordinates are in, for the browser store. */
const ASSEMBLIES = { human: "GRCh38", mouse: "mm10" };

/**
 * Splits a TSV, honouring neither quotes nor escapes because these tables use
 * neither: a field holding a tab would have broken the writer that made them.
 */
function parseTsv(text) {
  const lines = text.split("\n").filter((line) => line.length > 0);
  const header = lines[0].split("\t");
  return lines.slice(1).map((line) => {
    const cells = line.split("\t");
    /** @type {Record<string, string>} */
    const row = {};
    for (let i = 0; i < header.length; i += 1) row[header[i]] = cells[i] ?? "";
    return row;
  });
}

/** Every `.tsv` under a path, which may be one file or a directory of them. */
function tablesAt(input) {
  // The bulk corpus used to publish a tracks.tsv per dataset and now publishes
  // one manifest for all of them; the single-cell corpus still publishes one
  // per dataset. Both shapes are accepted, and the rows are the same either way.
  const isDirectory = statSync(input).isDirectory();
  const files = isDirectory
    ? readdirSync(input)
        .filter((name) => name.endsWith(".tsv"))
        .sort()
    : [basename(input)];
  if (files.length === 0) throw new Error(`No .tsv files in ${input}`);
  const base = isDirectory ? input : dirname(input);
  return files.map((file) => ({ file, path: join(base, file) }));
}

function build(input, scInput, ag1Input) {
  /** @type {Record<string, string>[]} */
  const rows = [];
  const sources = [];
  let excluded = 0;
  /** @type {Record<string, number>} */
  const excludedReasons = {};
  /** Where AG1's ontology disagrees with the corpus track it was paired to. */
  const ag1Mismatches = [];
  const inputs = [
    { collection: "bulk", input },
    ...(scInput === undefined ? [] : [{ collection: "sc", input: scInput }]),
    ...(ag1Input === undefined ? [] : [{ collection: "ag1", input: ag1Input }]),
  ];
  for (const { collection, input: path } of inputs) {
    for (const table of tablesAt(path)) {
      const parsed =
        collection === "ag1"
          ? // Bulk is read first, so its rows are already here to pair against.
            ag1Rows(table.path, new Map(rows.map((r) => [r.track_id, r])), ag1Mismatches)
          : parseTsv(readFileSync(table.path, "utf8"));
      // Which table a row came from is not in the table, and everything
      // downstream - the path rule, the origin, the facet - turns on it.
      for (const row of parsed) row.collection = collection;
      const kept = parsed.filter((row) => {
        const reason = excludeReason(row);
        if (reason === undefined) return true;
        excluded += 1;
        excludedReasons[reason] = (excludedReasons[reason] ?? 0) + 1;
        return false;
      });
      sources.push({
        file: `${collection}/${basename(table.file)}`,
        rows: kept.length,
        excluded: parsed.length - kept.length,
      });
      rows.push(...kept);
    }
  }
  // Single-cell tables list every modality they hold, but only ATAC has figwig
  // files today - the RNA rows carry an h5ad and an empty `figwig`. A row with
  // no file is not a track this browser can open, so it is left out here rather
  // than offered as a selection that renders nothing.
  const withoutFiles = rows.filter((row) => row.collection === "sc" && !row.figwig).length;
  if (withoutFiles > 0) {
    excluded += withoutFiles;
    excludedReasons["single-cell row with no figwig file (RNA is h5ad only)"] = withoutFiles;
  }
  const withFiles = rows.filter((row) => row.collection !== "sc" || row.figwig);
  rows.length = 0;
  rows.push(...withFiles);
  // 298 single-cell rows have no `biosample_name` - every row the corpus marks
  // `in_table2 = False`, which is where AG2's readable label comes from. Their
  // `condition` still holds the ontology pair the label would have named, so it
  // stands in: one facet value per cell type beats 298 tracks sharing a blank,
  // and the picker's free-text search reaches an ontology id. It is the corpus's
  // own identifier rather than a friendlier invention, because what the pair
  // means is recorded in the ontology and not in anything this app can see.
  for (const row of rows) {
    if (!row.biosample_name) row.biosample_name = row.condition ?? "";
    row.integrity = integrityOf(row);
  }
  rows.sort((a, b) => (a.track_id < b.track_id ? -1 : a.track_id > b.track_id ? 1 : 0));

  // Dictionary-encode the facets. Values repeat heavily - 14,000 tracks share
  // 8 modalities and 820 assays - so the columns become small integer arrays.
  /** @type {Record<string, string[]>} */
  const dictionaries = {};
  /** @type {Record<string, number[]>} */
  const columns = {};
  for (const [name, source] of FACETS) {
    /** @type {Map<string, number>} */
    const index = new Map();
    const values = [];
    const column = Array.from({ length: rows.length });
    for (let i = 0; i < rows.length; i += 1) {
      const value = rows[i][source] ?? "";
      let code = index.get(value);
      if (code === undefined) {
        code = values.length;
        index.set(value, code);
        values.push(value);
      }
      column[i] = code;
    }
    dictionaries[name] = values;
    columns[name] = column;
  }

  // A track's file is `<modality>/<track_id>.fw` for all but a handful of
  // methylation tracks, whose files carry a `.total` suffix the id does not.
  // Those are listed rather than special-cased, so a future exception shows up
  // in the catalog instead of resolving to a URL that 404s.
  //
  // Those same methylation rows have a second file: `.total` holds the reads
  // covering each base and `.methylated` how many were methylated, so a beta
  // value needs both. The companion is carried here because nothing else names
  // it - the corpus holds 192 `.methylated.fw` objects that no row's `figwig`
  // column points at, and a catalog that dropped them would make them
  // unreachable without any error to notice.
  /** @type {Record<string, string>} */
  const fileOverrides = {};
  /** @type {Record<string, string>} */
  const companions = {};
  const trackIds = Array.from({ length: rows.length });
  const hasBigWig = Array.from({ length: rows.length });
  // 0 where the table does not say. Only ChIP carries a bin size today, and
  // only its `1bp` layer is per-base: the unlabelled layer is 128 bp bins,
  // which is the opposite of what an unlabelled track looks like it is.
  const binSize = Array.from({ length: rows.length });
  const nonzeroBases = Array.from({ length: rows.length });
  // How many cells went into a pseudobulk, 0 for bulk tracks, which are not
  // pseudobulks. It is carried because it is what says whether to believe a
  // track: these range from 10 cells to 60,140, and a track built from 10 is
  // mostly noise that looks exactly like signal.
  const nCells = Array.from({ length: rows.length });
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    trackIds[i] = row.track_id;
    hasBigWig[i] = row.bigwig ? 1 : 0;
    nonzeroBases[i] = Number(row.nonzero_bases || 0) || 0;
    binSize[i] = Number(row.bin_size || 0) || 0;
    nCells[i] = Number(row.n_cells || 0) || 0;
    if (row.collection === "ag1") {
      fileOverrides[String(i)] = row.ag1_file;
      // The file is a bigWig, and it is the only copy: AG1 publishes no figwig.
      hasBigWig[i] = 1;
      continue;
    }
    if (row.collection === "sc") {
      // The table's path is relative to its dataset directory; the catalog
      // stores paths relative to the collection root, which is one level up.
      const figwig = singleCellPath(row);
      const stated = `${row.dataset}/${row.figwig}`;
      if (figwig !== stated) fileOverrides[String(i)] = stated;
      continue;
    }
    const figwig = relativePath(row.figwig, row.organism);
    const expected = `${row.modality}/${row.track_id}.fw`;
    if (figwig !== expected) fileOverrides[String(i)] = figwig;
    const companion = relativePath(row.bigwig_methylated_figwig, row.organism);
    if (companion !== "") companions[String(i)] = companion;
  }

  const catalog = {
    version: 1,
    generatedAt: new Date().toISOString().slice(0, 19) + "Z",
    source: {
      bucket: "lm-seoul-ag2-corpus",
      prefix: "bulk/v1.0",
      tables: sources,
    },
    // Each collection is served by its own CloudFront behaviour, because they
    // are different prefixes of the bucket and one origin path cannot cover
    // both. `prefix` is the key prefix a path is relative to; the app maps the
    // collection to the origin it reads from.
    collections: {
      bulk: { prefix: "bulk/v1.0/tracks", label: "Bulk", format: "figwig" },
      ...(scInput === undefined
        ? {}
        : { sc: { prefix: "sc/v0", label: "Single-cell pseudobulk", format: "figwig" } }),
      ...(ag1Input === undefined
        ? {}
        : {
            ag1: {
              prefix: "ag1/v1/tracks",
              label: "AlphaGenome 1",
              // bigWig, not figwig: this collection is a reconstruction of
              // AG1's published arrays and was written as bigWigs. The app
              // reads `format` to choose the track module, so a collection
              // that got this wrong would render nothing and report no error.
              format: "bigwig",
            },
          }),
    },
    excluded: { tracks: excluded, reasons: excludedReasons },
    assemblyDirectories: ASSEMBLY_DIRECTORIES,
    assemblies: ASSEMBLIES,
    count: rows.length,
    dictionaries,
    columns: { ...columns, trackId: trackIds, hasBigWig, nonzeroBases, binSize, nCells },
    fileOverrides,
    companions,
  };
  return { catalog, rows, excluded, excludedReasons, ag1Mismatches };
}

const [, , inputDirectory = "tools/tracks-tsv", ...rest] = process.argv;
const outIndex = rest.indexOf("-o");
const outPath = outIndex === -1 ? "public/catalog.json" : rest[outIndex + 1];
const scIndex = rest.indexOf("--sc");
const scInput = scIndex === -1 ? undefined : rest[scIndex + 1];
const ag1Index = rest.indexOf("--ag1");
const ag1Input = ag1Index === -1 ? undefined : rest[ag1Index + 1];

const { catalog, rows, excluded, excludedReasons, ag1Mismatches } = build(
  inputDirectory,
  scInput,
  ag1Input,
);
const json = JSON.stringify(catalog);
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, json);

const gzipped = gzipSync(Buffer.from(json), { level: 9 }).byteLength;
const digest = createHash("sha256").update(json).digest("hex").slice(0, 12);
process.stdout.write(
  `${outPath}: ${rows.length.toLocaleString()} tracks, ` +
    `${(json.length / 1024).toFixed(0)} KB raw, ${(gzipped / 1024).toFixed(0)} KB gzipped, ` +
    `sha256:${digest}\n`,
);
process.stdout.write(
  `  ${"excluded".padEnd(10)} ${String(excluded).padStart(5)} tracks outside the fixed reproduction\n`,
);
for (const [reason, n] of Object.entries(excludedReasons)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 6)) {
  process.stdout.write(`  ${"".padEnd(10)} ${String(n).padStart(5)} ${reason}\n`);
}
for (const [name, values] of Object.entries(catalog.dictionaries)) {
  process.stdout.write(`  ${name.padEnd(10)} ${String(values.length).padStart(5)} distinct\n`);
}
for (const [name, label] of [
  ["bulk", "bulk corpus"],
  ["sc", "single-cell pseudobulk"],
  ["ag1", "AlphaGenome 1 reconstruction"],
]) {
  const n = rows.filter((row) => row.collection === name).length;
  if (n > 0) {
    process.stdout.write(
      `  ${name.padEnd(10)} ${String(n).padStart(5)} tracks from the ${label}\n`,
    );
  }
}
if (ag1Mismatches.length > 0) {
  process.stdout.write(
    `  ${"ag1".padEnd(10)} ${String(ag1Mismatches.length).padStart(5)} rows whose ontology disagrees with the corpus track they pair with\n`,
  );
  for (const line of ag1Mismatches.slice(0, 5)) {
    process.stdout.write(`  ${"".padEnd(10)}       ${line}\n`);
  }
}
const flagged = rows.filter((row) => row.integrity !== "ok").length;
process.stdout.write(
  `  ${"flagged".padEnd(10)} ${String(flagged).padStart(5)} tracks kept despite a known fault, to show it\n`,
);
process.stdout.write(
  `  ${"overrides".padEnd(10)} ${String(Object.keys(catalog.fileOverrides).length).padStart(5)} file paths not derivable from the id\n`,
);
process.stdout.write(
  `  ${"companions".padEnd(10)} ${String(Object.keys(catalog.companions).length).padStart(5)} tracks with a second file (methylated counts)\n`,
);
