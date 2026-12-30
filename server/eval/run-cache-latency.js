// run-cache-latency.js
// Measures what the Redis embedding cache actually saves, with a fair
// comparison: the SAME document / question run cold (cache flushed) and warm
// (cache populated), back to back, repeated ROUNDS times.
//
// Part 1 — indexing only (no GPT-5): load PDF → split → embed chunks.
//   This is exactly what POST /upload does, and the only step the cache touches.
//   Load/split/embed are timed separately so the embedding share is visible.
// Part 2 — full RAG path for one fixed question: build vector store + answer
//   with GPT-5 (what chat() does), cold vs warm, to show how much of the total
//   the cache can affect once generation is included.
//
// Usage: cd server && node eval/run-cache-latency.js

import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { performance } from "perf_hooks";
import { writeFileSync } from "fs";
import { createClient } from "redis";
import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import {
  EMBEDDING_MODEL,
  getChunkConfig,
  createTextSplitter,
  buildDocIndex,
  answerFromIndex,
} from "../chat.js";
import { CachedEmbeddings, closeEmbeddingCache } from "../cached-embeddings.js";
import { CHAT_MODEL } from "../models.js";
import { qaDataset } from "./qa-dataset.js";
import {
  installUsageTracker,
  usageSummary,
  BudgetExceededError,
} from "./usage-tracker.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "../.env") });

const PDF_PATH = join(__dirname, "../uploads/hbs-lean-startup.pdf");
const OUT_PATH = join(__dirname, "cache-latency-results.json");
const ROUNDS = 10;
const QUESTION = qaDataset.find((q) => q.id === 2); // "What is product-market fit?"
const BUDGET_USD = Number(process.env.EVAL_BUDGET_USD ?? 1);

function stats(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = (sorted.length - 1) / 2;
  const median = (sorted[Math.floor(mid)] + sorted[Math.ceil(mid)]) / 2;
  return {
    n: nums.length,
    mean: Math.round(nums.reduce((a, b) => a + b, 0) / nums.length),
    median: Math.round(median),
    min: Math.round(sorted[0]),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

async function flushEmbeddingCache() {
  const client = createClient({ url: process.env.REDIS_URL || "redis://localhost:6379" });
  await client.connect();
  const keys = await client.keys(`embed:${EMBEDDING_MODEL}:*`);
  if (keys.length > 0) {
    await client.del(keys);
  }
  await client.quit();
  return keys.length;
}

// Silence CachedEmbeddings' per-call log line but keep its hit counts.
async function quietly(fn) {
  const originalLog = console.log;
  let hits = null;
  console.log = (...args) => {
    const m = args.join(" ").match(/cache: (\d+)\/(\d+) hit/);
    if (m) hits = `${m[1]}/${m[2]}`;
    else originalLog(...args);
  };
  try {
    return { result: await fn(), hits };
  } finally {
    console.log = originalLog;
  }
}

async function timeIndexing() {
  let t = performance.now();
  const data = await new PDFLoader(PDF_PATH).load();
  const loadMs = performance.now() - t;

  t = performance.now();
  const docs = await createTextSplitter().splitDocuments(data);
  const splitMs = performance.now() - t;

  const embeddings = new CachedEmbeddings({
    model: EMBEDDING_MODEL,
    apiKey: process.env.OPENAI_API_KEY,
  });
  t = performance.now();
  const { hits } = await quietly(() =>
    embeddings.embedDocuments(docs.map((d) => d.pageContent)),
  );
  const embedMs = performance.now() - t;

  return { loadMs, splitMs, embedMs, totalMs: loadMs + splitMs + embedMs, chunks: docs.length, hits };
}

async function timeRagPath() {
  let t = performance.now();
  const { result: store, hits } = await quietly(() => buildDocIndex(PDF_PATH));
  const buildMs = performance.now() - t;

  t = performance.now();
  const answer = await answerFromIndex(store, QUESTION.question);
  const answerMs = performance.now() - t;

  return { buildMs, answerMs, totalMs: buildMs + answerMs, hits, answer: answer.text };
}

const round = (o) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? Math.round(v) : v]),
  );

