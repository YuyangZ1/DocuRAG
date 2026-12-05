// rrf.js
// Reciprocal Rank Fusion: merge several ranked lists into one.
//
// Each item scores sum(1 / (k + rank)) over every list it appears in (rank is
// 1-based). Only positions are used, never raw scores — which is the point:
// cosine similarity (0..1) and BM25 (unbounded) aren't on comparable scales.
// Items ranked well by multiple retrievers rise to the top.
//
// k = 60 is the constant from the original RRF paper (Cormack et al., 2009);
// it damps the gap between rank 1 and rank 2 so one list can't dominate.

export const RRF_K = 60;

/**
 * @param {string[][]} rankedLists  Each list is item ids, best first.
 * @param {number} [k]
 * @returns {{ id: string, score: number }[]}  Best first. Ties keep the order
 *          in which items were first seen (earlier lists win).
 */
export function reciprocalRankFusion(rankedLists, k = RRF_K) {
  const scores = new Map();
  for (const list of rankedLists) {
    list.forEach((id, i) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1));
    });
  }
  // Array.prototype.sort is stable, and Map preserves insertion order.
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}
