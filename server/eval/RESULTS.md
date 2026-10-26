# RAG Evaluation Results

Real evaluation of the RAG path (`server/chat.js`) against the one test document
(`server/uploads/hbs-lean-startup.pdf`, 26 pages / 90,001 chars / 212 chunks at
chunkSize=500, chunkOverlap=0), using 25 hand-written QA pairs grounded in the actual
PDF text (`qa-dataset.js`). No mocking — real OpenAI embedding + `gpt-5` calls, real
Redis cache, real `similaritySearchWithScore` over the real chunked document.

Run: `node eval/run-eval.js` · raw per-question data: `results.json` · generated 2026-09-02.

## Headline numbers

| Metric | Value |
|---|---|
| Queries run | 25 (0 errors) |
| Answer correctness (GPT-5-as-judge vs. reference answer) | **88%** (22/25) |
| Retrieval — avg. evidence-keyword coverage in top-4 context | **61.4%** |
| Retrieval — strict hit rate (all evidence keywords present) | **40%** (10/25) |
| Latency of the RAG path (`chat()`) — mean / p50 / p95 / max | 9.36s / 5.52s / 27.0s / 48.4s |
| Embedding cache hit rate, query 2-25 | **100%** (212/212 chunks every time) |

Latency here is the document path only (load → chunk → embed → retrieve → generate). The
web-search path and the fusion step are not included, so this is **not** end-to-end
`/chat` latency.

Methodology for retrieval scoring: each QA pair has 2-4 short "evidence keyword" phrases
that only appear in the source-document sentence(s) the answer depends on. After
retrieval, the top-4 chunks' text is checked for those phrases (case-insensitive
substring match). This is a coverage/recall proxy, not a hand-labeled chunk-ID recall —
cheap to compute, but it directly answers "did retrieval actually surface the supporting
text, or did the model answer from something else."

## Three findings that came out of the data (not assumed going in)

**1. Every judged-incorrect answer had zero retrieval coverage — retrieval failure is the actual bottleneck, not generation.**
Questions 14, 16, and 21 were the only three judged "incorrect," and all three had
`retrievalCoverage: 0` — the top-4 chunks never contained the supporting sentence at
all. Every question where at least one evidence keyword was retrieved got a "correct"
verdict, even at fairly low coverage (33-67%). With only 25 questions this isn't a
statistically rigorous claim, but the pattern is clean enough to be a real signal: this
system's accuracy ceiling is set by retrieval, not by the LLM's ability to answer from
context it does receive. (Concretely: `chunkOverlap: 0` means a fact split across a
chunk boundary can end up in neither top-4 chunk — a plausible next thing to test.)

**2. The Redis embedding cache works exactly as designed, but this data can't show a latency win.**
Cache hit rate goes from 0% (query 1, cold) to 100% (every query after, 212/212 chunks)
— the caching logic itself is correct and behaves exactly as documented. What this run
*can't* support is a latency number for the cache. The only "cold" sample is question 1,
run once (11.6s); the "warm" figure is the average of 24 *different* questions (9.3s).
`gpt-5` generation time varies from ~3s to 48s between questions, so the gap between
those two numbers is dominated by which question was asked, not by the cache. A later
single run at chunkSize=750/overlap=100 (`results-750-100.json`) shows exactly this:
cold 5.2s vs. warm average 6.4s — the same method would "prove" the cache made things
slower. The defensible claim is "the cache eliminates ~100% of redundant embedding
calls." Measuring its latency effect properly needs the same question run cold and warm,
repeated, plus timing of the embedding step on its own. If latency is the goal, the LLM
call, not the embedding step, is where the next optimization should go.

**3. The hybrid-ranker's confidence thresholds may be miscalibrated against real queries.**
`hybrid-ranker.js` treats confidence ≥0.75 as "trust the document" (`document_primary`).
Across these 25 queries — all answerable directly from the loaded document, with the
correct document loaded — average RAG confidence was 0.56, and only 1 of 25 queries
(0.749, question 3) came close to 0.75; none crossed it. If this holds at larger scale,
`document_primary` would almost never fire in production even when the document
answer is right and complete, meaning the system would lean on web search more than the
design intends. This is worth re-tuning with a labeled eval set per the original
comment in `hybrid-ranker.js` ("thresholds chosen empirically... can be tuned per-corpus
if needed") — this data suggests they should be.

## Follow-up: does chunk overlap fix the retrieval misses?

Finding #1 suggested `chunkOverlap: 0` might be splitting facts across chunk boundaries.
`run-chunking-sweep.js` reruns the same 25 questions through `chat.js` with different
chunk settings (Redis flushed before each run; raw data in `chunking-sweep-results.json`):

| chunkSize / overlap | Runs | Answer accuracy (mean, range) | Avg. coverage | Strict hit rate | Failed in every run |
|---|---|---|---|---|---|
| 500 / 0 (baseline) | 3 | 86.7% (84–88%) | 61.4% | 40% | Q14, Q21 |
| 500 / 50 | 3 | 84.0% (84–84%) | 62.7% | 44% | Q14, Q16, Q21 |
| 500 / 100 | 1 | 84% | 62.7% | 44% | — (single run) |
| 750 / 100 | 1 | 84% | 66.4% | 44% | — (single run, `results-750-100.json`) |

Overlap nudges retrieval coverage up by 1–5 points but doesn't move answer accuracy, and
Q14/Q21 fail under every setting — so boundary splitting is not what's behind those
misses. The baseline's own 84–88% spread across 3 identical runs is as large as any
difference between configs, which is why single-run rows (500/100, 750/100) shouldn't be
compared directly against the 3-run rows.

## An honest caveat about the 88% accuracy number

"Hypothesis-Driven Entrepreneurship: The Lean Startup" (HBS 812-095) is a well-known,
widely-taught business school case. It's plausible `gpt-5` has partial knowledge of its
content from pretraining, independent of whatever gets retrieved. The judge model is
also `gpt-5`. So 88% correctness should be read as "the full pipeline produces correct
answers 88% of the time," not as clean proof that retrieval alone is driving that number
— finding #1 above (100% correctness whenever ≥1 evidence keyword was retrieved, 0%
when none were) is the more defensible piece of evidence that retrieval is actually
doing the work, since it's an internal comparison rather than a comparison to the
model's unknown prior knowledge. A cleaner version of this eval would run the same
questions against an obscure/synthetic document the model couldn't have seen in
training.

## What this eval does not cover

- Throughput / concurrent load (this ran 25 queries sequentially, single-user)
- Multi-document corpora (still just the one 26-page PDF)
- The web-search / hybrid-fusion path (`chat-mcp.js` + `hybrid-ranker.js` fusion) —
  this run only exercises the RAG half directly, not the full `/chat` endpoint
- The server's per-session vector store: the eval calls `chat()`, which rebuilds the
  store for every question on purpose (to exercise the embedding cache). The running
  server builds it once per upload, so its per-question latency skips load/chunk/embed
