/**
 * Turning a selection of catalog rows into track instances.
 *
 * Each selected track is one figwig file holding one track, so a selection of
 * twenty is twenty files. The module keeps a file handle - and with it the
 * group index, which is the expensive part of a figwig read - on each track's
 * resources, so the cost is paid once per track rather than once per pan.
 */
import type { AnyTrackInstance } from "@weng-lab/genomebrowser";
import { dynseqModule } from "@weng-lab/genomebrowser-tracks/dynseq";
import { bigWigModule } from "@weng-lab/genomebrowser-tracks/bigwig";
import { figWigModule } from "@weng-lab/genomebrowser-tracks/figwig";
import { geneModule } from "@weng-lab/genomebrowser-tracks/gene";
import { rulerModule } from "@weng-lab/genomebrowser-tracks/ruler";
import { catalogTrack, trackFormat, trackTitle, trackUrl, type CorpusBases } from "./catalog";
import type { CcreBigBedRow } from "@weng-lab/genomebrowser-tracks/ccre";
import { screenCcreModule } from "../ccre/module";
import type { CatalogDocument, CatalogTrack } from "./types";

/** Signal colour per modality, so a stack of tracks reads by assay at a glance. */
const MODALITY_COLORS: Record<string, string> = {
  atac: "#1b7837",
  dnase: "#41ab5d",
  tf_chip: "#2166ac",
  histone_chip: "#6a51a3",
  rna_seq: "#b2182b",
  cage: "#d6604d",
  splice_site_usage: "#ef8a62",
  methylation: "#636363",
};

const DEFAULT_COLOR = "#2266aa";

export function trackColor(track: CatalogTrack): string {
  return MODALITY_COLORS[track.modality] ?? DEFAULT_COLOR;
}

export type BuildTracksOptions = {
  /** Public origin per collection: where `bulk` and `sc` tracks are each served. */
  bases: CorpusBases;
  height: number;
  geneTrack?: { release: string; height: number };
  /**
   * ENCODE cCREs, drawn under the gene models.
   *
   * `onSelect` is what a click on one does. It is the application's to decide -
   * this app opens the element's SCREEN page - and leaving it out makes the
   * track inert, which is also what the renderer reads to decide whether a
   * cCRE gets a pointer cursor.
   */
  ccreTrack?: { url: string; height: number; onSelect?: (ccre: CcreBigBedRow) => void };
  /**
   * Zoonomia 241-way phyloP, drawn as dynseq: a filled conservation signal
   * that becomes reference bases scaled by their own score once the view is
   * small enough to show letters. Needs the reference sequence for those
   * letters, so it is left out when no two-bit file is configured.
   */
  phylopTrack?: { url: string; twoBitUrl: string; height: number };
  /**
   * Whether tracks of one assay are drawn to a single y-range.
   *
   * On, because the reason to put twenty tracks on screen is to compare them,
   * and twenty independent scales make a tall peak and a short one look alike.
   * Off restores each track scaling to its own data.
   */
  sharedScale: boolean;
};

/**
 * The track list for a selection, in selection order.
 *
 * Gene models come from the packaged GENCODE catalog, so they need nothing
 * hosted and appear before the signal tracks.
 */
