/**
 * Builds the track catalog the picker loads: one compact file describing every
 * track in the corpus, from the per-dataset `tracks.tsv` tables in the bucket.
 *
 * The app never reads a figwig header to find out what a track is. Opening
 * 14,000 files to populate a picker would cost a request each; the catalog
 * answers "what is there" in one request, and only the tracks a user actually
 * selects are ever opened.
 *
 * Usage:
 *   aws s3 cp --recursive --exclude '*' --include '*tracks.tsv' \
 *     s3://lm-seoul-ag2-corpus/bulk/v1.0/datasets/ tools/tracks-tsv/
 *   node tools/build-catalog.mjs tools/tracks-tsv -o public/catalog.json
 *
 * The output is gitignored along with the rest of `public/`: it is data, built
 * from the bucket and served beside it, not part of the bundle.
 */
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Columns copied to the catalog as dictionary-encoded facets. */
const FACETS = /** @type {const} */ ([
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
]);

/**
 * Tracks left out because the corpus says they are not what they claim to be.
 *
 * `keep_for_fixed_reproduction` is tempting as the filter and is the wrong
 * question. It answers "does this row belong in the fixed reproduction of
 * AG2", and 1,132 rows are `N` for reasons that are mostly not faults:
 *
 *   456  aligner_differs            - real data, built with another aligner
 *   384  derived;no_ag2_channel     - the methylation fraction and depth
 *                                     layers, added here and absent from AG2
 *   102  recount3_alignment;...     - real data from another alignment
 *    38  bigwig_strand_swapped      - a plus-strand signal filed under minus
 *    17  ag_assay_label_wrong       - the assay name is not the assay
 *
 * Filtering on the column drops all of them, which removes every methylation
 * fraction and depth track - the layer you actually read methylation from.
 * What a browser needs excluded is the much smaller set whose labels lie,
 * because a mislabelled track is indistinguishable from a surprising result:
 * one swapped pair is what made HepG2 minus-strand RNA-seq cover HNF1A, a
 * plus-strand gene.
 *
 * So the rule is about the stated fault, not the column. Tracks that merely
 * differ from AG2 in provenance stay: they are real measurements, and which
 * aligner produced them is not something a browser should adjudicate.
 */
const MISLABELLED = [
  // The file is the other strand.
  /bigwig_strand_swapped/,
  // The assay named is not the assay performed.
  /ag_assay_label_wrong/,
  /library_assay_mismatch/,
];

/**
 * Whether a row should be left out of the catalog, and why.
 *
 * Only the stated fault counts. `identical_to` is deliberately not a reason:
 * the flag is symmetric - both rows of a duplicate pair name each other - so
 * excluding on it drops both and loses the data. Two names for one file is
 * what that flag means, and both names are true.
 */
function excludeReason(row) {
  const deviations = (row.deviations_from_ag ?? "").trim();
  for (const pattern of MISLABELLED) if (pattern.test(deviations)) return deviations;
  return undefined;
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

function build(inputDirectory) {
  const files = readdirSync(inputDirectory)
    .filter((name) => name.endsWith(".tsv"))
    .sort();
  if (files.length === 0) throw new Error(`No .tsv files in ${inputDirectory}`);

  /** @type {Record<string, string>[]} */
  const rows = [];
  const sources = [];
  let excluded = 0;
  /** @type {Record<string, number>} */
  const excludedReasons = {};
  for (const file of files) {
    const parsed = parseTsv(readFileSync(join(inputDirectory, file), "utf8"));
    const kept = parsed.filter((row) => {
      const reason = excludeReason(row);
      if (reason === undefined) return true;
      excluded += 1;
      excludedReasons[reason] = (excludedReasons[reason] ?? 0) + 1;
      return false;
    });
    sources.push({
      file: basename(file),
      rows: kept.length,
      excluded: parsed.length - kept.length,
    });
    rows.push(...kept);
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
  const nonzeroBases = Array.from({ length: rows.length });
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    trackIds[i] = row.track_id;
    hasBigWig[i] = row.bigwig ? 1 : 0;
    nonzeroBases[i] = Number(row.nonzero_bases || 0) || 0;
    const expected = `${row.modality}/${row.track_id}.fw`;
    if (row.figwig !== expected) fileOverrides[String(i)] = row.figwig;
    const companion = row.bigwig_methylated_figwig ?? "";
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
    excluded: { tracks: excluded, reasons: excludedReasons },
    assemblyDirectories: ASSEMBLY_DIRECTORIES,
    assemblies: ASSEMBLIES,
    count: rows.length,
    dictionaries,
    columns: { ...columns, trackId: trackIds, hasBigWig, nonzeroBases },
    fileOverrides,
    companions,
  };
  return { catalog, rows, excluded, excludedReasons };
}

const [, , inputDirectory = "tools/tracks-tsv", ...rest] = process.argv;
const outIndex = rest.indexOf("-o");
const outPath = outIndex === -1 ? "public/catalog.json" : rest[outIndex + 1];

const { catalog, rows, excluded, excludedReasons } = build(inputDirectory);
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
  `  ${"excluded".padEnd(10)} ${String(excluded).padStart(5)} tracks whose labels the corpus contradicts\n`,
);
for (const [reason, n] of Object.entries(excludedReasons)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 6)) {
  process.stdout.write(`  ${"".padEnd(10)} ${String(n).padStart(5)} ${reason}\n`);
}
for (const [name, values] of Object.entries(catalog.dictionaries)) {
  process.stdout.write(`  ${name.padEnd(10)} ${String(values.length).padStart(5)} distinct\n`);
}
process.stdout.write(
  `  ${"overrides".padEnd(10)} ${String(Object.keys(catalog.fileOverrides).length).padStart(5)} file paths not derivable from the id\n`,
);
process.stdout.write(
  `  ${"companions".padEnd(10)} ${String(Object.keys(catalog.companions).length).padStart(5)} tracks with a second file (methylated counts)\n`,
);
