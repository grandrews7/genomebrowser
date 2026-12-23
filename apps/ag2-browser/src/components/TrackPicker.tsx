import { useState } from "react";
import { catalogTrack, panelCounts, selectTracks, trackTitle } from "../catalog/catalog";
import { trackColor } from "../catalog/tracks";
import type { CatalogDocument, CatalogQuery, FacetName } from "../catalog/types";

/** Facets the panel offers, in display order. Organism is fixed by the deployment. */
const PANEL_FACETS: { facet: FacetName; label: string }[] = [
  { facet: "collection", label: "Collection" },
  { facet: "modality", label: "Assay type" },
  { facet: "assay", label: "Assay" },
  { facet: "biosample", label: "Cell type or tissue" },
  { facet: "dataset", label: "Source" },
  { facet: "cellSet", label: "Cell set" },
  { facet: "layer", label: "Representation" },
  { facet: "integrity", label: "Data integrity" },
];

/**
 * Readable names for facet values the corpus stores as identifiers.
 *
 * The empty representation is the one most people want - the signal as the
 * pipeline produced it - and "—" says nothing, so it is named here.
 */
const VALUE_LABELS: Partial<Record<FacetName, Record<string, string>>> = {
  modality: {
    atac: "ATAC-seq",
    dnase: "DNase-seq",
    tf_chip: "TF ChIP-seq",
    histone_chip: "Histone ChIP-seq",
    rna_seq: "RNA-seq",
    cage: "CAGE",
    splice_site_usage: "Splice-site usage",
    methylation: "Methylation",
  },
  layer: {
    // "" is not one thing. For ChIP it is 128 bp bins taken from a single
    // offset; for every other modality it is the only file there is, per base.
    // Calling it "Signal" read as the natural choice and quietly served bins.
    "": "Default (128 bp bins for ChIP)",
    "1bp": "Per base",
    sliding128: "128 bp sliding",
    fraction: "Methylated fraction",
    depth: "Read depth",
  },
  collection: {
    bulk: "Bulk",
    sc: "Single-cell pseudobulk",
    ag1: "AlphaGenome 1",
  },
  /**
   * Faults the corpus declares about its own tracks.
   *
   * These tracks are real data and are kept, but they are not what their names
   * say: a `strand_swapped` minus track holds the plus strand's signal. They
   * are not offered unless asked for, because a broken track picked by accident
   * is worse than one that is missing - it looks like a result.
   */
  integrity: {
    ok: "No known problem",
    strand_swapped: "Plus/minus files swapped",
    assay_label_wrong: "Assay mislabelled",
    library_assay_mismatch: "Library/assay mismatch",
  },
  /**
   * Which cells a pseudobulk was taken over, and why that set.
   *
   * `ag2` is the grouping AG2 itself trains on; the rest are cell sets this
   * corpus added or that failed somebody's QC. They are all real tracks, so
   * none is filtered out - but a track whose cells the authors removed is worth
   * knowing about before reading it as evidence.
   */
  cellSet: {
    "": "Bulk (not a pseudobulk)",
    ag2: "AG2 cell set",
    beyond_table2: "Beyond AG2's table 2",
    author_qc_removed: "Removed by the authors' QC",
    encode_qc_fail: "Failed ENCODE QC",
    not_in_rna: "No RNA counterpart",
    rna_low_genes: "Low gene count in RNA",
    ag2_unmapped_label: "Label AG2 does not map",
  },
};

/**
 * The representation shown unless the picker is told otherwise.
 *
 * ChIP exists three times over, and only its `1bp` layer is per base: the
 * unlabelled layer is 128 bp bins from a single offset, and `sliding128` is
 * bins from every offset. Listing all three fills the results with triples
 * that used to read identically, so one is chosen to start.
 *
 * It is still the unlabelled one, because that is the representation AG2
 * trains on and so the one the corpus is about - but every row now says its
 * bin size in its title, so choosing it is no longer the same as not noticing
 * the facet.
 */
const DEFAULT_LAYER = "";

/**
 * The integrity shown unless the picker is told otherwise.
 *
 * The 56 flagged tracks are in the catalog so their faults can be demonstrated,
 * not so they can be stumbled into. Starting on "No known problem" keeps them
 * out of every ordinary search while leaving them one click away, and their
 * titles say what is wrong with them once chosen.
 */
const DEFAULT_INTEGRITY = "ok";

/** Values shown per facet before "show all". */
const COLLAPSED_VALUES = 8;

/** Results listed at once. The count above the list is of everything selected. */
const LISTED_RESULTS = 200;

export type TrackPickerProps = {
  document: CatalogDocument;
  /** The deployment's organism: every query is constrained to it. */
  organism: string;
  selected: readonly number[];
  maxSelected: number;
  onToggle: (index: number) => void;
  /** Adds every given row to the selection, in the order given. */
  onAddMany: (indices: readonly number[]) => void;
  onClear: () => void;
};

