import { describe, it, expect } from "vitest";
import { createTextSplitter, EMBEDDING_MODEL } from "./chat.js";

describe("createTextSplitter", () => {
  it("defaults to the baseline chunk size and no overlap", () => {
    const splitter = createTextSplitter();
    expect(splitter.chunkSize).toBe(500);
    expect(splitter.chunkOverlap).toBe(0);
  });

  it("can be configured for evaluation without changing other RAG parameters", () => {
    process.env.RAG_CHUNK_SIZE = "750";
    process.env.RAG_CHUNK_OVERLAP = "100";
    try {
      const splitter = createTextSplitter();
      expect(splitter.chunkSize).toBe(750);
      expect(splitter.chunkOverlap).toBe(100);
    } finally {
      delete process.env.RAG_CHUNK_SIZE;
      delete process.env.RAG_CHUNK_OVERLAP;
    }
  });

  it("splits long text into chunks that respect chunkSize", async () => {
    const splitter = createTextSplitter();
    // 1200 chars of filler, well over one chunk.
    const paragraph = "Lorem ipsum dolor sit amet consectetur. ".repeat(30);

    const chunks = await splitter.splitText(paragraph);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(500);
    }
  });
});

describe("EMBEDDING_MODEL", () => {
  it("is pinned to an explicit OpenAI embedding model, not the library default", () => {
    // @langchain/openai defaults OpenAIEmbeddings to "text-embedding-ada-002"
    // when no model is passed. We pin explicitly so the model used for
    // embedding always matches what's documented (and what cache keys assume).
    expect(EMBEDDING_MODEL).toBe("text-embedding-3-small");
  });
});
