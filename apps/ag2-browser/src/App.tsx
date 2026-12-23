import {
  GenomeBrowser,
  createBrowserStore,
  createTrackStore,
  parseRegion,
  type GenomicRegion,
} from "@weng-lab/genomebrowser";
import { bigWigModule } from "@weng-lab/genomebrowser-tracks/bigwig";
import type { CcreBigBedRow } from "@weng-lab/genomebrowser-tracks/ccre";
import { dynseqModule } from "@weng-lab/genomebrowser-tracks/dynseq";
import { figWigModule } from "@weng-lab/genomebrowser-tracks/figwig";
import {
  geneModule,
  getGeneDatasetsForAssembly,
  getGeneDatasetTitle,
} from "@weng-lab/genomebrowser-tracks/gene";
import { rulerModule } from "@weng-lab/genomebrowser-tracks/ruler";
import { useEffect, useRef, useState } from "react";
import { APP_TITLE, LOGO_ALT, LOGO_URL } from "./branding";
import { buildTracks } from "./catalog/tracks";
import { screenCcreModule } from "./ccre/module";
import { screenCcreUrl } from "./ccre/screen";
import { catalogTrack, trackIndexById } from "./catalog/catalog";
import { useCatalog } from "./catalog/useCatalog";
import { TrackPicker } from "./components/TrackPicker";
import { lookupSymbol, padRegion } from "./genes/lookup";
import { parseViewState, viewUrl } from "./urlState";
import {
  ASSEMBLIES,
  CATALOG_URL,
  CCRE_SCREEN_ASSEMBLIES,
  CCRE_TRACK_HEIGHT,
  CCRE_TRACK_URLS,
  PHYLOP_TRACK_HEIGHT,
  PHYLOP_TRACK_URLS,
  TWO_BIT_URLS,
  AG1_CORPUS_BASE,
  CORPUS_BASE,
  SC_CORPUS_BASE,
  GENCODE_RELEASE,
  GENE_TRACK_HEIGHT,
  INITIAL_REGION,
  MAX_SELECTED_TRACKS,
  ORGANISM,
  SHOW_GENE_TRACK,
  SYMBOL_SEARCH_URL,
  TRACK_HEIGHT,
} from "./config";

const MARGIN_WIDTH = 150;

/**
 * The corpus origin, resolved against the page.
 *
 * The reader refuses a relative URL rather than quietly turning a typo into a
 * same-origin request, so a configured base of "/" - which is what serving
 * files from ./public during development means - has to become absolute here.
 */
const absolute = (base: string) =>
  new URL(base === "" ? "/" : base, window.location.href).href.replace(/\/$/, "");

const corpusBase = absolute(CORPUS_BASE);

/**
 * Where each collection's files are served from.
 *
 * The two extra collections fall back to the bulk origin only when nothing is
 * configured for them, which is the development case: everything staged under
 * ./public and served from the page. In a deployment each is its own CloudFront
 * behaviour, named by `VITE_SC_CORPUS_BASE` and `VITE_AG1_CORPUS_BASE`.
 */
const corpusBases = {
  bulk: corpusBase,
  sc: absolute(SC_CORPUS_BASE === "" ? CORPUS_BASE : SC_CORPUS_BASE),
  ag1: absolute(AG1_CORPUS_BASE === "" ? CORPUS_BASE : AG1_CORPUS_BASE),
};

const assembly = ASSEMBLIES[ORGANISM];
if (assembly === undefined) {
  throw new Error(`config.ts sets ORGANISM to "${ORGANISM}", which has no assembly.`);
}

/**
 * Gene models from the packaged GENCODE catalog, which covers hg38 and mm10 -
 * both of the assemblies this corpus uses - so they need nothing hosted.
 */
const geneDataset = getGeneDatasetsForAssembly(assembly.id).find(
  (candidate) => candidate.release === GENCODE_RELEASE && candidate.variant === "comprehensive",
);
if (SHOW_GENE_TRACK && geneDataset === undefined) {
  const available = getGeneDatasetsForAssembly(assembly.id).map(getGeneDatasetTitle);
  throw new Error(
    `No GENCODE release "${GENCODE_RELEASE}" for ${assembly.id}. Available: ` +
      `${available.length > 0 ? available.join(", ") : "nothing for this assembly"}.`,
  );
}

const geneTrackOptions = SHOW_GENE_TRACK
  ? { release: GENCODE_RELEASE, height: GENE_TRACK_HEIGHT }
  : undefined;

