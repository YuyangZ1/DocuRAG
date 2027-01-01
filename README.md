# DocuRAG

[![CI](https://github.com/YuyangZ1/DocuRAG/actions/workflows/ci.yml/badge.svg)](https://github.com/YuyangZ1/DocuRAG/actions/workflows/ci.yml)
![React 18](https://img.shields.io/badge/React-18-61dafb)
![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933)
![MCP](https://img.shields.io/badge/tools-MCP-8a63d2)

**Ask questions about a PDF and get answers you can check.** DocuRAG finds the relevant passages, adds live web results, and shows the page and links behind every answer.

- **Checkable:** every answer lists the PDF pages, original passages and web links it drew on
- **Complete:** combines your document with live web search in one answer
- **Dependable:** your document is answered on its own, independently of web search
- **Fast to reopen:** uploading the same file again is processed 4.9× faster

### ▶ [Open the live demo](https://docurag-dj3yg5km5q-uc.a.run.app)

No sign-up needed. Click **Try the sample document**, then **ASK**.

[Results](#results) · [How it works in detail](docs/DESIGN.md) · [Run it locally](#run-it-locally)

<p align="center">
  <img src="assets/demo.png" width="900" alt="DocuRAG answers with the company's 24-hour deadline from PDF page 3 and the 72-hour GDPR rule from the web"/>
</p>

One question, two sources: the sample company's own **24-hour** rule comes from page 3 of the PDF, and the **72-hour** GDPR rule comes from the web. Both can be checked on the spot.

<p align="center">
  <img src="assets/web-sources.png" width="900" alt="Links to the web pages behind the answer, starting with Article 33 of the GDPR"/>
</p>

<sub>Actual DocuRAG output. The PDF is a sample policy written for this demo, for a fictional company; the web links are live search results.</sub>

## Features

| Feature | What it does |
|---|---|
| **Document Q&A** | Upload a PDF and ask in plain language |
| **Sources** | Expand any answer to see the PDF page, the original passage and the web links |
| **Hybrid retrieval** | Searches by meaning (vectors) and by exact terms (BM25), then merges both rankings |
| **Web search** | Adds current information from Google results |
| **Side-by-side answers** | Compare the document answer with the web answer |
| **Voice mode** | Ask by speaking and hear the answer |
| **Clear messages** | Scanned, damaged and non-PDF files are recognised, with the reason shown |

## Results

Answers were graded against hand-written reference answers, using live API calls.

| Measure | Result | How it was checked |
|---|---|---|
| Answer correctness | **86.7%** | 25 questions on a 26-page document, mean of 3 full runs |
| Correct when supporting evidence was retrieved | **91%** | 253 of 279 graded answers |
| Repeat document indexing | **4.9× faster** | 924 → 189 ms, mean of 10 paired runs |
| Embedding time on repeat uploads | **94% less** | 784 → 46 ms, same 10 runs |

Answer quality was measured with `gpt-5`. Full method: [`server/eval/RESULTS.md`](server/eval/RESULTS.md).

## Quality checks

| Check | What is verified |
|---|---|
| **101 automated tests** | Run on every push, covering the server and the interface |
| **Continuity tests** | Interruptions to Redis, OpenAI and web search are simulated to confirm users still get a clear response |
| **Source accuracy** | Page numbers are traced from the PDF to the final answer |
| **Input handling** | Empty questions, scanned PDFs and wrong file types get a clear message |
| **Clean install** | Installed, tested and built from a fresh copy of the repository |

## How it works

```
 Upload PDF ─▶ split into passages ─▶ vector index + BM25 index

 Question ─┬─▶ Document: vector + BM25 ─▶ merge ─▶ top 4 passages ─▶ GPT ─┐
           │                                                              ├─▶ combine ─▶ answer + sources
           └─▶ Web: MCP tool ─▶ Google results (SerpAPI) ─▶ GPT ──────────┘
```

- **Two searches, one ranking.** Reciprocal Rank Fusion merges by position, so the two scoring scales never need to match.
- **Content-based cache.** Embeddings are keyed by text, so a renamed file is still recognised.
- **Time limits everywhere.** Every external call has a set limit, which keeps waiting time under control.
- **Replaceable web search.** Search runs behind the Model Context Protocol (MCP), separate from the chat code.

## Run it locally

For developers. To just try DocuRAG, use the [live demo](https://docurag-dj3yg5km5q-uc.a.run.app).

You need Node.js 20+, Redis, and API keys for [OpenAI](https://platform.openai.com/) and [SerpAPI](https://serpapi.com/).

1. **Install**

   ```bash
   npm install --legacy-peer-deps
   cd server && npm install --legacy-peer-deps && cd ..
   ```

2. **Start Redis** (macOS)

   ```bash
   brew install redis && brew services start redis
   ```

3. **Add your keys** in `server/.env`

   ```
   OPENAI_API_KEY=sk-...
   SERPAPI_KEY=...
   ```

4. **Start the app.** It opens in your browser.

   ```bash
   npm run dev
   ```

> [!TIP]
> PDFs with selectable text work best. Ask specific questions, then open **Show sources** to check the original passage.

> [!NOTE]
> Passages are sent to OpenAI and questions to web search, so please use documents you are allowed to share.

## Tech stack

| Layer | Tools |
|---|---|
| Frontend | React 18, Ant Design |
| Backend | Node.js, Express, LangChain, MCP SDK |
| AI and search | OpenAI (`gpt-6.1-terra`, `text-embedding-3-small`), SerpAPI |
| Cache | Redis |
| Tests | Vitest, Jest, GitHub Actions |
| Hosting | Docker, Google Cloud Run |

## Roadmap

- [x] Hybrid retrieval
- [x] PDF page and web sources under every answer
- [x] Time limits for every external service
- [x] Repeatable evaluation of answers, retrieval and speed
- [ ] Questions across multiple documents
- [ ] Streaming answers

## License

Copyright © 2026 Yuyang Zhou. All rights reserved. Published for reading and evaluation; other use requires written permission. See [LICENSE](LICENSE).
