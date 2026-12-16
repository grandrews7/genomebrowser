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
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from "node:fs";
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
  if ((row.keep_for_fixed_reproduction ?? "").trim() === "Y") return undefined;
  if (isDerivedMethylationLayer(row)) return undefined;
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

function build(input) {
  // The corpus used to publish a tracks.tsv per dataset and now publishes one
  // manifest for all of them. Both are accepted: the manifest is a file, the
  // old layout a directory, and the rows are the same either way.
  const isDirectory = statSync(input).isDirectory();
  const files = isDirectory
    ? readdirSync(input)
        .filter((name) => name.endsWith(".tsv"))
        .sort()
    : [basename(input)];
  const base = isDirectory ? input : dirname(input);
  if (files.length === 0) throw new Error(`No .tsv files in ${input}`);

  /** @type {Record<string, string>[]} */
  const rows = [];
  const sources = [];
  let excluded = 0;
  /** @type {Record<string, number>} */
  const excludedReasons = {};
  for (const file of files) {
    const parsed = parseTsv(readFileSync(join(base, file), "utf8"));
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
  // 0 where the table does not say. Only ChIP carries a bin size today, and
  // only its `1bp` layer is per-base: the unlabelled layer is 128 bp bins,
  // which is the opposite of what an unlabelled track looks like it is.
  const binSize = Array.from({ length: rows.length });
  const nonzeroBases = Array.from({ length: rows.length });
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    trackIds[i] = row.track_id;
    hasBigWig[i] = row.bigwig ? 1 : 0;
    nonzeroBases[i] = Number(row.nonzero_bases || 0) || 0;
    binSize[i] = Number(row.bin_size || 0) || 0;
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
    excluded: { tracks: excluded, reasons: excludedReasons },
    assemblyDirectories: ASSEMBLY_DIRECTORIES,
    assemblies: ASSEMBLIES,
    count: rows.length,
    dictionaries,
    columns: { ...columns, trackId: trackIds, hasBigWig, nonzeroBases, binSize },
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
process.stdout.write(
  `  ${"overrides".padEnd(10)} ${String(Object.keys(catalog.fileOverrides).length).padStart(5)} file paths not derivable from the id\n`,
);
process.stdout.write(
  `  ${"companions".padEnd(10)} ${String(Object.keys(catalog.companions).length).padStart(5)} tracks with a second file (methylated counts)\n`,
);
