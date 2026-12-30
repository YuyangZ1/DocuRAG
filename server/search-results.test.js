import { describe, it, expect } from "vitest";
import { extractWebSources, formatSearchResults } from "./search-results.js";
import { buildWebAnswerPrompt } from "./chat-mcp.js";

describe("formatSearchResults", () => {
  it("keeps only title, snippet and link of the top organic results", () => {
    const raw = {
      search_metadata: { id: "abc", total_time_taken: 1.2 },
      ads: [{ title: "Buy now" }],
      organic_results: [
        { title: "PayPal - Wikipedia", snippet: "Founded in 1998...", link: "https://a", position: 1 },
        { title: "PayPal history", snippet: "Originally Confinity...", link: "https://b", position: 2 },
        { title: "Third", snippet: "...", link: "https://c", position: 3 },
      ],
    };

    const text = formatSearchResults(raw, 2);

    expect(text).toBe(
      "[1] PayPal - Wikipedia\nFounded in 1998...\nhttps://a\n\n" +
        "[2] PayPal history\nOriginally Confinity...\nhttps://b",
    );
    expect(text).not.toContain("Buy now");
    expect(text).not.toContain("total_time_taken");
  });

  it("returns an empty string when there are no organic results", () => {
    expect(formatSearchResults({}, 5)).toBe("");
  });
});

describe("extractWebSources", () => {
  it("numbers sources the same way as the text given to the model", () => {
    const raw = {
      organic_results: [
        { title: "First", snippet: "a", link: "https://a" },
        { snippet: "b", link: "https://b" },
        { title: "Third", snippet: "c", link: "https://c" },
      ],
    };

    expect(extractWebSources(raw, 2)).toEqual([
      { id: 1, title: "First", link: "https://a" },
      { id: 2, title: "https://b", link: "https://b" },
    ]);
    expect(formatSearchResults(raw, 2)).toContain("[1] First");
  });

  it("returns an empty list when there are no organic results", () => {
    expect(extractWebSources({}, 5)).toEqual([]);
  });
});

describe("buildWebAnswerPrompt", () => {
  it("includes the user's question alongside the search results", async () => {
    const prompt = await buildWebAnswerPrompt(
      "What did PayPal originally do?",
      "[1] PayPal history\nOriginally Confinity...",
    );

    expect(prompt).toContain("Question: What did PayPal originally do?");
    expect(prompt).toContain("Originally Confinity...");
  });
});
