/**
 * ============================================================
 *  THIS IS THE ONLY FILE YOU NEED TO EDIT.
 * ============================================================
 *
 * Where the corpus is served from, and which part of it this deployment shows.
 *
 * Unlike the template this app was cut from, the tracks are not listed here:
 * there are about 14,000 of them and they are chosen at runtime from the
 * catalog. What is configured here is the corpus itself.
 */
import { hg38, mm10, type AssemblyDefinition } from "@weng-lab/genomebrowser";

/**
 * Public origin serving `<bucket>/bulk/v1.0/tracks`.
 *
 * The bucket is private and in ap-northeast-2, so this is expected to be a
 * CloudFront distribution in front of it rather than the bucket itself. Two
 * things are not optional, and both fail quietly rather than loudly: HTTP range
 * requests, which every format here depends on, and CORS exposing
 * `Content-Range` and `Accept-Ranges`. A missing one renders empty tracks.
 *
 * During development, files copied into ./public are served from the dev server
 * at "/", which sidesteps CORS entirely.
 */
export const CORPUS_BASE = import.meta.env.VITE_CORPUS_BASE ?? "";

/**
 * Public origin serving `<bucket>/sc/v0`, the single-cell pseudobulk tracks.
 *
 * A second origin because the two collections are different prefixes of the
 * bucket and one CloudFront origin path cannot cover both. The two are not
 * shaped alike, though, and the difference is easy to get backwards:
 * CloudFront appends the whole request URI to an origin path rather than
 * stripping the matched pattern, so `/tracks/*` works against an origin path
 * of `/bulk/v1.0` only because `tracks/` is a real directory there. Nothing
 * under `sc/v0/` is called `sc`, so that origin takes no origin path and this
 * base carries the prefix instead - `/sc/v0`, not `/sc`. Set it to `/sc` and
 * every track 403s, because CloudFront asks S3 for `sc/v0/sc/...`.
 *
 * Everything true of `CORPUS_BASE` is true here - range requests, no
 * compression, the same gate.
 *
 * Left unset while `VITE_CORPUS_BASE` is set, single-cell tracks are left out
 * of the catalog's reach and selecting one is an error rather than an empty
 * track, which is the one failure mode worth being loud about.
 */
export const SC_CORPUS_BASE = import.meta.env.VITE_SC_CORPUS_BASE ?? "";

/**
 * Public origin serving `<bucket>/ag1/v1/tracks`, the AlphaGenome 1 tracks.
 *
 * A third collection, and a third origin for the same reason as the second:
 * one CloudFront origin path cannot cover three prefixes. Shaped like the
 * single-cell one - the origin takes no origin path and this base carries the
 * whole prefix - because nothing under `ag1/v1/tracks/` is called `ag1`.
 *
 * These are bigWigs rather than figwigs, which the catalog records on the
 * collection; everything else is the same, range requests and CORS included.
 *
 * Left unset, AlphaGenome 1 tracks are unreachable and selecting one is an
 * error rather than an empty track.
 */
export const AG1_CORPUS_BASE = import.meta.env.VITE_AG1_CORPUS_BASE ?? "";

/** The catalog built by `pnpm catalog`, served beside the corpus or from ./public. */
export const CATALOG_URL = import.meta.env.VITE_CATALOG_URL ?? "/catalog.json";

/**
 * Which organism's tracks this deployment shows.
 *
 * One deployment shows one organism because the browser store binds its
 * assembly at creation and normalises every region against it. Showing the
 * mouse tracks means a second deployment, or a second store; it does not mean
 * adding mouse tracks to this picker, which would reinterpret coordinates
 * rather than fail.
 */
export type Organism = "human" | "mouse";
export const ORGANISM: Organism = "human";

export const ASSEMBLIES: Record<Organism, AssemblyDefinition> = {
  human: hg38,
  mouse: mm10,
};

