import { useEffect, useSyncExternalStore } from "react";

/**
 * Y-ranges shared between signal tracks that should be read against each other.
 *
 * A signal track scales to its own data, which is right when you read one track
 * and wrong the moment you compare two. Ten tracks stacked above each other are
 * then ten different scales, and a peak that fills its track says nothing about
 * a peak that fills the next one. A track that names a group reports the range
 * it would have used on its own and draws to the widest range in that group
 * instead, so height means the same thing down the column.
 *
 * The store sits outside React because tracks sharing a group share no
 * ancestor: the browser renders them as siblings from a list, and a group may
 * hold tracks that are not even next to each other.
 */

export type SignalRange = { min: number; max: number };

type Listener = () => void;

/** Per group, the range each track would have used alone. */
const reported = new Map<string, Map<string, SignalRange>>();
/** Per group, the widest of those. Replaced only when it changes, so it can be compared by identity. */
const merged = new Map<string, SignalRange>();
const listeners = new Map<string, Set<Listener>>();

function recompute(group: string): void {
  const tracks = reported.get(group);
  let min = Infinity;
  let max = -Infinity;
  if (tracks !== undefined) {
    for (const range of tracks.values()) {
      if (range.min < min) min = range.min;
      if (range.max > max) max = range.max;
    }
  }

  const previous = merged.get(group);
  if (min === Infinity || max === -Infinity) {
    if (previous === undefined) return;
    merged.delete(group);
  } else {
    // Identity is the snapshot useSyncExternalStore compares, so an unchanged
    // range must keep its object or every report would re-render the group.
    if (previous !== undefined && previous.min === min && previous.max === max) return;
    merged.set(group, { min, max });
  }

  const group_listeners = listeners.get(group);
  if (group_listeners === undefined) return;
  for (const listener of group_listeners) listener();
}

export function reportSignalRange(group: string, trackId: string, range: SignalRange): void {
  let tracks = reported.get(group);
  if (tracks === undefined) {
    tracks = new Map();
    reported.set(group, tracks);
  }
  const previous = tracks.get(trackId);
  if (previous !== undefined && previous.min === range.min && previous.max === range.max) return;
  tracks.set(trackId, range);
  recompute(group);
}

export function clearSignalRange(group: string, trackId: string): void {
  const tracks = reported.get(group);
  if (tracks === undefined || !tracks.delete(trackId)) return;
  if (tracks.size === 0) reported.delete(group);
  recompute(group);
}

function subscribe(group: string, listener: Listener): () => void {
  let group_listeners = listeners.get(group);
  if (group_listeners === undefined) {
    group_listeners = new Set();
    listeners.set(group, group_listeners);
  }
  group_listeners.add(listener);
  return () => {
    group_listeners.delete(listener);
    if (group_listeners.size === 0) listeners.delete(group);
  };
}

/** The widest range reported for a group, or undefined while nothing has reported one. */
export function getSignalRange(group: string): SignalRange | undefined {
  return merged.get(group);
}

/**
 * The range a track should draw to, given the one it computed for itself.
 *
 * Without a group this is the track's own range and nothing is stored. With
 * one, the track joins the group for as long as it is mounted. The first paint
 * uses its own range because no group range exists yet; reporting happens in an
 * effect, after that paint, and the group settles on the second. Reporting
 * during render would be a write while rendering, and would make one track's
 * draw depend on whether a sibling had drawn first.
 */
export function useSharedSignalRange(
  group: string | undefined,
  trackId: string,
  own: SignalRange,
): SignalRange {
  const key = group ?? "";
  const shared = useSyncExternalStore(
    (listener) => (key === "" ? () => {} : subscribe(key, listener)),
    () => (key === "" ? undefined : getSignalRange(key)),
    // Rendered to a string there is no second paint to settle on, and the store
    // is a module global that a server would share between requests. A track
    // drawn that way uses its own range, as an ungrouped one does.
    () => undefined,
  );

  const { min, max } = own;
  useEffect(() => {
    if (key === "") return;
    reportSignalRange(key, trackId, { min, max });
    return () => clearSignalRange(key, trackId);
  }, [key, trackId, min, max]);

  return shared ?? own;
}
