# How DocuRAG Works

DocuRAG is built around one idea: **an answer is only useful if you can check it.** This page shows how a question becomes an answer with its sources attached.

## From question to answer

```
 1. UPLOAD      PDF ─▶ passages with page numbers ─▶ vector index + keyword index

 2. SEARCH      Document: meaning + exact terms ─▶ 4 best passages
                Web:      live Google results                          (at the same time)

 3. ANSWER      One answer from the document, one from the web

 4. COMBINE     The closer the document matches, the more it leads

 5. SHOW        Final answer + PDF pages + original passages + web links
```

## What makes it dependable

| Design choice | What it gives you |
|---|---|
| **Sources travel with the answer** | Page numbers are attached when the PDF is read and stay with each passage all the way to the screen |
| **Two ways of searching** | Vector search understands meaning; BM25 matches exact names, numbers and acronyms |
| **Fair ranking** | Reciprocal Rank Fusion combines both searches by position, so each has an equal say |
| **Document and web in parallel** | Live web information is added without waiting for one search to finish before the next |
| **Independent document answer** | Your document is answered on its own, separately from web search, and you can view both answers |
| **Time limits on every service** | Each external call has a set limit, which keeps waiting time under control |
| **Separate sessions** | Each browser has its own session, and every upload gets a unique file name |

## What makes it fast

Passages are indexed once at upload, so each question goes straight to searching. Embeddings are cached in Redis by content, for 7 days, so the same text is reused on the next upload, even in a renamed file.

| | First upload | Repeat upload |
|---|---|---|
| Embedding step | 784 ms | **46 ms** |
| Total indexing | 924 ms | **189 ms** |

Mean of 10 paired runs. More measurements: [Evaluation](../server/eval/RESULTS.md).

## Built to be extended

| To change | Edit |
|---|---|
| Chat model | One line in `server/models.js` |
| Web search provider | `server/mcp-server.js`, a separate Model Context Protocol (MCP) service |
| Time limits | `server/timeouts.js` |
| Passage size | Two environment settings, no code |

## Code map

| Part | Files |
|---|---|
| Interface | `src/components/`: upload, chat and voice, answers with sources |
| API | `server/app.js`, `server/answer-question.js` |
| Document search | `server/chat.js`, `server/hybrid-retrieval.js`, `server/bm25.js`, `server/rrf.js` |
| Web search | `server/chat-mcp.js`, `server/mcp-server.js` |
| Combining answers | `server/hybrid-ranker.js` |
| Cache | `server/cached-embeddings.js` |
| Tests and evaluation | `server/*.test.js`, `src/**/*.test.js`, `server/eval/` |
