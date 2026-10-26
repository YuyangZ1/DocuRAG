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
repeated, plus timing of the embedding step on its own — done in the follow-up below.
If latency is the goal, the LLM call, not the embedding step, is where the next
optimization should go.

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

## Follow-up: measuring the cache's latency effect properly

Finding #2 above says the original run couldn't support a latency number. This follow-up
measures it with a paired design instead (`run-cache-latency.js`, run 2026-10-26, raw
data in `cache-latency-results.json`, console log in `cache-latency.log`).

**Method.** Same document (500/0 chunking, 212 chunks), same process, 10 rounds. Each
round: flush the Redis embedding keys, run once **cold**, then immediately run the exact
same thing again **warm**. One untimed warm-up pass first, so first-call module/PDF
parsing overhead doesn't land in round 1. Two things were measured:

- **Part 1 — indexing only** (no GPT-5): load PDF → split → embed all chunks, each step
  timed separately. This is exactly what `POST /upload` now does, and the only step the
  cache touches.
- **Part 2 — RAG path for one fixed question** (Q2, "What is product-market fit?"):
  build the vector store + retrieve + answer with GPT-5, i.e. what `chat()` does.

**Part 1 results — indexing (mean over 10 rounds; median in brackets)**

| Step | Cold (cache flushed) | Warm (212/212 hits) |
|---|---|---|
| Load PDF | 139 ms (129) | 141 ms (129) |
| Split into chunks | 2 ms (2) | 2 ms (2) |
| **Embed chunks** | **784 ms (675)** | **46 ms (42)** |
| **Total indexing** | **924 ms (793)** | **189 ms (175)** |

Warm was faster in 10/10 rounds. The cache cuts the embedding step by ~94% (784 → 46 ms)
and total indexing time by ~80% (≈4.9×), because once embedding is gone what's left is
mostly PDF parsing, which the cache doesn't affect.

**Part 2 results — one question, full RAG path (mean; median in brackets)**

| | Cold | Warm |
|---|---|---|
| Build vector store | 852 ms (773) | 202 ms (200) |
| GPT-5 answer | 2,680 ms (2,643) | 2,618 ms (2,440) |
| **Total** | **3,532 ms (3,520)** | **2,820 ms (2,640)** |

Warm was faster in 9/10 rounds (saving ~0.7 s on average); in the remaining round GPT-5
happened to take 1.3 s longer on the warm call, which outweighed the cache saving.

**How to read this.**
- The cache saves a fixed ~0.6–0.7 s per index build. How much that matters depends
  entirely on how long GPT-5 takes: Q2 has a short answer (~2.6 s generation), so here the
  saving is ~20% of the RAG path. Across the 25-question set, mean RAG-path latency was
  9.4 s, so for a typical question the same 0.7 s is under 10%. The 20% figure is
  specific to this short question and shouldn't be generalized.
- Since the server now builds the vector store once per upload (not per question),
  per-question latency no longer includes indexing at all. Where the cache now pays off
  is at upload time — re-uploading a document, or re-indexing after a server restart —
  which is exactly the Part 1 number.
- Estimated GPT-5 spend for this run: ~$0.07 (20 calls), tracked by `usage-tracker.js`.

## Follow-up: does chunk overlap fix the retrieval misses?

Finding #1 suggested `chunkOverlap: 0` might be splitting facts across chunk boundaries.
`run-chunking-sweep.js` reruns the same 25 questions through `chat.js` with different
chunk settings, 3 runs per setting (Redis flushed before each run; raw data in
`chunking-sweep-results.json`).

**Run history.** 500/0 and 500/50 (3 runs each) and the first runs of 500/100 and 750/100
were done on 2026-09-08 (the first 750/100 run via `run-eval.js`, imported from
`results-750-100.json`). The 2nd and 3rd runs of 500/100 and 750/100 were added on
2026-10-26 with `--append --configs 500_100,750_100 --runs 2` (log in
`chunking-topup.log`; estimated GPT-5 spend ~$0.63 for 200 calls). Same code path, same
questions, same judge prompt.

| chunkSize / overlap | Runs | Answer accuracy (mean, range) | Avg. coverage | Strict hit rate | Failed in every run |
|---|---|---|---|---|---|
| 500 / 0 (baseline) | 3 | 86.7% (84–88%) | 61.4% | 40% | Q14, Q21 |
| 500 / 50 | 3 | 84.0% (84–84%) | 62.7% | 44% | Q14, Q16, Q21 |
| 500 / 100 | 3 | 85.3% (84–88%) | 62.7% | 44% | Q14, Q21 |
| 750 / 100 | 3 | 84.0% (84–84%) | 66.4% | 44% | Q1, Q3, Q21 |

What the data says:
- **No setting beats the baseline on accuracy.** Every config lands in 84–88%, which is
  the same spread the baseline shows across 3 identical runs — config differences are
  within run-to-run noise.
- **Retrieval moves a little, deterministically.** Coverage is identical across the 3
  runs of each config (retrieval has no randomness; the run-to-run variation is all in
  GPT-5 generation and judging). Overlap lifts coverage 61.4% → 62.7% and strict hit
  rate 40% → 44%; bigger chunks lift coverage to 66.4%, but none of it shows up as more
  correct answers.
- **Bigger chunks trade failures rather than remove them.** 750/100 fixes Q14 (fails in
  every run of every 500-size config) but newly fails Q1 and Q3 in every run. Q21 fails
  under every setting. So the remaining misses aren't caused by facts being split at
  chunk boundaries; better retrieval (e.g. a reranker or hybrid keyword search) is the
  more promising next step than further chunk tuning.
- Latency isn't compared across configs here: the runs were done on different days, and
  GPT-5 response time varied between those days more than chunking could affect it.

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
