// bm25.js
// Keyword (lexical) search over document chunks, using the Okapi BM25 formula.
//
// Why: dense vector search matches *meaning* but often misses exact tokens —
// acronyms ("MVP"), names ("Eric Ries"), numbers ("5%"). BM25 matches those
// literally. hybrid-retrieval.js fuses the two ranked lists with RRF.
//
// Pure in-memory, no API calls: building the index for ~200 chunks is
// effectively instant, so it is rebuilt alongside the vector store per upload.

// Standard BM25 defaults.
//   k1: how fast repeated occurrences of a term stop adding score (saturation)
//   b:  how much longer-than-average chunks are penalised (length normalisation)
const K1 = 1.2;
const B = 0.75;

// Standard English stopword list (NLTK's, minus contraction fragments). Taken
// as-is rather than hand-picked against the eval set. Without it, question
// filler like "What is ... according to this note?" dominates the score: a
// word that happens to appear in only one chunk ("according") gets a huge IDF
// and drags an irrelevant chunk to rank 1.
export const STOPWORDS = new Set(
  `i me my myself we our ours ourselves you your yours yourself yourselves he him his himself
  she her hers herself it its itself they them their theirs themselves what which who whom this
  that these those am is are was were be been being have has had having do does did doing a an
  the and but if or because as until while of at by for with about against between into through
  during before after above below to from up down in out on off over under again further then
  once here there when where why how all any both each few more most other some such no nor not
  only own same so than too very s t can will just don should now d ll m o re ve y`.split(/\s+/),
);

// Lowercase, split on anything that isn't a letter or digit (Unicode-aware),
// drop stopwords. Whitespace-style tokenization is fine for English PDFs; CJK
// text would need a proper segmenter.
export function tokenize(text) {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !STOPWORDS.has(t));
}

export class BM25Index {
  /**
   * @param {string[]} texts  One string per chunk; result indices refer to this array.
   */
  constructor(texts) {
    this.docCount = texts.length;
    this.termFreqs = []; // per chunk: Map<term, count>
    this.docLengths = [];
    this.docFreq = new Map(); // term -> number of chunks containing it

    for (const text of texts) {
      const tokens = tokenize(text);
      const tf = new Map();
      for (const t of tokens) tf.set(t, (tf.get(t) ?? 0) + 1);
      this.termFreqs.push(tf);
      this.docLengths.push(tokens.length);
      for (const t of tf.keys()) this.docFreq.set(t, (this.docFreq.get(t) ?? 0) + 1);
    }

    const totalLength = this.docLengths.reduce((a, b) => a + b, 0);
    this.avgDocLength = this.docCount > 0 ? totalLength / this.docCount : 0;
  }

  // Rare terms count for more; terms in nearly every chunk count for ~nothing.
  idf(term) {
    const n = this.docFreq.get(term) ?? 0;
    return Math.log(1 + (this.docCount - n + 0.5) / (n + 0.5));
  }

  /**
   * @returns {{ index: number, score: number }[]}  Top-k chunks with score > 0,
   *          best first. Chunks sharing no query term are never returned.
   */
  search(query, k) {
    const queryTerms = [...new Set(tokenize(query))];
    const results = [];

    for (let i = 0; i < this.docCount; i++) {
      const tf = this.termFreqs[i];
      const lengthNorm = 1 - B + B * (this.docLengths[i] / (this.avgDocLength || 1));
      let score = 0;
      for (const term of queryTerms) {
        const f = tf.get(term);
        if (!f) continue;
        score += this.idf(term) * ((f * (K1 + 1)) / (f + K1 * lengthNorm));
      }
      if (score > 0) results.push({ index: i, score });
    }

    results.sort((a, b) => b.score - a.score);
    return results.slice(0, k);
  }
}
