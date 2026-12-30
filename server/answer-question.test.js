import { describe, it, expect, vi } from "vitest";
import { answerQuestion } from "./answer-question.js";

const ragResp = { text: "doc answer", confidence: 0.6, sources: [{ content: "passage", page: 3 }] };
const webResp = {
  text: "web answer",
  sources: [{ id: 1, title: "A page", link: "https://example.com" }],
};
const fusedResp = {
  finalAnswer: "fused answer",
  strategy: "balanced",
  ragWeight: 0.5,
  webWeight: 0.5,
  confidence: 0.6,
};

describe("answerQuestion", () => {
  it("fuses both answers when both paths succeed", async () => {
    const fuse = vi.fn(async () => fusedResp);
    const result = await answerQuestion("q", {
      rag: async () => ragResp,
      web: async () => webResp,
      fuse,
    });

    expect(fuse).toHaveBeenCalledWith("q", ragResp, webResp);
    expect(result).toMatchObject({
      finalAnswer: "fused answer",
      strategy: "balanced",
      ragAnswer: "doc answer",
      mcpAnswer: "web answer",
      sources: ragResp.sources,
      webSources: webResp.sources,
    });
  });

  it("returns the document answer when web search fails", async () => {
    const fuse = vi.fn();
    const result = await answerQuestion("q", {
      rag: async () => ragResp,
      web: async () => {
        throw new Error("MCP server crashed");
      },
      fuse,
    });

    expect(fuse).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      finalAnswer: "doc answer",
      strategy: "document_only",
      ragWeight: 1,
      webWeight: 0,
      mcpAnswer: null,
      sources: ragResp.sources,
      webSources: [],
    });
  });

  it("returns the document answer when the fusion step fails", async () => {
    const result = await answerQuestion("q", {
      rag: async () => ragResp,
      web: async () => webResp,
      fuse: async () => {
        throw new Error("rate limited");
      },
    });

    expect(result).toMatchObject({
      finalAnswer: "doc answer",
      strategy: "document_only",
      mcpAnswer: "web answer",
      sources: ragResp.sources,
      webSources: webResp.sources,
    });
  });

  it("fails the request when the document path fails", async () => {
    await expect(
      answerQuestion("q", {
        rag: async () => {
          throw new Error("PDF parse error");
        },
        web: async () => webResp,
        fuse: async () => fusedResp,
      }),
    ).rejects.toThrow("PDF parse error");
  });
});