const ccreTrackUrl = CCRE_TRACK_URLS[ORGANISM];
const screenAssembly = CCRE_SCREEN_ASSEMBLIES[ORGANISM];

/**
 * What clicking a cCRE does: open its SCREEN page in a new tab.
 *
 * A new tab rather than this one, because the browser holds a view the reader
 * built - a region, a selection of tracks - and navigating away from it to read
 * about one element would throw that away. `noopener` because the opened page
 * has no business reaching back into this one.
 *
 * The hover tooltip stays the way to read what the element *is*; this is for
 * the evidence behind the call, which is per-biosample and lives in SCREEN.
 */
const openInScreen = (ccre: CcreBigBedRow) => {
  if (screenAssembly === undefined) return;
  const url = screenCcreUrl(screenAssembly, ccre.name);
  if (url !== undefined) window.open(url, "_blank", "noopener,noreferrer");
};

const ccreTrackOptions =
  ccreTrackUrl === undefined
    ? undefined
    : { url: ccreTrackUrl, height: CCRE_TRACK_HEIGHT, onSelect: openInScreen };

// Both files are needed: the scores, and the reference sequence dynseq draws
// them on. Without the sequence the track would be a plain signal, which the
// bigwig module already does, so it is left out rather than degraded.
const phylopTrackUrl = PHYLOP_TRACK_URLS[ORGANISM];
const twoBitUrl = TWO_BIT_URLS[ORGANISM];
const phylopTrackOptions =
  phylopTrackUrl === undefined || twoBitUrl === undefined
    ? undefined
    : { url: phylopTrackUrl, twoBitUrl, height: PHYLOP_TRACK_HEIGHT };

/** The view the page was opened on, read once: later edits come from the app. */
const openedWith = parseViewState(window.location.search);

/**
 * The opening region, falling back when a shared link carries nonsense.
 *
 * A link is typed, truncated and pasted by hand, so a bad region has to open
 * the default view rather than stop the app from starting.
 */
function openingRegion(): GenomicRegion {
  if (openedWith.region !== undefined) {
    try {
      return parseRegion(openedWith.region);
    } catch {
      // falls through to the configured opening view
    }
  }
  return parseRegion(INITIAL_REGION);
}

/**
 * Stores are Zustand hooks and MUST be created once, outside of render.
 * Recreating them resets the region, the tracks and every in-flight request,
 * which is why selecting tracks goes through `setTracks`: the region a user is
 * looking at survives a change of selection.
 */
export const useBrowserStore = createBrowserStore({
  assembly,
  region: openingRegion(),
  marginWidth: MARGIN_WIDTH,
  trackWidth: 900,
});

/**
 * The registry covers bigwig as well as figwig: every corpus track has a bigWig
 * twin, and a deployment without a figwig-capable origin can point at those
 * instead without a second store.
 */
export const useTrackStore = createTrackStore({
  modules: [rulerModule, geneModule, screenCcreModule, dynseqModule, figWigModule, bigWigModule],
  tracks: [],
});

/**
 * Make pasted coordinates parseable. Papers, genome browsers and macOS
 * smart-dashes all produce en/em dashes and thin spaces the parser rejects.
 */
const normalizeInput = (value: string) =>
  value
    .replace(/[‐-―−﹘﹣－]/g, "-")
    .replace(/[\s  -​,_]/g, "")
    .replace(/\.\.+/g, "-")
    .trim();

/** A region for a link: plain digits, since separators only encode as %2C. */
function plainRegion(region: GenomicRegion) {
  return `${region.chromosome}:${region.start}-${region.end}`;
}

function formatRegion(region: GenomicRegion) {
  return `${region.chromosome}:${region.start.toLocaleString("en-US")}-${region.end.toLocaleString("en-US")}`;
}

