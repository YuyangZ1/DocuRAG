import { describe, it, expect } from "vitest";
import { reciprocalRankFusion, RRF_K } from "./rrf.js";

describe("reciprocalRankFusion", () => {
  it("scores each item as the sum of 1/(k + rank) across lists", () => {
    const fused = reciprocalRankFusion([["a", "b"], ["b"]]);
    const score = Object.fromEntries(fused.map((r) => [r.id, r.score]));
    expect(score.a).toBeCloseTo(1 / (RRF_K + 1));
    expect(score.b).toBeCloseTo(1 / (RRF_K + 2) + 1 / (RRF_K + 1));
  });

  it("ranks an item found by both lists above items found by only one", () => {
    // "c" is only 3rd in each list, but appears in both.
    const fused = reciprocalRankFusion([
      ["a", "x", "c"],
      ["b", "y", "c"],
    ]);
    expect(fused[0].id).toBe("c");
  });

  it("uses only rank, not raw scores, so lists on different scales are comparable", () => {
    // Same ordering → same result regardless of what produced it.
    expect(reciprocalRankFusion([["p", "q"], []]).map((r) => r.id)).toEqual(["p", "q"]);
  });

  it("breaks ties by first appearance (earlier list wins)", () => {
    const fused = reciprocalRankFusion([["vec"], ["kw"]]);
    expect(fused.map((r) => r.id)).toEqual(["vec", "kw"]);
  });

  it("handles numeric ids and empty input", () => {
    expect(reciprocalRankFusion([[3, 1], [1]])[0].id).toBe(1);
    expect(reciprocalRankFusion([])).toEqual([]);
  });
});