/**
 * ENCODE candidate cis-regulatory elements, as SCREEN serves them.
 *
 * Keyed by the assembly name the files use, which is not the browser's
 * assembly id: human cCREs are `GRCh38-cCREs.DCC.bigBed` while the store's
 * assembly is `hg38`. Set an entry to undefined to leave the track out.
 */
export const CCRE_TRACK_URLS: Record<Organism, string | undefined> = {
  human: "https://downloads.wenglab.org/GRCh38-cCREs.DCC.bigBed",
  mouse: "https://downloads.wenglab.org/mm10-cCREs.DCC.bigBed",
};

export const CCRE_TRACK_HEIGHT = 20;

/**
 * How SCREEN names each assembly in its own URLs, so a cCRE can link to it.
 *
 * Clicking a cCRE opens `screen.wenglab.org/<assembly>/ccre/<accession>`, and
 * the assembly in that path is SCREEN's name for the genome, not the browser's:
 * the human entry is `GRCh38` where the store's assembly id is `hg38`. Set an
 * entry to undefined to leave cCREs unlinked while still drawing them.
 */
export const CCRE_SCREEN_ASSEMBLIES: Record<Organism, string | undefined> = {
  human: "GRCh38",
  mouse: "mm10",
};

/**
 * Zoonomia 241-way mammalian phyloP, drawn as a dynseq track.
 *
 * Per-base conservation from the Cactus 241-way alignment, served by UCSC over
 * HTTPS range requests. The file is 9.6 GB and is never read whole: bigWig zoom
 * levels answer a wide view and only the visible bases are read up close.
 *
 * It is hosted elsewhere, so unlike the corpus it is a cross-origin read.
 * hgdownload allows any origin and accepts a Range header, and while it does
 * not expose `Content-Range`, the reader handles that - it requires a 206 and
 * an exact body length instead. Set an entry to undefined to leave the track
 * out.
 *
 * Mouse has no entry because the 241-way alignment is referenced to hg38; the
 * mouse equivalent is a different alignment with a different score scale, and
 * calling it the same thing in the same browser would be misleading.
 */
export const PHYLOP_TRACK_URLS: Record<Organism, string | undefined> = {
  human: "https://hgdownload.soe.ucsc.edu/goldenPath/hg38/cactus241way/cactus241way.phyloP.bw",
  mouse: undefined,
};

export const PHYLOP_TRACK_HEIGHT = 80;

/**
 * Reference sequence, which dynseq needs to draw letters.
 *
 * Only read once the view is small enough to show individual bases, so a wide
 * view never touches it.
 */
export const TWO_BIT_URLS: Record<Organism, string | undefined> = {
  human: "https://hgdownload.soe.ucsc.edu/goldenPath/hg38/bigZips/hg38.2bit",
  mouse: "https://hgdownload.soe.ucsc.edu/goldenPath/mm10/bigZips/mm10.2bit",
};

/** Opening view. Format: "chr:start-end". */
export const INITIAL_REGION = "chr12:6534517-6538374";

/**
 * How many tracks may be selected at once.
 *
 * Each selected track is a separate file, so a view costs one request per track
 * and the first read of each costs its index - several hundred kilobytes on a
 * mammalian genome. The cap is about keeping a click from queueing hundreds of
 * requests, not about what the browser can draw.
 */
export const MAX_SELECTED_TRACKS = 40;

/** Height in pixels given to each selected signal track. */
export const TRACK_HEIGHT = 50;

/**
 * Endpoint resolving a gene symbol typed into the region box.
 *
 * UCSC's search API, which answers for the same assembly ids and `chr`-prefixed
 * coordinates this app uses. It is a third-party network call made only when
 * the box does not parse as coordinates; set it to undefined to take
 * coordinates only.
 */
export const SYMBOL_SEARCH_URL: string | undefined = "https://api.genome.ucsc.edu/search";

export const SHOW_GENE_TRACK = true;
/** Release from the packaged GENCODE catalog, which covers hg38 and mm10. */
export const GENCODE_RELEASE = "47";
export const GENE_TRACK_HEIGHT = 180;
