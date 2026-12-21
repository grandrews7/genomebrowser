import { describe, expect, it } from "vitest";
import { ccreClassLabel, isCcreAccession, screenCcreUrl } from "./screen";

describe("screenCcreUrl", () => {
  it("links a human accession to its SCREEN page", () => {
    expect(screenCcreUrl("GRCh38", "EH38E3018689")).toBe(
      "https://screen.wenglab.org/GRCh38/ccre/EH38E3018689",
    );
  });

  it("takes SCREEN's assembly name, which is not the browser's", () => {
    // The browser calls this genome hg38 and SCREEN calls it GRCh38; the same
    // confusion is why the cCRE file URLs are keyed by organism rather than by
    // assembly id.
    expect(screenCcreUrl("mm10", "EM10E0876543")).toBe(
      "https://screen.wenglab.org/mm10/ccre/EM10E0876543",
    );
  });

  it("refuses to link a name that is not an accession", () => {
    // A dead link that looks live is worse than no link: the bed9+1 schema also
    // reads files whose name column is a label rather than an accession.
    expect(screenCcreUrl("GRCh38", "peak_14")).toBeUndefined();
    expect(screenCcreUrl("GRCh38", "")).toBeUndefined();
    expect(isCcreAccession("EH38E3018689")).toBe(true);
    expect(isCcreAccession("EH38D3018689")).toBe(false);
  });
});

describe("ccreClassLabel", () => {
  it("spells out each of the eight classifications, keeping the code", () => {
    expect(ccreClassLabel("dELS")).toBe("Distal enhancer-like (dELS)");
    expect(ccreClassLabel("CA-H3K4me3")).toBe("Accessible with H3K4me3 (CA-H3K4me3)");
    expect(ccreClassLabel("TF")).toBe("Bound by a TF only (TF)");
  });

  it("falls back to the raw code for a classification it does not know", () => {
    // The per-biosample Registry files carry inactive states the aggregate
    // files do not, and showing the code beats showing nothing.
    expect(ccreClassLabel("Low-DNase")).toBe("Low-DNase");
  });
});
