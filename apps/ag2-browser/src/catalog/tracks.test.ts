import { describe, expect, it } from "vitest";
import { buildTracks } from "./tracks";
import type { CatalogDocument } from "./types";

/**
 * No selection means no catalog row is ever read, so the tests that care only
 * about the tracks around the signal need nothing in the document.
 */
const noTracks = { columns: { trackId: [] } } as unknown as CatalogDocument;

const options = { bases: { bulk: "/tracks", sc: "/sc" }, height: 50, sharedScale: true };

describe("buildTracks", () => {
  it("puts the coordinate ruler first, even with nothing selected", () => {
    // The opening view has no tracks chosen yet, and it is still a view of a
    // region: without this it shows an empty frame with no scale on it, and
    // there is nothing to drag across to zoom.
    const tracks = buildTracks(noTracks, [], options, undefined);
    expect(tracks.map((track) => track.base.id)).toEqual(["ruler"]);
    expect(tracks[0].type).toBe("ruler");
  });

  it("leaves conservation out when there is no reference sequence to draw it on", () => {
    // dynseq without a two-bit file would be a plain signal track, which is a
    // different track, not a degraded version of this one.
    const tracks = buildTracks(noTracks, [], options, undefined);
    expect(tracks.some((track) => track.base.id === "phylop")).toBe(false);
  });

  it("keeps the ruler above the reference tracks", () => {
    const tracks = buildTracks(
      noTracks,
      [],
      {
        ...options,
        geneTrack: { release: "latest", height: 60 },
        ccreTrack: { url: "https://example.test/ccres.bigBed", height: 20 },
        phylopTrack: {
          url: "https://example.test/phylop.bw",
          twoBitUrl: "https://example.test/hg38.2bit",
          height: 80,
        },
      },
      "https://example.test/genes.bigBed",
    );
    expect(tracks.map((track) => track.base.id)).toEqual(["ruler", "genes", "ccres", "phylop"]);
  });
});
