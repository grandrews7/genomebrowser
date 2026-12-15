/**
 * Resolving a gene symbol to a locus.
 *
 * The gene track draws from the packaged GENCODE catalog, but a BigBed carries
 * no name index this reader can search, so a symbol cannot be resolved from the
 * file the browser is already reading. UCSC's search endpoint answers it for the
 * same assembly ids this app uses, in the same `chr`-prefixed coordinates, which
 * avoids the mismatch that comes of resolving against a different assembly's
 * build and then rendering the answer here.
 *
 * It is a network dependency on a third party, so it is optional: unset
 * `SYMBOL_SEARCH_URL` and the region box takes coordinates only.
 */
import type { GenomicRegion } from "@weng-lab/genomebrowser";

export type SymbolMatch = {
  symbol: string;
  region: GenomicRegion;
};

/** The shape of the endpoint's response that this app relies on. */
type SearchResponse = {
  positionMatches?: {
    trackName?: string;
    matches?: { position?: string; posName?: string }[];
  }[];
};

const POSITION = /^(\S+):(\d+)-(\d+)$/;

/** Tracks whose matches are preferred, best first: curated symbols before transcripts. */
const PREFERRED_TRACKS = ["hgnc", "mane", "knownGene", "refGene", "ncbiRefSeq"];

/**
 * Picks the match a person typing a symbol means.
 *
 * The endpoint answers a prefix search across many tracks, so "SP1" comes back
 * with SP100, SP110 and a hundred transcripts alongside. Only an exact symbol
 * match is accepted; anything else is treated as not found, because scrolling
 * to the wrong gene silently is worse than saying so.
 */
export function pickMatch(response: unknown, query: string): SymbolMatch | undefined {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") return undefined;
  if (typeof response !== "object" || response === null) return undefined;
  const groups = (response as SearchResponse).positionMatches;
  if (!Array.isArray(groups)) return undefined;

  const ranked = [...groups].sort((left, right) => {
    const leftRank = PREFERRED_TRACKS.indexOf(left.trackName ?? "");
    const rightRank = PREFERRED_TRACKS.indexOf(right.trackName ?? "");
    return (
      (leftRank === -1 ? PREFERRED_TRACKS.length : leftRank) -
      (rightRank === -1 ? PREFERRED_TRACKS.length : rightRank)
    );
  });

  for (const group of ranked) {
    for (const match of group.matches ?? []) {
      const position = match.position ?? "";
      const name = (match.posName ?? "").replace(/&#x2F;/g, "/");
      // "SP1" or "SP1 (ENST00000327443.9)", never "SP100".
      const symbol = name.split(" (")[0]?.trim() ?? "";
      if (symbol.toLowerCase() !== wanted) continue;
      const parsed = POSITION.exec(position);
      if (parsed === null) continue;
      const start = Number(parsed[2]);
      const end = Number(parsed[3]);
      if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start) continue;
      return { symbol, region: { chromosome: parsed[1]!, start, end } };
    }
  }
  return undefined;
}

/** Widens a locus so the gene does not touch both edges of the view. */
export function padRegion(region: GenomicRegion, fraction = 0.1): GenomicRegion {
  const padding = Math.max(100, Math.round((region.end - region.start) * fraction));
  return {
    chromosome: region.chromosome,
    start: Math.max(0, region.start - padding),
    end: region.end + padding,
  };
}

export type LookupOptions = {
  endpoint: string;
  assembly: string;
  signal?: AbortSignal;
};

/** Resolves a symbol, or returns undefined when nothing matches it exactly. */
export async function lookupSymbol(
  query: string,
  { endpoint, assembly, signal }: LookupOptions,
): Promise<SymbolMatch | undefined> {
  const url = `${endpoint}?search=${encodeURIComponent(query.trim())}&genome=${encodeURIComponent(assembly)}`;
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`Gene search failed: ${response.status} ${response.statusText}`);
  }
  return pickMatch(await response.json(), query);
}
