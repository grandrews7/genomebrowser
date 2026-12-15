import { afterEach, describe, expect, it } from "vitest";
import {
  clearSignalRange,
  getSignalRange,
  reportSignalRange,
} from "../../src/shared/signal/groupScale";

const group = "H3K4me3";

afterEach(() => {
  for (const track of ["a", "b", "c"]) clearSignalRange(group, track);
});

describe("shared signal ranges", () => {
  it("has no range for a group nothing has reported", () => {
    expect(getSignalRange(group)).toBeUndefined();
  });

  it("widens to cover every track in the group", () => {
    reportSignalRange(group, "a", { min: 0, max: 4 });
    expect(getSignalRange(group)).toEqual({ min: 0, max: 4 });
    reportSignalRange(group, "b", { min: -2, max: 1 });
    expect(getSignalRange(group)).toEqual({ min: -2, max: 4 });
    // A track wholly inside the group's range leaves it alone.
    reportSignalRange(group, "c", { min: 0, max: 1 });
    expect(getSignalRange(group)).toEqual({ min: -2, max: 4 });
  });

  it("narrows again when a track leaves, and forgets the group when the last one does", () => {
    reportSignalRange(group, "a", { min: 0, max: 4 });
    reportSignalRange(group, "b", { min: -2, max: 1 });
    clearSignalRange(group, "a");
    expect(getSignalRange(group)).toEqual({ min: -2, max: 1 });
    clearSignalRange(group, "b");
    expect(getSignalRange(group)).toBeUndefined();
  });

  it("keeps the same object while the range is unchanged", () => {
    reportSignalRange(group, "a", { min: 0, max: 4 });
    const first = getSignalRange(group);
    // useSyncExternalStore compares snapshots by identity, so a track
    // re-reporting what it already reported must not look like a change -
    // every track in the group would re-render, and report again.
    reportSignalRange(group, "a", { min: 0, max: 4 });
    reportSignalRange(group, "b", { min: 1, max: 2 });
    expect(getSignalRange(group)).toBe(first);
  });

  it("keeps groups apart", () => {
    reportSignalRange(group, "a", { min: 0, max: 4 });
    reportSignalRange("ATAC-seq", "a", { min: 0, max: 100 });
    expect(getSignalRange(group)).toEqual({ min: 0, max: 4 });
    expect(getSignalRange("ATAC-seq")).toEqual({ min: 0, max: 100 });
    clearSignalRange("ATAC-seq", "a");
  });
});
