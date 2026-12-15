import type { TrackFetchContext } from "@weng-lab/genomebrowser";
import { createFigWigFile, type FigWigFile } from "@weng-lab/genomic-reader";
import type { FigWigConfig, FigWigData } from "./types";

type CachedFile = { url: string; file: FigWigFile };

/**
 * Reads the region's values for one track of a figwig file.
 *
 * The file handle is kept on the track's resources rather than rebuilt per
 * fetch, because it holds the header, the tables and the index of the group the
 * track belongs to. That index is the expensive part of a figwig read - it
 * covers the whole genome, not the region - so discarding it between pans would
 * cost far more than the chunks themselves.
 *
 * Several tracks reading the same file each keep their own handle. That is
 * wasteful where a file holds many tracks and the app shows several of them;
 * sharing one handle across tracks needs a cache keyed by URL above the track,
 * which the browser does not currently offer.
 */
export async function fetchFigWig({
  track: { config },
  demand: { region },
  resources,
  signal,
}: TrackFetchContext<FigWigConfig>): Promise<FigWigData> {
  let cached = resources.get<CachedFile>("figwig-file");
  if (!cached || cached.url !== config.url) {
    cached = { url: config.url, file: createFigWigFile({ url: config.url }) };
    resources.set("figwig-file", cached);
  }
  return cached.file.read(region, { signal, track: config.track });
}
