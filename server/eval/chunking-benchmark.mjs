#!/usr/bin/env node
import dotenv from "dotenv";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { performance } from "perf_hooks";
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { createClient } from "redis";
import OpenAI from "openai";
import pdfParse from "pdf-parse";
import { qaDataset } from "./qa-dataset.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = join(__dirname, "..");
const PROJECT_DIR = join(SERVER_DIR, "..");
const OUT_DIR = "/private/tmp/docurag-chunk-benchmark";
const PDF_PATH = join(SERVER_DIR, "uploads/hbs-lean-startup.pdf");
const EMBEDDING_MODEL = "text-embedding-3-small";
const TOP_K = 4;
const GENERATION_MODEL = "gpt-5";
const JUDGE_MODEL = "gpt-5";
const WATCH_IDS = new Set([14, 16, 21]);
const CONFIGS = [
  { name: "baseline_500_0", chunkSize: 500, chunkOverlap: 0 },
  { name: "chunk_500_overlap_50", chunkSize: 500, chunkOverlap: 50 },
  { name: "chunk_500_overlap_100", chunkSize: 500, chunkOverlap: 100 },
  { name: "chunk_750_overlap_100", chunkSize: 750, chunkOverlap: 100 },
];
const SEPARATORS = ["\n\n", "\n", " ", ""];
const TTL_SECONDS = 60 * 60 * 24 * 7;

dotenv.config({ path: join(SERVER_DIR, ".env") });

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

function writeCsv(path, rows, fields) {
  const lines = [fields.join(",")];
  for (const row of rows) lines.push(fields.map((f) => csvEscape(row[f])).join(","));
  writeFileSync(path, `${lines.join("\n")}\n`);
}

function quantile(sortedArr, q) {
  const pos = (sortedArr.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return sortedArr[base + 1] !== undefined
    ? sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base])
    : sortedArr[base];
}

