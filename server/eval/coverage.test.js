import { describe, it, expect } from "vitest";
import { retrievalCoverage, normalizeText } from "./coverage.js";

describe("normalizeText", () => {
  it("lowercases and collapses runs of whitespace, including newlines", () => {
    expect(normalizeText("Coined  the \n term")).toBe("coined the term");
  });
});

describe("retrievalCoverage", () => {
  it("matches evidence even when the PDF text has double spaces", () => {
    const result = retrievalCoverage(["Eric Ries  coined  the  term in 2008."], [
      "Eric Ries",
      "coined the term",
    ]);
    expect(result).toEqual({ matched: 2, total: 2, coverage: 1, missingKeywords: [] });
  });

  it("matches a phrase split across a line break", () => {
    expect(retrievalCoverage(["cohort\nanalysis"], ["cohort analysis"]).coverage).toBe(1);
  });

  it("reports which phrases are missing", () => {
    const result = retrievalCoverage(["only MVP here"], ["MVP", "pivot"]);
    expect(result.coverage).toBe(0.5);
    expect(result.missingKeywords).toEqual(["pivot"]);
  });

  it("can reproduce the old raw check, which misses double-spaced text", () => {
    const old = retrievalCoverage(["coined  the  term"], ["coined the term"], {
      normalizeWhitespace: false,
    });
    expect(old.coverage).toBe(0);
  });

  it("never matches a phrase straddling two separate chunks", () => {
    expect(retrievalCoverage(["... build", "measure ..."], ["build measure"]).coverage).toBe(0);
    expect(retrievalCoverage(["... build ", " measure ..."], ["build measure"]).coverage).toBe(0);
  });
});
