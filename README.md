# DocuRAG – Hybrid RAG Document Q&A

Upload a PDF, ask questions in plain language, and get an answer with the pages and links it was based on. DocuRAG searches the document and the web in parallel, then combines both answers into one.

<p align="center">
  <img src="assets/demo.png" width="900" alt="DocuRAG interface"/>
</p>

## Features

- **Hybrid retrieval**: vector search for meaning plus BM25 for exact terms, merged with Reciprocal Rank Fusion
- **Document + web answers**: fused by how closely the retrieved passages match the question
- **Checkable sources**: PDF page and passage, plus web links, under every answer
- **Failure handling**: time limits on every external call; if web search fails, you still get the document answer
- **Embedding cache**: Redis cuts re-indexing a document from 924 ms to 189 ms
- **Voice mode**: ask by speaking and hear the answer

## How It Works

```
 Upload PDF ─▶ split into chunks ─▶ vector index + BM25 index

 Question ─┬─▶ Document: vector + BM25 ─▶ RRF ─▶ top 4 passages ─▶ GPT ─┐
           │                                                            ├─▶ fuse ─▶ answer + sources
           └─▶ Web: MCP tool ─▶ Google results (SerpAPI) ─▶ GPT ────────┘
```

## Evaluation

25 hand-written questions on a 26-page business case, 3 runs per mode:

| | Hybrid (default) | Vector only |
|---|---|---|
| Answer correctness | 86.7% | 85.3% |
| Evidence found in the top 4 passages | 74.0% | 80.0% |

- **Hybrid and vector-only performed about the same here**; the gaps are within run-to-run noise. Hybrid stays the default because it adds no measurable delay and should help more on term-heavy documents, which are not tested yet.
- **Retrieval is the bottleneck.** Across 300 graded answers, 91% were correct when any evidence was retrieved and 10% when none was.

These scores cover the document path only and were measured and judged with `gpt-5`, which OpenAI has since shut down. The app now runs on `gpt-6.1-terra` and has not been re-scored yet. Full method and results: [`server/eval/`](server/eval/RESULTS.md).

## Tech Stack

- **Frontend:** React 18, Ant Design
- **Backend:** Node.js, Express, LangChain, Redis, Model Context Protocol (MCP) SDK
- **AI and search:** OpenAI (`gpt-6.1-terra`, `text-embedding-3-small`), SerpAPI
- **Tests:** Vitest, Jest

## Run It Locally

You need Node.js 20+, Redis, and OpenAI and SerpAPI keys.

```bash
# 1. Install (the flag works around a zod version conflict in LangChain)
npm install --legacy-peer-deps
cd server && npm install --legacy-peer-deps && cd ..

# 2. Start Redis (macOS)
brew install redis && brew services start redis
```

Then create `server/.env`:

```
OPENAI_API_KEY=sk-...
SERPAPI_KEY=...
REDIS_URL=redis://localhost:6379
```

```bash
# 3. Start the app at http://localhost:3000
npm run dev

# Run the backend tests
cd server && npm test
```

## Key Design Choices

- **Merge by rank, not score.** Vector and BM25 scores use different scales, so RRF combines positions instead.
- **Cache by content.** Embedding keys hash the text and model name, so re-uploading or renaming a file still hits the cache.
- **The document answer comes first.** Web search and fusion can fail without failing the request.
- **Web search sits behind MCP**, so the search provider can change without touching the chat code.

More detail, code layout and future ideas: [`docs/DESIGN.md`](docs/DESIGN.md).

## Roadmap

- [x] **Hybrid retrieval** — vector + BM25, compared against vector-only
- [x] **Reliability** — time limits and fallbacks, tested against stalled services
- [x] **Checkable sources** — PDF pages and web links under every answer
- [ ] **Smarter web search** — search only when the document can't answer
- [ ] **Broader evaluation** — more document types, re-scored on the current model

## License

Copyright © 2026 Yuyang Zhou. All rights reserved.

This code is published for reading and evaluation only; it is not open source. Copying, modifying, redistributing or reusing it, or presenting any part of it as your own work, requires written permission. See [LICENSE](LICENSE).
