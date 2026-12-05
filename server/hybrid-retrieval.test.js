import { describe, it, expect, afterEach } from "vitest";
import { retrieve, getRetrievalMode } from "./hybrid-retrieval.js";
import { BM25Index } from "./bm25.js";

// Six chunks. The fake vector store ranks them by a fixed similarity table, so
// the tests control exactly what "semantic" search returns without calling OpenAI.
const texts = [
  "Startups fail when they build products nobody wants.", // 0
  "Validated learning comes from experiments with customers.", // 1
  "Entrepreneurs should test hypotheses early.", // 2
  "Rent the Runway ran a PDF trial and saw a 5% rental rate.", // 3
  "Business models have four elements.", // 4
  "Pivoting means changing one element of the model.", // 5
];
const chunks = texts.map((pageContent, i) => ({ pageContent, metadata: { chunkId: i } }));

// Vector search "likes" chunks 0,1,2,4,5 and puts chunk 3 (the one with the
// exact number) last — the classic case where dense retrieval misses an exact token.
const similarity = { 0: 0.8, 1: 0.78, 2: 0.76, 4: 0.74, 5: 0.6, 3: 0.4 };
const fakeVectorStore = {
  calls: [],
  async similaritySearchWithScore(query, k) {
    this.calls.push({ query, k });
    return Object.entries(similarity)
      .sort((a, b) => b[1] - a[1])
      .slice(0, k)
      .map(([id, s]) => [chunks[Number(id)], s]);
  },
};

const index = { vectorStore: fakeVectorStore, bm25: new BM25Index(texts), chunks };
const QUERY = "What rental rate did the Rent the Runway PDF trial get?";

describe("retrieve", () => {
  it("vector mode returns the vector top-k, matching the original behaviour", async () => {
    const { results, confidence } = await retrieve(index, QUERY, { mode: "vector", finalK: 4 });
    expect(results.map((r) => r.doc.metadata.chunkId)).toEqual([0, 1, 2, 4]);
    expect(results.every((r) => r.bm25Rank === null)).toBe(true);
    expect(confidence).toBeCloseTo((0.8 + 0.78 + 0.76 + 0.74) / 4);
  });

  it("hybrid mode pulls in the exact-keyword chunk that vector search ranked last", async () => {
    const { results } = await retrieve(index, QUERY, { mode: "hybrid", finalK: 4, candidateK: 3 });
    const ids = results.map((r) => r.doc.metadata.chunkId);
    expect(ids).toContain(3);
    const hit = results.find((r) => r.doc.metadata.chunkId === 3);
    expect(hit.bm25Rank).toBe(1);
    expect(hit.vectorRank).toBe(6); // vector rank still reported, from the full scan
  });

  it("computes confidence from the vector similarity of the chosen chunks, not RRF scores", async () => {
    const { results, confidence } = await retrieve(index, QUERY, { mode: "hybrid", finalK: 4, candidateK: 3 });
    const mean = results.reduce((s, r) => s + similarity[r.doc.metadata.chunkId], 0) / results.length;
    expect(confidence).toBeCloseTo(mean);
    expect(confidence).toBeGreaterThan(0.1); // RRF scores would be ~0.03
  });

  it("scans every chunk with one vector search call", async () => {
    fakeVectorStore.calls.length = 0;
    await retrieve(index, QUERY, { mode: "hybrid" });
    expect(fakeVectorStore.calls).toEqual([{ query: QUERY, k: chunks.length }]);
  });

  it("returns zero confidence when there are no chunks", async () => {
    const empty = { vectorStore: fakeVectorStore, bm25: new BM25Index([]), chunks: [] };
    const store = { async similaritySearchWithScore() { return []; } };
    const { results, confidence } = await retrieve({ ...empty, vectorStore: store }, QUERY);
    expect(results).toEqual([]);
    expect(confidence).toBe(0);
  });
});

describe("getRetrievalMode", () => {
  afterEach(() => {
    delete process.env.RAG_RETRIEVAL;
  });

  it("defaults to hybrid", () => {
    expect(getRetrievalMode()).toBe("hybrid");
  });

  it("can be switched to vector-only for evaluation", () => {
    process.env.RAG_RETRIEVAL = "vector";
    expect(getRetrievalMode()).toBe("vector");
  });

  it("rejects unknown modes instead of silently falling back", () => {
    process.env.RAG_RETRIEVAL = "bm25";
    expect(() => getRetrievalMode()).toThrow(/RAG_RETRIEVAL/);
  });
});
