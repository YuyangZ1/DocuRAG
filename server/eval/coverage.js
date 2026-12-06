// coverage.js
// Retrieval-quality proxy shared by every eval script: do the retrieved chunks
// contain the hand-checked evidence phrases from qa-dataset.js?
//
// Whitespace is collapsed before matching. The PDF text extractor often emits
// double spaces ("coined  the  term"), so a raw substring check can never match
// 10 of the 56 evidence phrases no matter what is retrieved. Fixed 2026-12-06;
// results produced before then used the raw check — see RESULTS.md.

export const normalizeText = (s) => s.toLowerCase().replace(/\s+/g, " ");

/**
 * @param {string[]} texts  Retrieved chunk contents.
 * @param {string[]} evidenceKeywords
 * @param {{ normalizeWhitespace?: boolean }} [opts]  false reproduces the
 *        pre-fix raw check; only rescore-coverage.js uses it, to prove it
 *        re-retrieved the same chunks as the historical runs.
 */
export function retrievalCoverage(texts, evidenceKeywords, { normalizeWhitespace = true } = {}) {
  const norm = normalizeWhitespace ? normalizeText : (s) => s.toLowerCase();
  // Normalise each chunk on its own, then join with a character that neither a
  // normalised chunk nor a normalised phrase can contain, so a phrase can never
  // be "found" straddling the boundary between two separate chunks.
  // (The raw path keeps the original " \n " join, matching the old scripts.)
  const context = normalizeWhitespace
    ? texts.map(norm).join("\u0000")
    : norm(texts.join(" \n "));
  const missingKeywords = evidenceKeywords.filter((k) => !context.includes(norm(k)));
  const matched = evidenceKeywords.length - missingKeywords.length;
  return {
    matched,
    total: evidenceKeywords.length,
    coverage: matched / evidenceKeywords.length,
    missingKeywords,
  };
}
