# DocuRAG – Hybrid RAG Document Q&A

<p align="center">
  <img src="assets/demo.png" width="900" alt="DocuRAG Interface"/>
</p>

DocuRAG is a full-stack AI application that lets users upload PDF documents and ask natural-language questions about them. It combines retrieval-augmented generation (RAG) over the uploaded document with parallel web search, then fuses the two answers using a confidence-based hybrid ranking strategy.

This project demonstrates a production-style RAG pipeline: cached embeddings, MCP-based tool integration, parallel execution, and explainable answer fusion.

---

## Features

- Upload PDF documents through a drag-and-drop UI
- Ask natural-language questions about the document
- Retrieval-augmented generation (RAG) with semantic search over chunked content
- **Redis-backed embedding cache** to avoid recomputing chunk vectors on every query
- **Hybrid ranking** that fuses document and web-search answers based on RAG confidence
- **MCP (Model Context Protocol)** integration for swappable tools (SerpAPI today, anything tomorrow)
- Parallel execution of RAG and web search, with a document-only fallback if web search fails
- Voice input (speech-to-text) and voice output (text-to-speech) modes

---

## System Architecture

```
                      ┌───────────────────────────┐
   User uploads PDF ─▶│ POST /upload              │
                      │ multer → uploads/<uuid>   │
                      │ build vector store once   │
                      │ (kept per session)        │
                      └───────────────────────────┘

                      ┌──────────────────────┐
   User asks Q     ──▶│ GET /chat            │
                      └──────────┬───────────┘
                                 │
                ┌────────────────┴─────────────────┐
                │  Promise.allSettled in parallel   │
                ▼                                   ▼
   ┌──── RAG path (chat.js) ────┐    ┌─── MCP path (chat-mcp.js) ──┐
   │  session's vector store     │    │  StdioClientTransport →     │
   │   (PDFLoader → chunks →     │    │  mcp-server.js              │
   │    CachedEmbeddings →       │    │    └─ SerpAPI (Google)      │
   │    Redis, built at upload)  │    │       title/snippet/link    │
   │  similaritySearchWithScore  │    │  GPT-5 answers the question │
   │  GPT-5 answers + confidence │    │  from the results           │
   └─────────────────────────────┘    └─────────────────────────────┘
                │                                   │
                └────────────────┬──────────────────┘
                                 ▼
                  ┌──── Hybrid Ranker ────────┐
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
- LangChain (text splitters, vector store, retrievers, chat models)
- OpenAI API (GPT-5 for generation, text-embedding-3-small for embeddings)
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
│   │   └── RenderQA.js        # Final answer + collapsible candidates
│   ├── App.js
│   ├── App.css
│   └── index.css
├── server/
│   ├── server.js              # Express entry, upload + per-session vector stores
│   ├── answer-question.js     # Parallel RAG + web, fusion, document-only fallback
│   ├── chat.js                # RAG pipeline (load, chunk, embed, retrieve, answer)
│   ├── cached-embeddings.js   # Redis-backed OpenAIEmbeddings subclass
│   ├── hybrid-ranker.js       # Confidence-based answer fusion
│   ├── chat-mcp.js            # MCP client (consumes search_web tool)
│   ├── mcp-server.js          # MCP server (wraps SerpAPI)
│   ├── search-results.js      # Trims SerpAPI output to title/snippet/link
│   ├── eval/                  # Eval harness, chunking sweep, results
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

### 4. Start the app

```bash
npm run dev
```

This runs the React dev server on `http://localhost:3000` and the Express backend on `http://localhost:5001` concurrently.

---

## Design Decisions

**Chunking** — `RecursiveCharacterTextSplitter` with `chunkSize: 500` and `chunkOverlap: 0` by default (overridable via `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP` for experiments). The recursive splitter prefers natural boundaries (paragraph → sentence → word) over raw character splits. A sweep over overlap 0/50/100 found no accuracy gain — see the eval writeup.

**Embedding cache** — Cache key is `embed:<model>:<sha256(chunk_content)>` with a 7-day TTL. Content-based hashing means caches survive re-uploads, filename changes, and even cross-document chunk reuse; including the model means switching embedding models can't serve stale vectors. Lookups are pipelined (`mGet` / `multi`) to minimize round trips. Redis failures at any step degrade gracefully: can't connect → embed directly; lookup fails → treat everything as a miss; write-back fails → skip caching. Caching is a speedup, not a hard dependency.

**Vector store** — `MemoryVectorStore`, built once when a PDF is uploaded and kept per session, so a question only embeds the query and searches. For production scale (>10k chunks), drop in `pgvector` or Pinecone without changing application code.

**Uploads** — Saved as `<uuid>.pdf` so two users uploading files with the same name can't overwrite each other.

**Hybrid ranking strategy** — Three-tier (document_primary / balanced / web_primary) based on average top-k retrieval similarity. Tier thresholds chosen empirically; a labeled eval set would let you tune per-corpus. LLM-based fusion produces a coherent final answer instead of brittle hard-picking.

**MCP for web search** — Wrapping SerpAPI as an MCP tool decouples the search backend from the chat orchestrator. Adding more tools (database lookup, email, file system) requires no changes to `chat-mcp.js`.

**Parallel execution** — The RAG and web paths run concurrently with `Promise.allSettled`, so the wait is the slower of the two rather than their sum. If web search or the fusion step fails, the document answer is returned on its own (`strategy: "document_only"`) instead of failing the request. The web path sends GPT-5 the user's question plus only the title/snippet/link of each result, not SerpAPI's raw JSON.

---

## Evaluation

Retrieval and answer quality are measured, not assumed — see [`server/eval/`](server/eval/)
for the harness (25 hand-written QA pairs grounded in the actual test PDF, real OpenAI +
Redis calls, no mocking) and [`server/eval/RESULTS.md`](server/eval/RESULTS.md) for the
full writeup.

| Metric | Value |
|---|---|
| Answer correctness (GPT-5-as-judge) | 88% (22/25) |
| Retrieval — avg. evidence coverage in top-4 context | 61.4% |
| Retrieval — strict hit rate | 40% |
| RAG-path latency — mean / p50 / p95 | 9.4s / 5.5s / 27.0s |
| Embedding cache hit rate (post cold-start) | 100% |
| Document indexing time, cold → warm cache (10 paired runs) | 924 ms → 189 ms (embedding step 784 ms → 46 ms) |

Latency covers the document path only, not the full `/chat` request (web search and
fusion aren't included). The writeup also covers the findings the numbers surfaced:
every judged-incorrect answer traced back to a retrieval miss (not a generation failure);
the Redis cache removes ~94% of embedding time and ~80% of indexing time, which is a
fixed ~0.7 s and small next to GPT-5 generation; the hybrid-ranker's confidence
thresholds look miscalibrated against real queries; and neither chunk overlap nor larger
chunks improved accuracy (3 runs per setting).

---

## Environment Notes

- `.env` is excluded via `.gitignore`; never commit secrets
- The PDF uploads in `server/uploads/` are not committed and are wiped on restart in containers

---

## Future Improvements

- Multi-document support with per-document collection namespacing
- Cross-encoder reranker on top of dense retrieval for higher precision
- Streaming responses for both the candidate answers and the final fused answer
- Evict idle sessions' vector stores (currently held in memory until the server restarts)
- Production-grade vector store (pgvector / Pinecone) for >10k chunks

---

## Author

Yuyang Zhou
