// Runs the real /chat pipeline (PDF -> chunks -> retrieval -> answer -> fusion)
// with stand-ins only at the network edge: a local server in place of the OpenAI
// API, an in-memory MCP server in place of SerpAPI, and fake embedding vectors.
// Any of them can be told to stall, so the timeouts here really elapse.
import { createServer } from "http";
import { mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenAIEmbeddings } from "@langchain/openai";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { answerQuestion } from "./answer-question.js";
import { answerFromIndex, buildDocIndex } from "./chat.js";
import chatMCP from "./chat-mcp.js";
import { hybridRank } from "./hybrid-ranker.js";

// Same code, shorter limits. Each differs, so an error names the limit that fired.
vi.mock("./timeouts.js", async (importOriginal) => ({
  ...(await importOriginal()),
  MCP_TOOL_TIMEOUT_MS: 300,
  WEB_ANSWER_TIMEOUT_MS: 400,
  FUSION_TIMEOUT_MS: 500,
  DOCUMENT_ANSWER_TIMEOUT_MS: 600,
}));

const stalled = new Set(); // any of: "document", "web", "fusion", "search"
const webSources = [{ id: 1, title: "A page", link: "https://example.com" }];

vi.mock("@modelcontextprotocol/sdk/client/stdio.js", () => ({
  StdioClientTransport: class {
    constructor() {
      return connectSearchServer();
    }
  },
}));

function connectSearchServer() {
  const server = new McpServer({ name: "fake-search", version: "1.0.0" });
  server.registerTool(
    "search_web",
    { inputSchema: { query: z.string(), num: z.number().optional() } },
    async () => {
      if (stalled.has("search")) await new Promise(() => {});
      return {
        content: [{ type: "text", text: "[1] A page\nhttps://example.com" }],
        structuredContent: { sources: webSources },
      };
    },
  );
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  server.connect(serverSide);
  return clientSide;
}

// Which step a request belongs to, from the opening words of its prompt.
function stepOf(body) {
  if (body.includes("Use the following pieces of context")) return "document";
  if (body.includes("using the web search results below")) return "web";
  if (body.includes("hybrid answer-ranking system")) return "fusion";
  throw new Error("Unrecognised prompt");
}

const pages = [
  "Shipping usually takes five business days within the country.",
  "Batteries are covered by a warranty for twelve months.",
  "Refunds are issued within thirty days of purchase.",
];

// A minimal PDF with one line of text per page.
function makePdf(texts) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${texts.length} /Kids [${texts.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  texts.forEach((text, i) => {
    const stream = `BT /F1 12 Tf 50 700 Td (${text}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });

  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${offset} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return pdf;
}

// Texts that share words get similar vectors.
function fakeVector(text) {
  const vector = new Array(64).fill(0.01);
  for (const word of text.toLowerCase().match(/[a-z]{4,}/g) ?? []) {
    let hash = 0;
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 64;
    vector[hash] += 1;
  }
  return vector;
}

describe("/chat pipeline when a service stalls", () => {
  let openai;
  let dir;
  let index;

  const ask = () =>
    answerQuestion("When are refunds issued?", {
      rag: (q) => answerFromIndex(index, q),
      web: chatMCP,
      fuse: hybridRank,
    });

  beforeAll(async () => {
    openai = createServer((req, res) => {
      let body = "";
      req.on("data", (data) => (body += data));
      req.on("end", () => {
        const step = stepOf(body);
        if (stalled.has(step)) return; // accept the request, never answer
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            id: "1",
            object: "chat.completion",
            model: "fake",
            choices: [
              {
                index: 0,
                finish_reason: "stop",
                message: { role: "assistant", content: `${step} answer` },
              },
            ],
          }),
        );
      });
    });
    await new Promise((resolve) => openai.listen(0, "127.0.0.1", resolve));

    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("OPENAI_BASE_URL", `http://127.0.0.1:${openai.address().port}/v1`);
    // Port 1 has nothing listening, so test vectors never reach a real cache.
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:1");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(OpenAIEmbeddings.prototype, "embedDocuments").mockImplementation(async (texts) =>
      texts.map(fakeVector),
    );
    vi.spyOn(OpenAIEmbeddings.prototype, "embedQuery").mockImplementation(async (text) =>
      fakeVector(text),
    );

    dir = await mkdtemp(join(tmpdir(), "docurag-test-"));
    await writeFile(join(dir, "three-pages.pdf"), makePdf(pages));
    index = await buildDocIndex(join(dir, "three-pages.pdf"));
  });

  beforeEach(() => {
    stalled.clear();
    console.warn.mockClear();
  });

  afterAll(async () => {
    openai.closeAllConnections();
    await new Promise((resolve) => openai.close(resolve));
    await rm(dir, { recursive: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  // Every passage must carry the number of the page its text is really on.
  function expectRealPages(sources) {
    expect(sources).toHaveLength(pages.length);
    for (const source of sources) {
      expect(source.page).toBe(pages.indexOf(source.content.trim()) + 1);
    }
    expect(sources[0].page).toBe(3); // the refund passage ranks first
  }

  it("returns the fused answer with pages and web links when all is well", async () => {
    const result = await ask();
    expect(result.finalAnswer).toBe("fusion answer");
    expect(result.webSources).toEqual(webSources);
    expectRealPages(result.sources);
  });

  it.each([
    ["search", /timed out/i],
    ["web", "Web answer timed out after 0.4s"],
  ])("returns the document answer with pages when %s stalls", async (step, reason) => {
    stalled.add(step);
    const result = await ask();
    expect(result).toMatchObject({
      finalAnswer: "document answer",
      strategy: "document_only",
      mcpAnswer: null,
      webSources: [],
    });
    expectRealPages(result.sources);
    expect(console.warn.mock.calls.flat().join(" ")).toMatch(reason);
  });

  it("returns the document answer with pages when fusion stalls", async () => {
    stalled.add("fusion");
    const result = await ask();
    expect(result).toMatchObject({
      finalAnswer: "document answer",
      strategy: "document_only",
      mcpAnswer: "web answer",
      webSources,
    });
    expectRealPages(result.sources);
    expect(console.warn.mock.calls.flat().join(" ")).toMatch("Answer fusion timed out after 0.5s");
  });

  it("fails with a clear error when the document answer stalls", async () => {
    stalled.add("document");
    await expect(ask()).rejects.toThrow("Document answer timed out after 0.6s");
  });
});