function avg(nums) {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function stats(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  return { mean: avg(sorted), median: quantile(sorted, 0.5), min: sorted[0], max: sorted[sorted.length - 1] };
}

function hashText(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function cacheKey(text) {
  return `embed:${EMBEDDING_MODEL}:${hashText(text)}`;
}

async function flushEmbeddingCache(redis) {
  const keys = await redis.keys(`embed:${EMBEDDING_MODEL}:*`);
  if (keys.length > 0) await redis.del(keys);
  return keys.length;
}

function splitRecursive(text, chunkSize, separators = SEPARATORS) {
  if (text.length <= chunkSize) return [text];
  const separator = separators.find((sep) => sep === "" || text.includes(sep)) ?? "";
  if (separator === "") {
    const chunks = [];
    for (let i = 0; i < text.length; i += chunkSize) chunks.push(text.slice(i, i + chunkSize));
    return chunks;
  }
  const pieces = text.split(separator);
  const chunks = [];
  let current = "";
  for (const piece of pieces) {
    const candidate = current ? `${current}${separator}${piece}` : piece;
    if (candidate.length <= chunkSize) {
      current = candidate;
      continue;
    }
    if (current) chunks.push(current);
    if (piece.length > chunkSize) {
      chunks.push(...splitRecursive(piece, chunkSize, separators.slice(separators.indexOf(separator) + 1)));
      current = "";
    } else {
      current = piece;
    }
  }
  if (current) chunks.push(current);
  return chunks.filter((chunk) => chunk.trim().length > 0);
}

function applyOverlap(chunks, overlap) {
  if (overlap <= 0) return chunks;
  return chunks.map((chunk, i) => {
    if (i === 0) return chunk;
    const prefix = chunks[i - 1].slice(-overlap);
    return `${prefix}${chunk}`.slice(0, chunk.length + overlap);
  });
}

function splitText(text, config) {
  return applyOverlap(splitRecursive(text, config.chunkSize), config.chunkOverlap).map((content, i) => ({
    pageContent: content,
    metadata: { chunkIndex: i },
  }));
}

async function embedDocuments(openai, redis, texts) {
  const keys = texts.map(cacheKey);
  let cached = [];
  try {
    cached = await redis.mGet(keys);
  } catch (err) {
    console.warn(`[cache] Redis mGet failed, direct embedding fallback: ${err.message}`);
    const response = await openai.embeddings.create({ model: EMBEDDING_MODEL, input: texts });
    return {
      embeddings: response.data.map((d) => d.embedding),
      cacheInfo: { hits: 0, total: texts.length, pct: 0, fallback: "redis_mget_failed" },
    };
  }

  const embeddings = new Array(texts.length);
  const missTexts = [];
  const missIndices = [];
  for (let i = 0; i < texts.length; i++) {
    if (cached[i]) {
      embeddings[i] = JSON.parse(cached[i]);
    } else {
      missTexts.push(texts[i]);
      missIndices.push(i);
    }
  }

  if (missTexts.length > 0) {
    const response = await openai.embeddings.create({ model: EMBEDDING_MODEL, input: missTexts });
    const multi = redis.multi();
    response.data.forEach((item, j) => {
      const originalIndex = missIndices[j];
      embeddings[originalIndex] = item.embedding;
      multi.set(keys[originalIndex], JSON.stringify(item.embedding), { EX: TTL_SECONDS });
    });
    await multi.exec();
  }

  const hits = texts.length - missTexts.length;
  return { embeddings, cacheInfo: { hits, total: texts.length, pct: Number(((hits / texts.length) * 100).toFixed(1)) } };
}

async function embedQuery(openai, query) {
  const response = await openai.embeddings.create({ model: EMBEDDING_MODEL, input: query });
  return response.data[0].embedding;
}

function cosine(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function similaritySearchWithScore(queryEmbedding, docs, docEmbeddings, k) {
  return docs
    .map((doc, i) => [doc, cosine(queryEmbedding, docEmbeddings[i])])
    .sort((a, b) => b[1] - a[1])
    .slice(0, k);
}

async function generateAnswer(openai, context, question) {
  const prompt = `Use the following pieces of context to answer the question at the end.
If you don't know the answer, just say that you don't know, don't try to make up an answer.
Use three sentences maximum and keep the answer as concise as possible.

${context}
Question: ${question}
Helpful Answer:`;
  const response = await openai.responses.create({ model: GENERATION_MODEL, input: prompt });
  return response.output_text;
}

function extractJson(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function judge(openai, question, referenceAnswer, generatedAnswer) {
  const prompt = `You are grading whether a generated answer is factually consistent with a reference answer, for a document Q&A system.

Question: ${question}

Reference answer (ground truth, from the source document): ${referenceAnswer}

Generated answer (to grade): ${generatedAnswer}

Grade "correct" if the generated answer captures the key facts in the reference answer (wording may differ). Grade "incorrect" if it misses, contradicts, or fabricates the key facts.

Respond with ONLY a JSON object, no other text: {"verdict": "correct" | "incorrect", "reason": "<one short sentence>"}`;
  const response = await openai.responses.create({ model: JUDGE_MODEL, input: prompt });
  const parsed = extractJson(response.output_text);
  if (!parsed || !["correct", "incorrect"].includes(parsed.verdict)) {
    return { verdict: "unparseable", reason: response.output_text?.slice(0, 200) };
  }
  return parsed;
}

function retrievalCoverage(sources, evidenceKeywords) {
  const context = sources.map((s) => s.content).join(" \n ").toLowerCase();
  const matched = evidenceKeywords.filter((k) => context.includes(k.toLowerCase()));
  return {
    matched: matched.length,
    total: evidenceKeywords.length,
    coverage: matched.length / evidenceKeywords.length,
    missingKeywords: evidenceKeywords.filter((k) => !matched.includes(k)),
  };
}

async function runConfig(config, openai, redis, pdfText) {
  console.log(`\n=== CONFIG ${config.name} chunkSize=${config.chunkSize} overlap=${config.chunkOverlap} ===`);
  const flushed = await flushEmbeddingCache(redis);
  console.log(`Flushed ${flushed} cached embedding key(s) for model=${EMBEDDING_MODEL}.`);

  const docs = splitText(pdfText, config);
  const { embeddings: docEmbeddings, cacheInfo: firstCache } = await embedDocuments(
    openai,
    redis,
    docs.map((d) => d.pageContent),
  );
  console.log(`Document chunks=${docs.length}; initial embedding cache ${firstCache.hits}/${firstCache.total} hit (${firstCache.pct}%).`);

  const rows = [];
  for (const item of qaDataset) {
    const startedAt = performance.now();
    const row = {
      config: config.name,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
      id: item.id,
      question: item.question,
      watchCase: WATCH_IDS.has(item.id) ? "yes" : "no",
      chunkCount: docs.length,
      embedCacheHitPct: firstCache.pct,
      embedCacheHits: `${firstCache.hits}/${firstCache.total}`,
    };
    try {
      const queryEmbedding = await embedQuery(openai, item.question);
      const docsWithScores = similaritySearchWithScore(queryEmbedding, docs, docEmbeddings, TOP_K);
      const confidence =
        docsWithScores.length > 0 ? docsWithScores.reduce((sum, [, score]) => sum + score, 0) / docsWithScores.length : 0;
      const context = docsWithScores.map(([doc]) => doc.pageContent).join("\n\n");
      const generatedAnswer = await generateAnswer(openai, context, item.question);
      const judgeVerdict = await judge(openai, item.question, item.referenceAnswer, generatedAnswer);
      const latencyMs = Math.round(performance.now() - startedAt);
      const coverage = retrievalCoverage(
        docsWithScores.map(([doc, score]) => ({ content: doc.pageContent, similarity: score })),
        item.evidenceKeywords,
      );
      Object.assign(row, {
        latencyMs,
        ragConfidence: Number(confidence.toFixed(3)),
        retrievalCoverage: Number(coverage.coverage.toFixed(2)),
        retrievalStrictHit: coverage.coverage === 1 ? 1 : 0,
        missingKeywords: coverage.missingKeywords.join("|"),
        judgeVerdict: judgeVerdict.verdict,
        judgeCorrect: judgeVerdict.verdict === "correct" ? 1 : 0,
        judgeReason: judgeVerdict.reason,
        generatedAnswer,
      });
      console.log(
        `[${config.name}] [${item.id}/${qaDataset.length}] ${latencyMs}ms | retrieval ${(coverage.coverage * 100).toFixed(0)}% | judge ${judgeVerdict.verdict}${WATCH_IDS.has(item.id) ? " | WATCH" : ""}`,
      );
    } catch (err) {
      Object.assign(row, { error: err.message, latencyMs: Math.round(performance.now() - startedAt) });
      console.error(`[${config.name}] [${item.id}/${qaDataset.length}] ERROR: ${err.message}`);
    }
    rows.push(row);
  }
  return rows;
}

function summarizeConfig(config, rows) {
  const ok = rows.filter((r) => !r.error);
  const latency = stats(ok.map((r) => Number(r.latencyMs)));
  const watch = Object.fromEntries(
    ok.filter((r) => WATCH_IDS.has(Number(r.id))).map((r) => [`q${r.id}`, `${Math.round(Number(r.retrievalCoverage) * 100)}%/${r.judgeVerdict}`]),
  );
  return {
    config: config.name,
    chunkSize: config.chunkSize,
    chunkOverlap: config.chunkOverlap,
    queryCount: rows.length,
    errorCount: rows.length - ok.length,
    avgRetrievalCoverage: Number(avg(ok.map((r) => Number(r.retrievalCoverage))).toFixed(3)),
    strictHitRate: Number(avg(ok.map((r) => Number(r.retrievalStrictHit))).toFixed(3)),
    answerAccuracy: Number(avg(ok.map((r) => Number(r.judgeCorrect))).toFixed(3)),
    correct: ok.reduce((sum, r) => sum + Number(r.judgeCorrect), 0),
    total: ok.length,
    meanLatencyMs: Math.round(latency.mean),
    medianLatencyMs: Math.round(latency.median),
    minLatencyMs: Math.round(latency.min),
    maxLatencyMs: Math.round(latency.max),
    avgChunkCount: Number(avg(ok.map((r) => Number(r.chunkCount))).toFixed(1)),
    q14: watch.q14,
    q16: watch.q16,
    q21: watch.q21,
  };
}

function pickBest(summaries) {
  return [...summaries].sort(
    (a, b) =>
      b.answerAccuracy - a.answerAccuracy ||
      b.avgRetrievalCoverage - a.avgRetrievalCoverage ||
      b.strictHitRate - a.strictHitRate ||
      a.medianLatencyMs - b.medianLatencyMs,
  )[0];
}

function writeMarkdown(summaries, best) {
  const lines = [
    "# DocuRAG Chunking Benchmark",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "Scope: independent benchmark script. Main DocuRAG source code was not changed.",
    "",
    "Constants held fixed: same 25 QA dataset, same reference answers/evidence keywords, OpenAI embedding model text-embedding-3-small, top-k=4, same RAG prompt text, GPT-5 generation, GPT-5 judge, same confidence calculation.",
    "",
    "Implementation note: this standalone benchmark avoids the local LangChain import hang by using pdf-parse + OpenAI SDK directly while preserving the measured variables above. Chunking is a local recursive-character splitter equivalent for this test, not an import of server/chat.js.",
    "",
    "| Config | Avg retrieval coverage | Strict hit rate | Answer accuracy | Mean latency | Median latency | Avg chunks | Q14 | Q16 | Q21 |",
    "|---|---:|---:|---:|---:|---:|---:|---|---|---|",
  ];
  for (const s of summaries) {
    lines.push(
      `| ${s.config} (${s.chunkSize}/${s.chunkOverlap}) | ${(s.avgRetrievalCoverage * 100).toFixed(1)}% | ${(s.strictHitRate * 100).toFixed(1)}% | ${(s.answerAccuracy * 100).toFixed(1)}% (${s.correct}/${s.total}) | ${(s.meanLatencyMs / 1000).toFixed(2)}s | ${(s.medianLatencyMs / 1000).toFixed(2)}s | ${s.avgChunkCount} | ${s.q14} | ${s.q16} | ${s.q21} |`,
    );
  }
  lines.push("");
  lines.push(`Best config by accuracy, then retrieval coverage, then strict hit rate, then median latency: **${best.config} (${best.chunkSize}/${best.chunkOverlap})**.`);
  lines.push("");
  lines.push("Watch-case cell format: retrieval coverage / judge verdict.");
  writeFileSync(join(OUT_DIR, "summary.md"), `${lines.join("\n")}\n`);
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY not set; aborting.");
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  const terminalLines = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => {
    const line = args.join(" ");
    terminalLines.push(line);
    originalLog(...args);
  };
  console.error = (...args) => {
    const line = args.join(" ");
    terminalLines.push(line);
    originalError(...args);
  };

  try {
    console.log("DocuRAG chunking benchmark");
    console.log(`project=${PROJECT_DIR}`);
    console.log(`pdf=${PDF_PATH}`);
    console.log(`qa_count=${qaDataset.length}`);
    console.log(`embedding_model=${EMBEDDING_MODEL}`);
    console.log(`generation_model=${GENERATION_MODEL}`);
    console.log(`judge_model=${JUDGE_MODEL}`);
    console.log(`top_k=${TOP_K}`);

    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const redis = createClient({ url: process.env.REDIS_URL || "redis://localhost:6379" });
    await redis.connect();
    const pdfData = await pdfParse(readFileSync(PDF_PATH));
    const pdfText = pdfData.text.trim();
    console.log(`pdf_chars=${pdfText.length}`);

    const rawRows = [];
    for (const config of CONFIGS) rawRows.push(...(await runConfig(config, openai, redis, pdfText)));
    await redis.quit();

    const summaries = CONFIGS.map((config) => summarizeConfig(config, rawRows.filter((r) => r.config === config.name)));
    const best = pickBest(summaries);

    writeCsv(join(OUT_DIR, "raw.csv"), rawRows, [
      "config",
      "chunkSize",
      "chunkOverlap",
      "id",
      "question",
      "watchCase",
      "latencyMs",
      "chunkCount",
      "embedCacheHitPct",
      "embedCacheHits",
      "ragConfidence",
      "retrievalCoverage",
      "retrievalStrictHit",
      "missingKeywords",
      "judgeVerdict",
      "judgeCorrect",
      "judgeReason",
      "generatedAnswer",
      "error",
    ]);
    writeCsv(join(OUT_DIR, "summary.csv"), summaries, [
      "config",
      "chunkSize",
      "chunkOverlap",
      "queryCount",
      "errorCount",
      "avgRetrievalCoverage",
      "strictHitRate",
      "answerAccuracy",
      "correct",
      "total",
      "meanLatencyMs",
      "medianLatencyMs",
      "minLatencyMs",
      "maxLatencyMs",
      "avgChunkCount",
      "q14",
      "q16",
      "q21",
    ]);
    writeMarkdown(summaries, best);

    console.log("\n=== SUMMARY ===");
    console.log("config,chunkSize,overlap,avgRetrievalCoverage,strictHitRate,answerAccuracy,meanLatencyMs,medianLatencyMs,q14,q16,q21");
    for (const s of summaries) {
      console.log(`${s.config},${s.chunkSize},${s.chunkOverlap},${s.avgRetrievalCoverage},${s.strictHitRate},${s.answerAccuracy},${s.meanLatencyMs},${s.medianLatencyMs},${s.q14},${s.q16},${s.q21}`);
    }
    console.log(`best=${best.config} chunkSize=${best.chunkSize} overlap=${best.chunkOverlap}`);
    console.log(`raw_csv=${join(OUT_DIR, "raw.csv")}`);
    console.log(`summary_csv=${join(OUT_DIR, "summary.csv")}`);
    console.log(`summary_md=${join(OUT_DIR, "summary.md")}`);
  } finally {
    writeFileSync(join(OUT_DIR, "terminal-output.log"), `${terminalLines.join("\n")}\n`);
  }
}

main().catch((err) => {
  console.error("Fatal benchmark error:", err);
  process.exit(1);
});