export function App() {
  const containerRef = useRef<HTMLDivElement>(null);
  const region = useBrowserStore((state) => state.region);
  const setRegion = useBrowserStore((state) => state.setRegion);
  const zoom = useBrowserStore((state) => state.zoom);

  const catalog = useCatalog(CATALOG_URL);
  const [selected, setSelected] = useState<number[]>([]);
  const [draft, setDraft] = useState(() => formatRegion(openingRegion()));
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [searching, setSearching] = useState(false);
  const [sharedScale, setSharedScale] = useState(true);

  /**
   * Keeps the address bar showing the current view.
   *
   * `replaceState`, not `pushState`: a pan is not a page a person wants to go
   * back through, and the browser's own back button should leave the app.
   */
  useEffect(() => {
    if (catalog.status !== "ready") return;
    const tracks = selected.map((index) => catalogTrack(catalog.document, index).trackId);
    window.history.replaceState(
      null,
      "",
      viewUrl(window.location.href, { region: plainRegion(region), tracks }),
    );
  }, [catalog, region, selected]);

  // The browser never measures its own parent - we have to tell it the width.
  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const { marginWidth, setTrackWidth } = useBrowserStore.getState();
      setTrackWidth(Math.max(1, entry.contentRect.width - marginWidth));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  /**
   * Rebuilds the track list for a selection.
   *
   * Called from the handlers rather than an Effect on `selected`: the selection
   * is what the user changed, and the track list is the consequence, so doing
   * it here keeps the store and the state in step without a second render.
   *
   * Returns whether the store accepted the list, so a caller with something of
   * its own to report knows whether it would be writing over a real error.
   */
  const applySelection = (next: number[], scale: boolean = sharedScale) => {
    setSelected(next);
    if (catalog.status !== "ready") return true;
    const tracks = buildTracks(
      catalog.document,
      next,
      {
        bases: corpusBases,
        height: TRACK_HEIGHT,
        geneTrack: geneTrackOptions,
        ccreTrack: ccreTrackOptions,
        phylopTrack: phylopTrackOptions,
        sharedScale: scale,
      },
      geneDataset?.url,
    );
    const result = useTrackStore.getState().setTracks(tracks);
    setError(result.ok ? null : result.error);
    return result.ok;
  };

  /**
   * Sets the track list once the catalog can resolve ids.
   *
   * Runs when the catalog arrives rather than on mount, because ids mean
   * nothing until it is loaded, and runs even when no link named a track: with
   * an empty selection it still establishes the ruler, the gene models and the
   * cCREs, so the opening view has coordinates on it rather than nothing at
   * all. A track the catalog no longer holds is dropped and reported: a link
   * that half-works should say which half.
   */
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || catalog.status !== "ready") return;
    applied.current = true;
    const rows: number[] = [];
    const missing: string[] = [];
    for (const trackId of openedWith.tracks) {
      const row = trackIndexById(catalog.document, trackId);
      if (row === undefined) missing.push(trackId);
      else rows.push(row);
    }
    // After applying, not before: applySelection reports the store's verdict
    // through the same error line, so setting this first only to have it
    // cleared a line later is how a half-working link came to say nothing at
    // all. A real store error still wins - it is about the tracks that did
    // load, which is the more urgent of the two.
    const accepted = applySelection(rows.slice(0, MAX_SELECTED_TRACKS));
    if (accepted && missing.length > 0) {
      setError(
        `${missing.length} track${missing.length === 1 ? "" : "s"} in this link ${
          missing.length === 1 ? "is" : "are"
        } not in the catalog, and ${missing.length === 1 ? "was" : "were"} left out: ` +
          `${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ", …" : ""}. ` +
          `The catalog holds the corpus's fixed reproduction, which leaves out tracks ` +
          `superseded or known not to be what they claim - a swapped strand, say.`,
      );
    }
  }, [catalog, applySelection]);

  const toggleTrack = (index: number) => {
    applySelection(
      selected.includes(index)
        ? selected.filter((entry) => entry !== index)
        : [...selected, index].slice(0, MAX_SELECTED_TRACKS),
    );
  };

  const addTracks = (indices: readonly number[]) => {
    applySelection([...selected, ...indices].slice(0, MAX_SELECTED_TRACKS));
  };

  /**
   * Takes coordinates, or a gene symbol when the input is not coordinates.
   *
   * Coordinates are tried first and resolve without a network call, so the
   * common case stays local; a symbol costs one request to the search endpoint
   * and is reported by name so it is obvious what the view jumped to.
   */
  const go = async () => {
    const text = draft.trim();
    if (text === "") return;
    let parsed: GenomicRegion | undefined;
    try {
      parsed = parseRegion(normalizeInput(text));
    } catch {
      parsed = undefined;
    }
    if (parsed !== undefined) {
      const result = setRegion(parsed);
      setError(result.ok ? null : result.error);
      if (result.ok) setNote(null);
      return;
    }
    if (SYMBOL_SEARCH_URL === undefined) {
      setError(`"${text}" is not a region. Use chr:start-end.`);
      return;
    }
    setSearching(true);
    setNote(null);
    try {
      const match = await lookupSymbol(text, {
        endpoint: SYMBOL_SEARCH_URL,
        assembly: assembly.id,
      });
      if (match === undefined) {
        setError(`No gene named "${text}" in ${assembly.id}, and it is not a region.`);
        return;
      }
      const region = padRegion(match.region);
      const result = setRegion(region);
      setError(result.ok ? null : result.error);
      if (result.ok) {
        setNote(`${match.symbol} — ${formatRegion(match.region)}`);
        setDraft(formatRegion(region));
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Gene search failed");
    } finally {
      setSearching(false);
    }
  };

  /**
   * Puts the current view on the clipboard.
   *
   * The address bar already holds it, so this only saves a person selecting it;
   * where the clipboard is refused - an insecure origin, or a browser asking
   * for permission - the link is shown to copy by hand instead.
   */
  const copyLink = async () => {
    const link = window.location.href;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setNote(null);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setNote(link);
    }
  };

  const pan = (fraction: number) => {
    const span = region.end - region.start;
    const shift = Math.round(span * fraction);
    const start = Math.max(0, region.start + shift);
    const result = setRegion({ chromosome: region.chromosome, start, end: start + span });
    if (!result.ok) setError(result.error);
  };

  return (
    <main>
      <header>
        <div className="masthead">
          <h1>{APP_TITLE}</h1>
          {LOGO_URL && <img className="logo" src={LOGO_URL} alt={LOGO_ALT} title={LOGO_ALT} />}
        </div>
        <div className="controls">
          <input
            aria-label="Genomic region"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void go();
            }}
            placeholder="chr12:6,534,517-6,538,374, a gene name, or rs12913832"
            spellCheck={false}
          />
          <button onClick={() => void go()} disabled={searching}>
            {searching ? "…" : "Go"}
          </button>
          <span className="spacer" />
          <button onClick={() => pan(-0.5)} title="Pan left">
            &larr;
          </button>
          <button onClick={() => zoom(0.5)} title="Zoom in">
            +
          </button>
          <button onClick={() => zoom(2)} title="Zoom out">
            &minus;
          </button>
          <button onClick={() => pan(0.5)} title="Pan right">
            &rarr;
          </button>
          <button
            onClick={() => void copyLink()}
            title="Copy a link to this view: the region and the selected tracks"
          >
            {copied ? "Copied" : "Share"}
          </button>
          <label
            className="toggle"
            title="Draw every track of one assay to the same y-range, so equal heights mean equal values"
          >
            <input
              type="checkbox"
              checked={sharedScale}
              onChange={(event) => {
                const next = event.target.checked;
                setSharedScale(next);
                applySelection(selected, next);
              }}
            />
            Shared scale
          </label>
        </div>
        <p className="readout">
          <span className="assembly">{assembly.id}</span>
          {formatRegion(region)}{" "}
          <span className="dim">({(region.end - region.start).toLocaleString("en-US")} bp)</span>
        </p>
        {note && <p className="dim">{note}</p>}
        {error && <p className="error">{error}</p>}
        {CORPUS_BASE === "" && (
          <p className="dim">
            VITE_CORPUS_BASE is not set, so tracks are read from {corpusBase} - this page. Copy
            files into ./public for local work, or set it to the origin serving the corpus.
          </p>
        )}
      </header>

      {catalog.status === "loading" && <p className="dim">Loading the track catalog…</p>}
      {catalog.status === "failed" && <p className="error">{catalog.error}</p>}
      {catalog.status === "ready" && (
        <TrackPicker
          document={catalog.document}
          organism={ORGANISM}
          selected={selected}
          maxSelected={MAX_SELECTED_TRACKS}
          onToggle={toggleTrack}
          onAddMany={addTracks}
          onClear={() => applySelection([])}
        />
      )}

      {/*
        Shown as soon as the catalog is ready, with or without a selection: the
        ruler, the gene models and the cCREs are a view of the region on their
        own, and they are what a chosen track then appears against. Waiting for
        a selection would also mean waiting for coordinates, which is what you
        drag across to zoom.
      */}
      <div ref={containerRef} className="browser">
        {catalog.status === "ready" && (
          <GenomeBrowser browserStore={useBrowserStore} trackStore={useTrackStore} />
        )}
      </div>
    </main>
  );
}
