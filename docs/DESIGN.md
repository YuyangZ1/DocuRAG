# DocuRAG Design Notes

The detail behind the [README](../README.md): how a request flows, where the code lives, and why it is built this way. Measurements are in [`RESULTS.md`](../server/eval/RESULTS.md) and [`HYBRID-RETRIEVAL.md`](../server/eval/HYBRID-RETRIEVAL.md).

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

## Design Decisions

**Chunking** — `RecursiveCharacterTextSplitter` with `chunkSize: 500` and `chunkOverlap: 0` by default (overridable via `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP` for experiments). The recursive splitter prefers natural boundaries (paragraph → sentence → word) over raw character splits. A sweep over overlap 0/50/100 found no accuracy gain — see the [eval writeup](../server/eval/RESULTS.md).

**Embedding cache** — Cache key is `embed:<model>:<sha256(chunk_content)>` with a 7-day TTL. Content-based hashing means caches survive re-uploads, filename changes, and even cross-document chunk reuse; including the model means switching embedding models can't serve stale vectors. Lookups are pipelined (`mGet` / `multi`) to minimize round trips. Redis failures at any step degrade gracefully: can't connect → embed directly; lookup fails → treat everything as a miss; write-back fails → skip caching. Caching is a speedup, not a hard dependency.

**Document index** — A `MemoryVectorStore` and a BM25 index over the same chunks, both built once when a PDF is uploaded and kept per session, so a question only embeds the query and searches. For production scale (>10k chunks), swap in `pgvector`, Pinecone, or a search engine with native hybrid search.

**Hybrid retrieval** — Vector search matches meaning but can miss exact tokens such as names, numbers and acronyms; BM25 matches those literally. Each retriever nominates its top 10 chunks, and Reciprocal Rank Fusion (k = 60) merges the two lists by rank rather than raw score, since cosine similarity (0–1) and BM25 (unbounded) aren't on comparable scales. The top 4 fused chunks go to the chat model. BM25 uses standard parameters (k1 = 1.2, b = 0.75) and the standard NLTK English stopword list; without stopwords, question filler such as "according to this note" dominated the keyword scores. RAG confidence is still the mean *vector* similarity of the chosen chunks, so adding BM25 did not change what the answer-fusion thresholds measure. Each returned source reports its `vectorRank` and `bm25Rank`.

**Uploads** — Saved as `<uuid>.pdf` so two users uploading files with the same name can't overwrite each other.

**Answer fusion** (`hybrid-ranker.js`) — Separate from hybrid retrieval: this step combines the final document *answer* with the web *answer*. Three tiers (document_primary / balanced / web_primary) based on RAG confidence. The thresholds (0.75 / 0.55) were set by hand and look too high against real queries: none of the 25 eval questions reached 0.75, so questions the document can answer may still lean on the web. LLM-based fusion produces a coherent final answer instead of brittle hard-picking.

**Sources** — `/chat` returns the four retrieved passages with their PDF page (`sources`) and the web results with title and link (`webSources`), and the UI lists them under each answer. Web results keep the `[n]` numbering the model sees, so its citations can be matched to a link. The page is the position in the PDF file, which may differ from a printed page number. These are the passages and results the model was given, not proof that each one was used.

**Timeouts** (`timeouts.js`) — Every external call has an upper bound: Redis connect 2 s, embeddings 15 s per attempt with one retry, web search 10 s, document answer 60 s, web answer and fusion 30 s each. GPT limits cover the total time including retries. A stalled web search or fusion falls back to the document answer; a stalled document answer returns an error that the UI shows.

**MCP for web search** — Wrapping SerpAPI as an MCP tool decouples the search backend from the chat orchestrator. The search provider can be replaced inside `mcp-server.js` alone; adding a new tool also needs a call to it in `chat-mcp.js`, which currently calls `search_web` by name.

**Parallel execution** — The RAG and web paths run concurrently with `Promise.allSettled`, so the wait is the slower of the two rather than their sum. If web search or the fusion step fails, the document answer is returned on its own (`strategy: "document_only"`) instead of failing the request. The web path sends the chat model the user's question plus only the title/snippet/link of each result, not SerpAPI's raw JSON.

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
├── docs/
│   └── DESIGN.md              # This file
├── package.json
└── README.md
```

## Future Improvements

- Eval sets for term-heavy documents (manuals, contracts, financial reports) to find where hybrid retrieval pays off
- Cross-encoder reranker on top of hybrid retrieval for higher precision
- Multi-document support with per-document collection namespacing
- Streaming responses for both the candidate answers and the final fused answer
- Evict idle sessions' document indexes (currently held in memory until the server restarts)
- Production-grade vector store (pgvector / Pinecone) for >10k chunks