function summarizePart1(rounds) {
  const pick = (phase, key) => rounds.map((r) => r[phase][key]);
  const embedSaved = rounds.map((r) => r.cold.embedMs - r.warm.embedMs);
  return {
    cold: {
      loadMs: stats(pick("cold", "loadMs")),
      splitMs: stats(pick("cold", "splitMs")),
      embedMs: stats(pick("cold", "embedMs")),
      totalMs: stats(pick("cold", "totalMs")),
    },
    warm: {
      loadMs: stats(pick("warm", "loadMs")),
      splitMs: stats(pick("warm", "splitMs")),
      embedMs: stats(pick("warm", "embedMs")),
      totalMs: stats(pick("warm", "totalMs")),
    },
    embedSavedPerRoundMs: stats(embedSaved),
    roundsWhereWarmEmbedFaster: embedSaved.filter((d) => d > 0).length,
  };
}

function summarizePart2(rounds) {
  const pick = (phase, key) => rounds.map((r) => r[phase][key]);
  const totalDiff = rounds.map((r) => r.cold.totalMs - r.warm.totalMs);
  return {
    cold: {
      buildMs: stats(pick("cold", "buildMs")),
      answerMs: stats(pick("cold", "answerMs")),
      totalMs: stats(pick("cold", "totalMs")),
    },
    warm: {
      buildMs: stats(pick("warm", "buildMs")),
      answerMs: stats(pick("warm", "answerMs")),
      totalMs: stats(pick("warm", "totalMs")),
    },
    totalSavedPerRoundMs: stats(totalDiff),
    roundsWhereWarmTotalFaster: totalDiff.filter((d) => d > 0).length,
  };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY not set — aborting.");
    process.exitCode = 1;
    return;
  }
  installUsageTracker(BUDGET_USD);

  const output = {
    generatedAt: new Date().toISOString(),
    document: { file: "hbs-lean-startup.pdf", ...getChunkConfig() },
    embeddingModel: EMBEDDING_MODEL,
    generationModel: CHAT_MODEL,
    rounds: ROUNDS,
    question: { id: QUESTION.id, text: QUESTION.question },
    part1Indexing: { rounds: [], summary: null },
    part2RagPath: { rounds: [], summary: null },
    usage: null,
  };
  const save = () => {
    output.usage = usageSummary();
    writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
  };

  // Warm-up: first PDF parse / module load in a fresh process is slower for
  // reasons unrelated to the cache. Do one throwaway pass so round 1 isn't skewed.
  await quietly(() => timeIndexing());

  console.log(`=== Part 1: indexing only, ${ROUNDS} rounds (cold → warm) ===`);
  for (let i = 1; i <= ROUNDS; i += 1) {
    await flushEmbeddingCache();
    const cold = round(await timeIndexing());
    const warm = round(await timeIndexing());
    output.part1Indexing.rounds.push({ round: i, cold, warm });
    console.log(
      `[P1 r${i}] cold embed ${cold.embedMs}ms (${cold.hits}) total ${cold.totalMs}ms | warm embed ${warm.embedMs}ms (${warm.hits}) total ${warm.totalMs}ms`,
    );
  }
  output.part1Indexing.summary = summarizePart1(output.part1Indexing.rounds);
  save();

  console.log(`\n=== Part 2: full RAG path, Q${QUESTION.id}, ${ROUNDS} rounds (cold → warm) ===`);
  try {
    for (let i = 1; i <= ROUNDS; i += 1) {
      await flushEmbeddingCache();
      const cold = round(await timeRagPath());
      const warm = round(await timeRagPath());
      output.part2RagPath.rounds.push({ round: i, cold, warm });
      console.log(
        `[P2 r${i}] cold build ${cold.buildMs}ms + answer ${cold.answerMs}ms = ${cold.totalMs}ms | warm build ${warm.buildMs}ms + answer ${warm.answerMs}ms = ${warm.totalMs}ms | est. $${usageSummary().estimatedCostUsd}`,
      );
      save();
    }
  } catch (err) {
    if (!(err instanceof BudgetExceededError)) throw err;
    console.error(`Stopping Part 2 early: ${err.message}`);
    output.part2RagPath.stoppedEarly = err.message;
  }
  if (output.part2RagPath.rounds.length > 0) {
    output.part2RagPath.summary = summarizePart2(output.part2RagPath.rounds);
  }
  save();

  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify({ part1: output.part1Indexing.summary, part2: output.part2RagPath.summary, usage: output.usage }, null, 2));
  console.log(`\nWritten to ${OUT_PATH}`);
}

main()
  .catch((err) => {
    console.error("Fatal error running cache latency eval:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeEmbeddingCache();
  });
