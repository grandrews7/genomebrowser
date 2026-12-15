import {
  GenomeBrowser,
  createBrowserStore,
  createTrackStore,
  parseRegion,
  type GenomicRegion,
} from "@weng-lab/genomebrowser";
import { bigWigModule } from "@weng-lab/genomebrowser-tracks/bigwig";
import { figWigModule } from "@weng-lab/genomebrowser-tracks/figwig";
import {
  geneModule,
  getGeneDatasetsForAssembly,
  getGeneDatasetTitle,
} from "@weng-lab/genomebrowser-tracks/gene";
import { useEffect, useRef, useState } from "react";
import { APP_TITLE, LOGO_ALT, LOGO_URL } from "./branding";
import { buildTracks } from "./catalog/tracks";
import { useCatalog } from "./catalog/useCatalog";
import { TrackPicker } from "./components/TrackPicker";
import { lookupSymbol, padRegion } from "./genes/lookup";
import {
  ASSEMBLIES,
  CATALOG_URL,
  CORPUS_BASE,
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
const corpusBase = new URL(
  CORPUS_BASE === "" ? "/" : CORPUS_BASE,
  window.location.href,
).href.replace(/\/$/, "");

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

/**
 * Stores are Zustand hooks and MUST be created once, outside of render.
 * Recreating them resets the region, the tracks and every in-flight request,
 * which is why selecting tracks goes through `setTracks`: the region a user is
 * looking at survives a change of selection.
 */
export const useBrowserStore = createBrowserStore({
  assembly,
  region: parseRegion(INITIAL_REGION),
  marginWidth: MARGIN_WIDTH,
  trackWidth: 900,
});

/**
 * The registry covers bigwig as well as figwig: every corpus track has a bigWig
 * twin, and a deployment without a figwig-capable origin can point at those
 * instead without a second store.
 */
export const useTrackStore = createTrackStore({
  modules: [geneModule, figWigModule, bigWigModule],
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
  const [draft, setDraft] = useState(INITIAL_REGION);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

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
   */
  const applySelection = (next: number[]) => {
    setSelected(next);
    if (catalog.status !== "ready") return;
    const tracks = buildTracks(
      catalog.document,
      next,
      { base: corpusBase, height: TRACK_HEIGHT, geneTrack: geneTrackOptions },
      geneDataset?.url,
    );
    const result = useTrackStore.getState().setTracks(tracks);
    setError(result.ok ? null : result.error);
  };

  const toggleTrack = (index: number) => {
    applySelection(
      selected.includes(index)
        ? selected.filter((entry) => entry !== index)
        : [...selected, index].slice(0, MAX_SELECTED_TRACKS),
    );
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
            placeholder="chr12:6,534,517-6,538,374 or a gene name"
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
          onClear={() => applySelection([])}
        />
      )}

      <div ref={containerRef} className="browser">
        {selected.length === 0 ? (
          <p className="dim">Select a track above to show it here.</p>
        ) : (
          <GenomeBrowser browserStore={useBrowserStore} trackStore={useTrackStore} />
        )}
      </div>
    </main>
  );
}