export function buildTracks(
  document: CatalogDocument,
  selected: readonly number[],
  options: BuildTracksOptions,
  geneTrackUrl: string | undefined,
): AnyTrackInstance[] {
  // The coordinate axis, above everything else and not optional. Twenty signal
  // tracks with no scale against them are unreadable, and the ruler is also how
  // zooming works: the module marks its own area as the browser's zoom-drag
  // surface, so a drag across it selects a region to zoom to while a drag
  // anywhere else still pans. It sets its own height.
  const ruler: AnyTrackInstance[] = [
    rulerModule.create({
      base: { id: "ruler", title: "Coordinates" },
      config: {},
    }),
  ];

  const genes: AnyTrackInstance[] =
    options.geneTrack && geneTrackUrl
      ? [
          geneModule.create({
            base: {
              id: "genes",
              title: "Genes",
              display: "merged",
              height: options.geneTrack.height,
            },
            source: "host",
            config: { url: geneTrackUrl },
          }),
        ]
      : [];

  const ccres: AnyTrackInstance[] = options.ccreTrack
    ? [
        screenCcreModule.create(
          {
            base: {
              id: "ccres",
              title: "ENCODE cCREs",
              display: "dense",
              height: options.ccreTrack.height,
            },
            source: "host",
            config: { url: options.ccreTrack.url },
          },
          options.ccreTrack.onSelect ? { onClick: options.ccreTrack.onSelect } : undefined,
        ),
      ]
    : [];

  // Which minus-strand tracks have their plus-strand twin on screen. Only then
  // is drawing one downward an improvement: the pair meets at a shared baseline
  // and reads as one stranded signal. A lone minus track drawn upside-down
  // would just be upside-down.
  const selectedIds = new Set(selected.map((index) => document.columns.trackId[index]));
  const mirrored = (track: CatalogTrack) => {
    if (track.strand !== "-") return false;
    const twin = track.trackId.replace(/\.minus(\.|$)/, ".plus$1");
    return twin !== track.trackId && selectedIds.has(twin);
  };

  const conservation: AnyTrackInstance[] = options.phylopTrack
    ? [
        dynseqModule.create({
          base: {
            id: "phylop",
            title: "phyloP 241-way",
            display: "full",
            height: options.phylopTrack.height,
            color: "#8c510a",
          },
          source: "host",
          config: {
            url: options.phylopTrack.url,
            twoBitUrl: options.phylopTrack.twoBitUrl,
            // Conservation is signed - accelerated bases score below zero - and
            // the axis has to show that, so the track scales to its own data
            // and joins no shared group.
          },
        }),
      ]
    : [];

  const signals = selected.map((index) => {
    const track = catalogTrack(document, index);
    const base = {
      // The row index is this app's track identity; the catalog's own track
      // id is long and already shown as the title.
      id: `fw-${index}`,
      title: trackTitle(track),
      display: "full" as const,
      height: options.height,
      color: trackColor(track),
    };
    // Grouped by assay and layer rather than by modality: H3K4me3 and H3K27me3
    // are both histone ChIP but cover different ranges, and a 128 bp mean is
    // not on the scale of the per-base signal it smooths.
    //
    // AG1 joins the group its assay names, which is the point of it being
    // here: an AG1 DNase track and the corpus DNase track it reproduces are
    // drawn to one scale, so a difference between them is a difference in the
    // data rather than in the axis.
    const yRangeGroup = options.sharedScale ? `${track.assay}|${track.layer}` : undefined;
    const url = trackUrl(document, index, options.bases);
    // Which module reads it is a property of the collection, not of this
    // track: the corpus publishes figwig and the AlphaGenome 1 reconstruction
    // bigWig. Handing one to the other's module draws an empty track and
    // reports nothing, so this follows what the catalog says rather than the
    // file extension.
    if (trackFormat(document, index) === "bigwig") {
      return bigWigModule.create({
        base,
        config: {
          url,
          // AG1's windows cover 92% of GRCh38 and none of chrY, and a bigWig
          // stores no zeros: absence means "zero" inside a window and "not
          // covered" outside one, and nothing in the file tells them apart.
          // Filling with zero is right where the data is and wrong where it is
          // not - the honest alternative needs the windows BED the bundle
          // ships, which nothing here reads yet.
          fillWithZero: true,
          mirror: mirrored(track),
          yRangeGroup,
        },
      });
    }
    return figWigModule.create({
      base,
      config: {
        url,
        fillWithZero: true,
        mirror: mirrored(track),
        yRangeGroup,
      },
    });
  });

  return [...ruler, ...genes, ...ccres, ...conservation, ...signals];
}
