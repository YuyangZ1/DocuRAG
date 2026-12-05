// hybrid-retrieval.js
// Picks which document chunks get handed to the LLM for a question.
//
//   mode "vector": top-k by embedding cosine similarity (the original behaviour)
//   mode "hybrid": vector top-N  +  BM25 keyword top-N  →  RRF  →  top-k
//
// Not to be confused with hybrid-ranker.js, which fuses the final *answers*
// from the document and from web search. This file only decides *which chunks*
// the document answer is built from.
//
// RAG confidence is always the mean vector similarity of the chunks finally
// chosen — never the RRF score — so the 0.55 / 0.75 thresholds in
// hybrid-ranker.js keep the meaning they were calibrated with. In "vector"
// mode this is exactly the old top-4 average.

import { reciprocalRankFusion } from "./rrf.js";

export const RETRIEVAL_MODES = ["vector", "hybrid"];
export const DEFAULT_RETRIEVAL_MODE = "hybrid";
export const FINAL_K = 4; // chunks passed to the LLM (unchanged from before)
export const CANDIDATE_K = 10; // chunks each retriever nominates before fusion

export function getRetrievalMode() {
  const mode = process.env.RAG_RETRIEVAL ?? DEFAULT_RETRIEVAL_MODE;
  if (!RETRIEVAL_MODES.includes(mode)) {
    throw new Error(
      `RAG_RETRIEVAL must be one of ${RETRIEVAL_MODES.join(", ")} (got "${mode}")`,
    );
  }
  return mode;
}

/**
 * @param {{ vectorStore, bm25, chunks }} index  From chat.js buildDocIndex().
 *        Every chunk's metadata.chunkId is its position in `chunks`.
 * @param {string} query
 * @returns {Promise<{ results: { doc, similarity, vectorRank, bm25Rank }[], confidence: number }>}
 *          Ranks are 1-based, null when that retriever didn't rank the chunk.
 */
export async function retrieve(
  { vectorStore, bm25, chunks },
  query,
  { mode = getRetrievalMode(), finalK = FINAL_K, candidateK = CANDIDATE_K } = {},
) {
  // Score every chunk by vector similarity. One query embedding either way,
  // and with ~200 chunks the full scan is trivial. Having every chunk's score
  // means BM25-only picks still get a real similarity for the confidence signal.
  const scored = await vectorStore.similaritySearchWithScore(query, chunks.length);
  const vectorRanked = scored.map(([doc]) => doc.metadata.chunkId);
  const similarityById = new Map(scored.map(([doc, s]) => [doc.metadata.chunkId, s]));

  let bm25Ranked = [];
  let chosenIds;
  if (mode === "vector") {
    chosenIds = vectorRanked.slice(0, finalK);
  } else {
    bm25Ranked = bm25.search(query, candidateK).map((r) => r.index);
    chosenIds = reciprocalRankFusion([vectorRanked.slice(0, candidateK), bm25Ranked])
      .slice(0, finalK)
      .map((r) => r.id);
  }

  const rankOf = (list, id) => {
    const i = list.indexOf(id);
    return i === -1 ? null : i + 1;
  };

  const results = chosenIds.map((id) => ({
    doc: chunks[id],
    similarity: similarityById.get(id) ?? 0,
    vectorRank: rankOf(vectorRanked, id),
    bm25Rank: mode === "vector" ? null : rankOf(bm25Ranked, id),
  }));

  const confidence =
    results.length > 0
      ? results.reduce((sum, r) => sum + r.similarity, 0) / results.length
      : 0;

  return { results, confidence };
}
