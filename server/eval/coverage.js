// coverage.js
// Retrieval-quality proxy shared by every eval script: do the retrieved chunks
// contain the hand-checked evidence phrases from qa-dataset.js?
//
// Whitespace is collapsed before matching, because PDF text extraction can emit
// double spaces and line breaks inside a phrase.

export const normalizeText = (s) => s.toLowerCase().replace(/\s+/g, " ");

/**
 * @param {string[]} texts  Retrieved chunk contents.
 * @param {string[]} evidenceKeywords
 * @param {{ normalizeWhitespace?: boolean }} [opts]  false matches the
 *        text exactly as extracted.
 */
export function retrievalCoverage(texts, evidenceKeywords, { normalizeWhitespace = true } = {}) {
  const norm = normalizeWhitespace ? normalizeText : (s) => s.toLowerCase();
  // Normalise each chunk on its own, then join with a character that neither a
  // normalised chunk nor a normalised phrase can contain, so a phrase can never
  // be "found" straddling the boundary between two separate chunks.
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