export function TrackPicker({
  document,
  organism,
  selected,
  maxSelected,
  onToggle,
  onAddMany,
  onClear,
}: TrackPickerProps) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<Partial<Record<FacetName, string[]>>>({
    layer: [DEFAULT_LAYER],
    integrity: [DEFAULT_INTEGRITY],
  });
  const [expanded, setExpanded] = useState<Partial<Record<FacetName, boolean>>>({});

  // Derived every render: 14,000 rows of integer comparison per facet, which is
  // cheaper than keeping a second copy of the result in state and syncing it.
  const query: CatalogQuery = { facets: { ...chosen, organism: [organism] }, search };
  const rows = selectTracks(document, query);
  const selectedSet = new Set(selected);
  const atLimit = selected.length >= maxSelected;

  // What "add everything matching" would add: the comparison this picker exists
  // for is one assay across many biosamples, and ticking forty boxes by hand to
  // get it is the slowest thing in the app. Capped by the same limit as a
  // single toggle, so the button can never produce a selection the store
  // refuses.
  const addable = rows
    .filter((row) => !selectedSet.has(row))
    .slice(0, maxSelected - selected.length);

  const label = (facet: FacetName, value: string) =>
    VALUE_LABELS[facet]?.[value] ?? (value === "" ? "—" : value);

  const toggleValue = (facet: FacetName, value: string) => {
    setChosen((previous) => {
      const current = previous[facet] ?? [];
      const next = current.includes(value)
        ? current.filter((entry) => entry !== value)
        : [...current, value];
      return { ...previous, [facet]: next };
    });
  };

  return (
    <section className="picker">
      <div className="picker-head">
        <input
          className="picker-search"
          aria-label="Search tracks"
          value={search}
          placeholder="Search assay, cell type or track id"
          spellCheck={false}
          onChange={(event) => setSearch(event.target.value)}
        />
        <span className="picker-count">
          {rows.length.toLocaleString("en-US")} of {document.count.toLocaleString("en-US")} tracks
        </span>
        <span className="spacer" />
        <span className={atLimit ? "picker-selected at-limit" : "picker-selected"}>
          {selected.length} selected{atLimit ? ` (limit ${maxSelected})` : ""}
        </span>
        <button
          onClick={() => onAddMany(addable)}
          disabled={addable.length === 0}
          title={
            addable.length < rows.length
              ? `Add ${addable.length} of the ${rows.length.toLocaleString("en-US")} matching tracks, up to the limit of ${maxSelected}`
              : "Add every matching track"
          }
        >
          Add {addable.length.toLocaleString("en-US")}
        </button>
        <button onClick={onClear} disabled={selected.length === 0}>
          Clear
        </button>
      </div>

      <div className="picker-body">
        <div className="facets">
          {PANEL_FACETS.map(({ facet, label: facetLabel }) => {
            // Counted against the query without this facet, so each count is
            // what ticking the value would give rather than what is already
            // excluded by it.
            const counts = [...panelCounts(document, facet, query)].sort(
              (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
            );
            const picked = chosen[facet] ?? [];
            const isExpanded = expanded[facet] === true;
            // A ticked value stays visible even when it has fallen outside the
            // collapsed head, so a selection can always be undone.
            const head = counts.slice(0, COLLAPSED_VALUES);
            const pickedTail = counts
              .slice(COLLAPSED_VALUES)
              .filter(([value]) => picked.includes(value));
            const shown = isExpanded ? counts : [...head, ...pickedTail];
            return (
              <div className="facet" key={facet}>
                <h3>{facetLabel}</h3>
                <ul>
                  {shown.map(([value, count]) => (
                    <li key={value}>
                      <label>
                        <input
                          type="checkbox"
                          checked={picked.includes(value)}
                          onChange={() => toggleValue(facet, value)}
                        />
                        <span className="facet-value">{label(facet, value)}</span>
                        <span className="facet-count">{count.toLocaleString("en-US")}</span>
                      </label>
                    </li>
                  ))}
                  {picked
                    .filter((value) => !counts.some(([candidate]) => candidate === value))
                    .map((value) => (
                      <li key={value}>
                        <label>
                          <input
                            type="checkbox"
                            checked
                            onChange={() => toggleValue(facet, value)}
                          />
                          <span className="facet-value">{label(facet, value)}</span>
                          <span className="facet-count">0</span>
                        </label>
                      </li>
                    ))}
                </ul>
                {counts.length > COLLAPSED_VALUES && (
                  <button
                    className="link"
                    onClick={() =>
                      setExpanded((previous) => ({ ...previous, [facet]: !isExpanded }))
                    }
                  >
                    {isExpanded ? "Show fewer" : `Show all ${counts.length}`}
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <ol className="results">
          {rows.slice(0, LISTED_RESULTS).map((index) => {
            const track = catalogTrack(document, index);
            const isSelected = selectedSet.has(index);
            return (
              <li key={index}>
                <label className={isSelected ? "result selected" : "result"}>
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={!isSelected && atLimit}
                    onChange={() => onToggle(index)}
                  />
                  <span className="swatch" style={{ background: trackColor(track) }} />
                  <span className="result-title">{trackTitle(track)}</span>
                  <span className="result-meta">
                    {label("modality", track.modality)} · {track.dataset}
                  </span>
                </label>
              </li>
            );
          })}
          {rows.length === 0 && <li className="empty">No track matches this selection.</li>}
          {rows.length > LISTED_RESULTS && (
            <li className="empty">
              {(rows.length - LISTED_RESULTS).toLocaleString("en-US")} more match; narrow the search
              to see them.
            </li>
          )}
        </ol>
      </div>
    </section>
  );
}
