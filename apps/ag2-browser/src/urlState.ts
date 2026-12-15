/**
 * The view in the address bar, so a locus and a set of tracks can be sent to
 * someone else.
 *
 * Two parameters, both optional and both readable:
 *
 *   ?region=chr12:53380176-53416446&tracks=human.CLO0013950.encode.ATACseq.…
 *
 * Tracks are named by their catalog id rather than by their row number. A row
 * number is shorter but means something different every time the catalog is
 * rebuilt, so a link shared in March would open the wrong tracks in April
 * without appearing to fail. The cost is a long URL: about 50 characters per
 * track, so a dozen tracks is still well inside what browsers and chat clients
 * carry, and a link to forty is not.
 */

export type ViewState = {
  /** A region as "chr:start-end", exactly as the region box accepts it. */
  region: string | undefined;
  /** Catalog track ids, in the order they should be shown. */
  tracks: string[];
};

export const REGION_PARAM = "region";
export const TRACKS_PARAM = "tracks";

/**
 * One parameter's value, still encoded.
 *
 * `URLSearchParams` decodes before anything can split, which would make a
 * comma inside a track id a separator between two ids. The list is therefore
 * split first and each entry decoded after.
 */
function rawParam(search: string, name: string): string | undefined {
  const query = search.startsWith("?") ? search.slice(1) : search;
  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const equals = pair.indexOf("=");
    const key = equals === -1 ? pair : pair.slice(0, equals);
    if (key === name) return equals === -1 ? "" : pair.slice(equals + 1);
  }
  return undefined;
}

/** Decodes one entry, treating a malformed escape as absent rather than throwing. */
function decode(value: string): string | undefined {
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return undefined;
  }
}

/** Reads the view out of a query string. Anything malformed is simply absent. */
export function parseViewState(search: string): ViewState {
  const region = decode(rawParam(search, REGION_PARAM) ?? "");
  const tracks = (rawParam(search, TRACKS_PARAM) ?? "")
    .split(",")
    .map(decode)
    .filter((entry): entry is string => entry !== undefined && entry.length > 0);
  // Duplicates would add the same track twice, which the track store refuses
  // as a duplicate id; the first mention wins.
  const seen = new Set<string>();
  return {
    region: region === undefined || region === "" ? undefined : region,
    tracks: tracks.filter((entry) => (seen.has(entry) ? false : (seen.add(entry), true))),
  };
}

/**
 * The query string for a view, with no `?` when it carries nothing.
 *
 * Track ids are written unescaped where they can be: they are dot-separated
 * ASCII, and percent-encoding every dot makes a link that is unreadable and
 * three times longer for no gain.
 */
export function formatViewState(state: ViewState): string {
  const parts: string[] = [];
  if (state.region !== undefined && state.region !== "") {
    parts.push(`${REGION_PARAM}=${encodeURIComponent(state.region)}`);
  }
  if (state.tracks.length > 0) {
    parts.push(`${TRACKS_PARAM}=${state.tracks.map(encodeURIComponent).join(",")}`);
  }
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/** The whole link to share, given where the app is served from. */
export function viewUrl(href: string, state: ViewState): string {
  const url = new URL(href);
  return `${url.origin}${url.pathname}${formatViewState(state)}`;
}
