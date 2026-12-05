import { describe, it, expect } from "vitest";
import { BM25Index, tokenize } from "./bm25.js";

describe("tokenize", () => {
  it("lowercases, splits on punctuation and whitespace, and drops stopwords", () => {
    expect(tokenize("What is an MVP? Build-Measure-Learn, 5%!")).toEqual([
      "mvp", "build", "measure", "learn", "5",
    ]);
  });

  it("returns nothing for a query made only of stopwords", () => {
    expect(tokenize("What is the")).toEqual([]);
    expect(new BM25Index(["the cat"]).search("what is the", 4)).toEqual([]);
  });
});

describe("BM25Index", () => {
  const chunks = [
    "The startup built a product nobody wanted.", // 0
    "A minimum viable product (MVP) tests a hypothesis.", // 1
    "Eric Ries coined the term lean startup.", // 2
    "The startup, the startup, the startup grew.", // 3
  ];
  const index = new BM25Index(chunks);

  it("finds the chunk containing a rare exact term", () => {
    const [top] = index.search("What is an MVP?", 4);
    expect(top.index).toBe(1);
  });

  it("never returns chunks that share no term with the query", () => {
    const results = index.search("Eric Ries", 4);
    expect(results.map((r) => r.index)).toEqual([2]);
    expect(index.search("blockchain", 4)).toEqual([]);
  });

  it("weights rare terms above common ones", () => {
    // "startup" appears in 3 of 4 chunks, "ries" in 1.
    expect(index.idf("ries")).toBeGreaterThan(index.idf("startup"));
  });

  it("saturates repeated terms instead of scoring them linearly", () => {
    const tf1 = new BM25Index(["alpha beta", "gamma delta"]).search("alpha", 1)[0].score;
    const tf3 = new BM25Index(["alpha alpha alpha", "gamma delta"]).search("alpha", 1)[0].score;
    expect(tf3).toBeGreaterThan(tf1);
    expect(tf3).toBeLessThan(3 * tf1);
  });

  it("returns at most k results, best first", () => {
    const results = index.search("the startup", 2);
    expect(results).toHaveLength(2);
    expect(results[0].score).toBeGreaterThanOrEqual(results[1].score);
  });

  it("handles an empty corpus", () => {
    expect(new BM25Index([]).search("anything", 4)).toEqual([]);
  });
});
