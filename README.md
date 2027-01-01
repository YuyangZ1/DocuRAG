# DocuRAG – Hybrid RAG Document Q&A

Upload a PDF, ask questions in plain language, and get an answer with the pages and links it was based on. DocuRAG searches the document and the web in parallel, then combines both answers into one.

<p align="center">
  <img src="assets/demo.png" width="900" alt="DocuRAG interface"/>
</p>

## Results

| | |
|---|---|
| **86.7%** | answer correctness on 25 hand-written questions, mean of 3 runs |
| **91%** | correct when supporting evidence was retrieved (253 of 279 graded answers) |
| **4.9× faster** | repeat document indexing with the Redis cache (924 → 189 ms) |
| **94% less** | embedding time on repeat uploads (784 → 46 ms) |
| **78** | automated tests, including simulated outages of each external service |

Answer quality measured with `gpt-5` on a 26-page document, using live API calls. [How it is measured](server/eval/RESULTS.md).

## Features

- **Hybrid retrieval**: vector search for meaning plus BM25 for exact terms, merged with Reciprocal Rank Fusion
- **Document + web answers**: fused by how closely the retrieved passages match the question
- **Checkable sources**: PDF page and passage, plus web links, under every answer
- **Reliable answers**: every external call has a time limit, and the document answer is returned even if web search is unavailable
- **Fast repeat uploads**: a Redis cache reuses embeddings, even if the file is renamed
- **Built-in evaluation**: [repeatable tests](server/eval/RESULTS.md) for answer quality, retrieval and speed
- **Voice mode**: ask by speaking and hear the answer

## How It Works

```
 Upload PDF ─▶ split into chunks ─▶ vector index + BM25 index

 Question ─┬─▶ Document: vector + BM25 ─▶ RRF ─▶ top 4 passages ─▶ GPT ─┐
           │                                                            ├─▶ fuse ─▶ answer + sources
           └─▶ Web: MCP tool ─▶ Google results (SerpAPI) ─▶ GPT ────────┘
```

## Tech Stack

- **Frontend:** React 18, Ant Design
- **Backend:** Node.js, Express, LangChain, Redis, Model Context Protocol (MCP) SDK
- **AI and search:** OpenAI (`gpt-6.1-terra`, `text-embedding-3-small`), SerpAPI
- **Tests:** Vitest, Jest

## Run It Locally

You need Node.js 20+, Redis, and OpenAI and SerpAPI keys.

```bash
# 1. Install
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
- **The document answer comes first.** Users still get an answer from their document when web search is unavailable.
- **Web search sits behind MCP**, so the search provider can change without touching the chat code.

More detail, code layout and future ideas: [`docs/DESIGN.md`](docs/DESIGN.md).

## Roadmap

- [x] **Hybrid retrieval** — vector + BM25 with rank fusion
- [x] **Evaluation** — repeatable tests for answers, retrieval and caching
- [x] **Reliability** — time limits and fallbacks, tested against stalled services
- [x] **Checkable sources** — PDF pages and web links under every answer
- [ ] **Adaptive web search** — search the web only when needed
- [ ] **Broader evaluation** — more document types and models

## License

Copyright © 2026 Yuyang Zhou. All rights reserved.

This code is published for reading and evaluation only; it is not open source. Copying, modifying, redistributing or reusing it, or presenting any part of it as your own work, requires written permission. See [LICENSE](LICENSE).
