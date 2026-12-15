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
