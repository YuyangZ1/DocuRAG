# DocuRAG – Hybrid RAG Document Q&A

<p align="center">
  <img src="assets/demo.png" width="900" alt="DocuRAG Interface"/>
</p>

DocuRAG is a full-stack AI application that lets users upload PDF documents and ask natural-language questions about them. It retrieves relevant passages with hybrid retrieval (dense vector search + BM25 keyword search, fused with Reciprocal Rank Fusion), runs a web search in parallel, then fuses the document and web answers using a confidence-based strategy.

This project demonstrates a production-style RAG pipeline: hybrid retrieval, cached embeddings, MCP-based tool integration, parallel execution, explainable answer fusion, and A/B-tested design choices.

---

## Features

- Upload PDF documents through a drag-and-drop UI
- Ask natural-language questions about the document
- **Hybrid retrieval**: vector search (meaning) + BM25 keyword search (exact terms), merged with Reciprocal Rank Fusion
- **Redis-backed embedding cache** to avoid recomputing chunk vectors on every query
- **Hybrid answer fusion** that weighs the document answer against the web-search answer based on RAG confidence
- **MCP (Model Context Protocol)** integration for swappable tools (SerpAPI today, anything tomorrow)
- Parallel execution of RAG and web search, with a document-only fallback if web search fails
- Voice input (speech-to-text) and voice output (text-to-speech) modes

---

## System Architecture

```
                      ┌───────────────────────────┐
   User uploads PDF ─▶│ POST /upload              │
                      │ multer → uploads/<uuid>   │
                      │ build index once:         │
                      │   vector store + BM25     │
                      │ (kept per session)        │
                      └───────────────────────────┘

                      ┌──────────────────────┐
   User asks Q     ──▶│ GET /chat            │
                      └──────────┬───────────┘
                                 │
                ┌────────────────┴─────────────────┐
                │  Promise.allSettled in parallel   │
                ▼                                   ▼
   ┌──── RAG path (chat.js) ─────┐    ┌─── MCP path (chat-mcp.js) ──┐
   │  session's index            │    │  StdioClientTransport →     │
   │   (PDFLoader → chunks →     │    │  mcp-server.js              │
   │    CachedEmbeddings/Redis   │    │    └─ SerpAPI (Google)      │
   │    + BM25, built at upload) │    │       title/snippet/link    │
   │  vector top-10 ─┐           │    │  GPT answers the question   │
   │  BM25 top-10  ──┴─ RRF      │    │  from the results           │
   │         → top-4 chunks      │    │                             │
   │  GPT answers + confidence   │    │                             │
   └─────────────────────────────┘    └─────────────────────────────┘
                │                                   │
                └────────────────┬──────────────────┘
                                 ▼
                  ┌──── Answer Fusion ────────┐
                  │  Confidence ≥ 0.75 →      │
                  │    document_primary       │
                  │  0.55–0.75 → balanced     │
                  │  < 0.55 → web_primary     │
                  │  LLM fuses both answers   │
                  │  (web/fusion failure →    │
                  │   document_only answer)   │
                  └───────────────────────────┘
                                 ▼
                       Final Answer + sources
```

---

## Tech Stack

**Frontend**
- React 18, AntDesign 5
- react-speech-recognition (ASR), speak-tts (TTS)

**Backend**
- Node.js (ES modules), Express
- LangChain (text splitters, vector store, chat models)
- OpenAI API (GPT-6.1 Terra for generation, text-embedding-3-small for embeddings)
- BM25 and Reciprocal Rank Fusion implemented in-house (no extra dependency)
- **Redis** for embedding cache
- **Model Context Protocol (MCP) SDK** for tool integration
- SerpAPI for web search
- multer for file uploads

---

## Project Structure

```
DocuRAG/
├── public/                 # React static assets
├── src/
│   ├── components/
│   │   ├── ChatComponent.js   # Chat input + voice modes
│   │   ├── PdfUploader.js     # Drag-and-drop PDF upload
│   │   └── RenderQA.js        # Final answer + collapsible sources and candidates
│   ├── App.js
│   ├── App.css
│   └── index.css
├── server/
│   ├── server.js              # Express entry, upload + per-session document index
│   ├── answer-question.js     # Parallel RAG + web, fusion, document-only fallback
│   ├── chat.js                # RAG pipeline (load, chunk, index, retrieve, answer)
│   ├── hybrid-retrieval.js    # Vector + BM25 candidates → RRF → top-k chunks
│   ├── bm25.js                # In-memory BM25 keyword index
│   ├── rrf.js                 # Reciprocal Rank Fusion
│   ├── models.js              # Chat model name, set in one place
│   ├── timeouts.js            # Time limits for every external call
│   ├── cached-embeddings.js   # Redis-backed OpenAIEmbeddings subclass
│   ├── hybrid-ranker.js       # Confidence-based answer fusion (document vs. web)
│   ├── chat-mcp.js            # MCP client (consumes search_web tool)
│   ├── mcp-server.js          # MCP server (wraps SerpAPI)
│   ├── search-results.js      # Trims SerpAPI output to title/snippet/link
│   ├── eval/                  # Eval harness, chunking sweep, retrieval A/B, results
│   └── package.json
├── package.json
└── README.md
```

