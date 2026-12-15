import { describe, expect, it } from "vitest";
import { formatViewState, parseViewState, viewUrl } from "./urlState";

describe("parseViewState", () => {
  it("reads a region and a track list", () => {
    expect(parseViewState("?region=chr12:53380176-53416446&tracks=a.b,c.d")).toEqual({
      region: "chr12:53380176-53416446",
      tracks: ["a.b", "c.d"],
    });
  });

  it("treats an empty or absent parameter as absent", () => {
    expect(parseViewState("")).toEqual({ region: undefined, tracks: [] });
    expect(parseViewState("?region=&tracks=")).toEqual({ region: undefined, tracks: [] });
    expect(parseViewState("?tracks=a.b")).toEqual({ region: undefined, tracks: ["a.b"] });
  });

  it("drops repeats, which the track store would refuse as duplicate ids", () => {
    expect(parseViewState("?tracks=a.b,c.d,a.b").tracks).toEqual(["a.b", "c.d"]);
  });

  it("ignores stray separators and surrounding space", () => {
    expect(parseViewState("?tracks=a.b,,%20c.d%20,").tracks).toEqual(["a.b", "c.d"]);
  });

  it("decodes what formatViewState encoded", () => {
    const state = { region: "chr1:1-2", tracks: ["x y", "a,b"] };
    expect(parseViewState(formatViewState(state))).toEqual(state);
  });
});

describe("formatViewState", () => {
  it("writes nothing for an empty view", () => {
    expect(formatViewState({ region: undefined, tracks: [] })).toBe("");
  });

  it("leaves dots in track ids alone, so the link stays readable", () => {
    expect(formatViewState({ region: undefined, tracks: ["human.CLO0013950.encode"] })).toBe(
      "?tracks=human.CLO0013950.encode",
    );
  });

  it("writes each parameter only when it carries something", () => {
    expect(formatViewState({ region: "chr1:1-2", tracks: [] })).toBe("?region=chr1%3A1-2");
    expect(formatViewState({ region: undefined, tracks: ["a"] })).toBe("?tracks=a");
  });
});

describe("viewUrl", () => {
  it("keeps the origin and path, and replaces the query", () => {
    expect(
      viewUrl("https://example.test/app/?region=old&tracks=stale", {
        region: "chr1:1-2",
        tracks: ["a"],
      }),
    ).toBe("https://example.test/app/?region=chr1%3A1-2&tracks=a");
  });

  it("drops the query entirely for an empty view", () => {
    expect(viewUrl("https://example.test/?region=old", { region: undefined, tracks: [] })).toBe(
      "https://example.test/",
    );
  });
});