---

## Running the Project

### 1. Install dependencies

The LangChain ecosystem currently has a peer-dependency conflict around `zod` versions; use `--legacy-peer-deps` to bypass it (we don't use the conflicting package).

```bash
# Frontend
npm install --legacy-peer-deps

# Backend
cd server
npm install --legacy-peer-deps
cd ..
```

### 2. Start Redis

```bash
brew install redis           # if not installed
brew services start redis
redis-cli ping               # should return PONG
```

### 3. Configure environment variables

Create `server/.env`:

```
OPENAI_API_KEY=sk-...
SERPAPI_KEY=...
REDIS_URL=redis://localhost:6379
```

Optional: `RAG_RETRIEVAL=vector` switches retrieval back to vector-only (default is `hybrid`).

### 4. Start the app

```bash
npm run dev
```

This runs the React dev server on `http://localhost:3000` and the Express backend on `http://localhost:5001` concurrently.

### 5. Run the tests

```bash
cd server
npm test
```

---

## Design Decisions

**Chunking** — `RecursiveCharacterTextSplitter` with `chunkSize: 500` and `chunkOverlap: 0` by default (overridable via `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP` for experiments). The recursive splitter prefers natural boundaries (paragraph → sentence → word) over raw character splits. A sweep over overlap 0/50/100 found no accuracy gain — see the eval writeup.

**Embedding cache** — Cache key is `embed:<model>:<sha256(chunk_content)>` with a 7-day TTL. Content-based hashing means caches survive re-uploads, filename changes, and even cross-document chunk reuse; including the model means switching embedding models can't serve stale vectors. Lookups are pipelined (`mGet` / `multi`) to minimize round trips. Redis failures at any step degrade gracefully: can't connect → embed directly; lookup fails → treat everything as a miss; write-back fails → skip caching. Caching is a speedup, not a hard dependency.

**Document index** — A `MemoryVectorStore` and a BM25 index over the same chunks, both built once when a PDF is uploaded and kept per session, so a question only embeds the query and searches. For production scale (>10k chunks), swap in `pgvector`, Pinecone, or a search engine with native hybrid search.

**Hybrid retrieval** — Vector search matches meaning but can miss exact tokens such as names, numbers and acronyms; BM25 matches those literally. Each retriever nominates its top 10 chunks, and Reciprocal Rank Fusion (k = 60) merges the two lists by rank rather than raw score, since cosine similarity (0–1) and BM25 (unbounded) aren't on comparable scales. The top 4 fused chunks go to GPT-5. BM25 uses standard parameters (k1 = 1.2, b = 0.75) and the standard NLTK English stopword list; without stopwords, question filler such as "according to this note" dominated the keyword scores. RAG confidence is still the mean *vector* similarity of the chosen chunks, so the answer-fusion thresholds keep their calibrated meaning. Each returned source reports its `vectorRank` and `bm25Rank`.

**Uploads** — Saved as `<uuid>.pdf` so two users uploading files with the same name can't overwrite each other.

**Answer fusion** (`hybrid-ranker.js`) — Separate from hybrid retrieval: this step combines the final document *answer* with the web *answer*. Three tiers (document_primary / balanced / web_primary) based on RAG confidence. Tier thresholds chosen empirically; a labeled eval set would let you tune per-corpus. LLM-based fusion produces a coherent final answer instead of brittle hard-picking.

**Sources** — `/chat` returns the four retrieved passages with their PDF page (`sources`) and the web results with title and link (`webSources`), and the UI lists them under each answer. Web results keep the `[n]` numbering the model sees, so its citations can be matched to a link. The page is the position in the PDF file, which may differ from a printed page number. These are the passages and results the model was given, not proof that each one was used.

**Timeouts** (`timeouts.js`) — Every external call has an upper bound: Redis connect 2 s, embeddings 15 s per attempt with one retry, web search 10 s, document answer 60 s, web answer and fusion 30 s each. GPT limits cover the total time including retries. A stalled web search or fusion falls back to the document answer; a stalled document answer returns an error that the UI shows.

**MCP for web search** — Wrapping SerpAPI as an MCP tool decouples the search backend from the chat orchestrator. Adding more tools (database lookup, email, file system) requires no changes to `chat-mcp.js`.

**Parallel execution** — The RAG and web paths run concurrently with `Promise.allSettled`, so the wait is the slower of the two rather than their sum. If web search or the fusion step fails, the document answer is returned on its own (`strategy: "document_only"`) instead of failing the request. The web path sends GPT-5 the user's question plus only the title/snippet/link of each result, not SerpAPI's raw JSON.

---

## Evaluation

Retrieval and answer quality are measured, not assumed — see [`server/eval/`](server/eval/)
for the harness (25 hand-written QA pairs grounded in the actual test PDF, real OpenAI +
Redis calls, no mocking), [`server/eval/RESULTS.md`](server/eval/RESULTS.md) for the
original writeup, and [`server/eval/HYBRID-RETRIEVAL.md`](server/eval/HYBRID-RETRIEVAL.md)
for the hybrid retrieval A/B test.

> These numbers were measured with `gpt-5`, which OpenAI shut down in December 2026. The app
> now uses `gpt-6.1-terra`; answer correctness and latency have not been re-measured on it yet.

| Metric | Hybrid (default) | Vector-only |
|---|---|---|
| Answer correctness (GPT-5-as-judge, avg. of 3 runs) | 86.7% | 85.3% |
| Retrieval — avg. evidence coverage in top-4 context | 74.0% | 80.0% |
| Retrieval — strict hit rate (all evidence in top-4) | 60% | 68% |

| Metric | Value |
|---|---|
| RAG-path latency — mean / p50 / p95 | 9.4s / 5.5s / 27.0s |
| Embedding cache hit rate (post cold-start) | 100% |
| Document indexing time, cold → warm cache (10 paired runs) | 924 ms → 189 ms (embedding step 784 ms → 46 ms) |

**Hybrid vs. vector-only.** Same PDF, chunking, top-4, prompt and judge; only retrieval
differs, with 3 interleaved runs per mode. The difference is within run-to-run noise:
hybrid consistently fixes one question and breaks another. The test document is
concept-heavy and its key terms are too common to discriminate ("MVP" appears in 28 of
212 chunks), which is where BM25 helps least. Hybrid stays the default because it adds no
measurable latency (median retrieval ~221 ms in both modes, dominated by embedding the
query) and is expected to matter more on term-heavy documents such as manuals and
contracts, which this eval set doesn't yet cover.

**Measurement fix.** The PDF text extractor emits double spaces ("coined  the  term"), so
the original raw substring check could never match 10 of the 56 evidence phrases. The
retrieval numbers above use whitespace-normalized matching within each chunk; the
original writeup reported 61.4% coverage / 40% strict hit rate for the same vector-only
setup. Re-scoring reproduced every original per-question score exactly before applying
the fix. Answer
correctness was unaffected, since it is judged by GPT-5.

Latency covers the document path only, not the full `/chat` request (web search and
fusion aren't included), and was measured before hybrid retrieval was added. The
original writeup also covers the findings the numbers surfaced: every judged-incorrect
answer traced back to missing retrieved evidence (not a generation failure) — 91% of
answers were correct when any evidence was retrieved vs. 10% when none was; the Redis cache
removes ~94% of embedding time and ~80% of indexing time, which is a fixed ~0.7 s and
small next to GPT-5 generation; the answer-fusion confidence thresholds look
miscalibrated against real queries; and neither chunk overlap nor larger chunks improved
accuracy (3 runs per setting).

---

## Environment Notes

- `.env` is excluded via `.gitignore`; never commit secrets
- The PDF uploads in `server/uploads/` are not committed and are wiped on restart in containers

---

## Future Improvements

- Eval sets for term-heavy documents (manuals, contracts, financial reports) to find where hybrid retrieval pays off
- Cross-encoder reranker on top of hybrid retrieval for higher precision
- Multi-document support with per-document collection namespacing
- Streaming responses for both the candidate answers and the final fused answer
- Evict idle sessions' document indexes (currently held in memory until the server restarts)
- Production-grade vector store (pgvector / Pinecone) for >10k chunks

---

## Author

Yuyang Zhou
