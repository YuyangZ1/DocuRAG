// Run the real server/chat.js RAG pipeline across chunking configs.
//
// Usage: cd server && node eval/run-chunking-sweep.js
//   Full sweep: every config × RUNS_PER_CONFIG, overwriting the results file.
//
// Top up selected configs, keeping the runs already in the results file:
//   node eval/run-chunking-sweep.js --append --configs 500_100,750_100 --runs 2
// Fold a single run-eval.js result file in as one run of a config:
//   --import 750_100=eval/results-750-100.json
// EVAL_BUDGET_USD caps estimated GPT-5 spend for the invocation (see usage-tracker.js).

import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join, resolve } from "path";
import { performance } from "perf_hooks";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { createClient } from "redis";
import { ChatOpenAI } from "@langchain/openai";
import chat, { EMBEDDING_MODEL } from "../chat.js";
import { closeEmbeddingCache } from "../cached-embeddings.js";
import { qaDataset } from "./qa-dataset.js";
import {
  installUsageTracker,
  usageSummary,
  BudgetExceededError,
} from "./usage-tracker.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "../.env") });

const PDF_PATH = join(__dirname, "../uploads/hbs-lean-startup.pdf");
const OUT_PATH = join(__dirname, "chunking-sweep-results.json");
const RUNS_PER_CONFIG = 3;
const CONFIGS = [
  { name: "500_0", chunkSize: 500, chunkOverlap: 0 },
  { name: "500_50", chunkSize: 500, chunkOverlap: 50 },
  { name: "500_100", chunkSize: 500, chunkOverlap: 100 },
  { name: "750_100", chunkSize: 750, chunkOverlap: 100 },
];

function quantile(sortedArr, q) {
  const pos = (sortedArr.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sortedArr[base + 1] !== undefined) {
    return sortedArr[base] + rest * (sortedArr[base + 1] - sortedArr[base]);
  }
  return sortedArr[base];
}

function mean(nums) {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function range(nums) {
  return {
    min: Math.min(...nums),
    max: Math.max(...nums),
  };
}

function stats(nums) {
  const sorted = [...nums].sort((a, b) => a - b);
  return {
    mean: mean(sorted),
    median: quantile(sorted, 0.5),
    min: sorted[0],
    max: sorted[sorted.length - 1],
  };
}

async function withCapturedCacheLog(fn) {
  const originalLog = console.log;
  let captured = null;
  console.log = (...args) => {
    const line = args.join(" ");
    if (line.includes("[CachedEmbeddings]")) {
      const m = line.match(/cache: (\d+)\/(\d+) hit \(([\d.]+)%\)/);
      if (m) {
        captured = { hits: Number(m[1]), total: Number(m[2]), pct: Number(m[3]) };
      }
    } else {
      originalLog(...args);
    }
  };
  try {
    const result = await fn();
    return { result, cacheInfo: captured };
  } finally {
    console.log = originalLog;
  }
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

function extractJson(text) {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

async function judge(judgeModel, question, referenceAnswer, generatedAnswer) {
  const prompt = `You are grading whether a generated answer is factually consistent with a reference answer, for a document Q&A system.

Question: ${question}

Reference answer (ground truth, from the source document): ${referenceAnswer}

Generated answer (to grade): ${generatedAnswer}

Grade "correct" if the generated answer captures the key facts in the reference answer (wording may differ). Grade "incorrect" if it misses, contradicts, or fabricates the key facts.

Respond with ONLY a JSON object, no other text: {"verdict": "correct" | "incorrect", "reason": "<one short sentence>"}`;

  const response = await judgeModel.invoke(prompt);
  const parsed = extractJson(response.content);
  if (!parsed || !["correct", "incorrect"].includes(parsed.verdict)) {
    return { verdict: "unparseable", reason: response.content?.slice(0, 200) };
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

function summarizeRun(config, runIndex, results, totalWallMs) {
  const ok = results.filter((r) => !r.error);
  const latencies = ok.map((r) => r.latencyMs);
  const retrievalCoverageAvg = mean(ok.map((r) => r.retrievalCoverage));
  const retrievalStrictHitRate = mean(ok.map((r) => r.retrievalStrictHit));
  const correct = ok.filter((r) => r.judgeVerdict === "correct").length;

  return {
    config: config.name,
    chunkSize: config.chunkSize,
    chunkOverlap: config.chunkOverlap,
    runIndex,
    queryCount: qaDataset.length,
    errorCount: results.length - ok.length,
    retrievalCoverage: Number(retrievalCoverageAvg.toFixed(3)),
    strictHitRate: Number(retrievalStrictHitRate.toFixed(3)),
    answerAccuracy: Number((correct / ok.length).toFixed(3)),
    correct,
    total: ok.length,
    medianLatencyMs: Math.round(stats(latencies).median),
    latencyMs: stats(latencies),
    failedQuestionIds: ok.filter((r) => r.judgeVerdict !== "correct").map((r) => r.id),
    totalWallClockMs: Math.round(totalWallMs),
  };
}

function summarizeConfigs(runSummaries) {
  return CONFIGS.map((config) => {
    const runs = runSummaries.filter((r) => r.config === config.name);
    if (runs.length === 0) {
      return {
        config: config.name,
        chunkSize: config.chunkSize,
        chunkOverlap: config.chunkOverlap,
        runs: 0,
        avgAnswerAccuracy: null,
        answerAccuracyRange: null,
        avgRetrievalCoverage: null,
        retrievalCoverageRange: null,
        avgStrictHitRate: null,
        strictHitRateRange: null,
        avgMedianLatencyMs: null,
        medianLatencyRangeMs: null,
        persistentFailedQuestionIds: [],
        failedQuestionIdsByRun: [],
      };
    }

    const accuracies = runs.map((r) => r.answerAccuracy);
    const coverages = runs.map((r) => r.retrievalCoverage);
    const strictHits = runs.map((r) => r.strictHitRate);
    const medianLatencies = runs.map((r) => r.medianLatencyMs);
    const failedSets = runs.map((r) => new Set(r.failedQuestionIds));
    const persistentFailedQuestionIds = qaDataset
      .map((q) => q.id)
      .filter((id) => failedSets.every((set) => set.has(id)));

    return {
      config: config.name,
      chunkSize: config.chunkSize,
      chunkOverlap: config.chunkOverlap,
      runs: runs.length,
      avgAnswerAccuracy: Number(mean(accuracies).toFixed(3)),
      answerAccuracyRange: range(accuracies),
      avgRetrievalCoverage: Number(mean(coverages).toFixed(3)),
      retrievalCoverageRange: range(coverages),
      avgStrictHitRate: Number(mean(strictHits).toFixed(3)),
      strictHitRateRange: range(strictHits),
      avgMedianLatencyMs: Math.round(mean(medianLatencies)),
      medianLatencyRangeMs: range(medianLatencies),
      persistentFailedQuestionIds,
      failedQuestionIdsByRun: runs.map((r) => ({
        runIndex: r.runIndex,
        failedQuestionIds: r.failedQuestionIds,
      })),
    };
  });
}

function parseArgs(argv) {
  const args = { append: false, configs: null, runs: null, imports: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--append") args.append = true;
    else if (flag === "--configs") args.configs = argv[++i].split(",");
    else if (flag === "--runs") args.runs = Number(argv[++i]);
    else if (flag === "--import") args.imports.push(argv[++i].split("="));
    else throw new Error(`Unknown argument: ${flag}`);
  }
  return args;
}

function isCreditExhaustedError(err) {
  return err?.message?.includes("You have no credits remaining");
}

async function runOne(config, runIndex, judgeModel) {
  process.env.RAG_CHUNK_SIZE = String(config.chunkSize);
  process.env.RAG_CHUNK_OVERLAP = String(config.chunkOverlap);

  console.log(
    `\n=== ${config.name} run ${runIndex} chunkSize=${config.chunkSize} chunkOverlap=${config.chunkOverlap} ===`,
  );
  const flushed = await flushEmbeddingCache();
  console.log(`Flushed ${flushed} cached embedding key(s).`);

  const results = [];
  const startAll = performance.now();

  for (const item of qaDataset) {
    const startedAt = performance.now();
    let record = { id: item.id, question: item.question };

    try {
      const { result: ragResult, cacheInfo } = await withCapturedCacheLog(() =>
        chat(PDF_PATH, item.question),
      );
      const latencyMs = performance.now() - startedAt;
      const coverage = retrievalCoverage(ragResult.sources, item.evidenceKeywords);
      const judgeVerdict = await judge(
        judgeModel,
        item.question,
        item.referenceAnswer,
        ragResult.text,
      );

      record = {
        ...record,
        latencyMs: Math.round(latencyMs),
        embedCacheHitPct: cacheInfo ? cacheInfo.pct : null,
        embedCacheHits: cacheInfo ? `${cacheInfo.hits}/${cacheInfo.total}` : null,
        ragConfidence: Number(ragResult.confidence.toFixed(3)),
        retrievalCoverage: Number(coverage.coverage.toFixed(2)),
        retrievalStrictHit: coverage.coverage === 1 ? 1 : 0,
        missingKeywords: coverage.missingKeywords,
        judgeVerdict: judgeVerdict.verdict,
        judgeReason: judgeVerdict.reason,
        generatedAnswer: ragResult.text,
      };

      console.log(
        `[${config.name} r${runIndex} ${item.id}/${qaDataset.length}] ${Math.round(latencyMs)}ms | cache ${
          cacheInfo ? cacheInfo.pct + "%" : "n/a"
        } | retrieval ${(coverage.coverage * 100).toFixed(0)}% | judge: ${judgeVerdict.verdict}`,
      );
    } catch (err) {
      if (isCreditExhaustedError(err) || err instanceof BudgetExceededError) {
        throw err;
      }

      record.error = err.message;
      console.error(`[${config.name} r${runIndex} ${item.id}/${qaDataset.length}] ERROR: ${err.message}`);
    }

    results.push(record);
  }

  const summary = summarizeRun(config, runIndex, results, performance.now() - startAll);
  await closeEmbeddingCache();
  console.log(
    `--- ${config.name} run ${runIndex}: coverage=${summary.retrievalCoverage} strict=${summary.strictHitRate} accuracy=${summary.answerAccuracy} medianLatencyMs=${summary.medianLatencyMs} failed=${summary.failedQuestionIds.join(",") || "none"}`,
  );

  return { summary, results };
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY not set — aborting.");
    process.exitCode = 1;
    return;
  }

  const args = parseArgs(process.argv.slice(2));
  const selectedConfigs = args.configs
    ? CONFIGS.filter((c) => args.configs.includes(c.name))
    : CONFIGS;
  const runsPerConfig = args.runs ?? RUNS_PER_CONFIG;
  installUsageTracker(Number(process.env.EVAL_BUDGET_USD ?? Infinity));

  const judgeModel = new ChatOpenAI({ model: "gpt-5", apiKey: process.env.OPENAI_API_KEY });
  let rawRuns = [];
  if (args.append && existsSync(OUT_PATH)) {
    rawRuns = JSON.parse(readFileSync(OUT_PATH, "utf8")).rawRuns;
  }

  for (const [configName, file] of args.imports) {
    const config = CONFIGS.find((c) => c.name === configName);
    const imported = JSON.parse(readFileSync(resolve(file), "utf8"));
    const runIndex = rawRuns.filter((r) => r.summary.config === configName).length + 1;
    const summary = summarizeRun(config, runIndex, imported.results, imported.summary.totalWallClockMs);
    summary.importedFrom = file;
    rawRuns.push({ summary, results: imported.results });
    console.log(`Imported ${file} as ${configName} run ${runIndex}`);
  }

  const buildOutput = () => {
    const runSummaries = rawRuns.map((r) => r.summary);
    return {
      generatedAt: new Date().toISOString(),
      pipeline: "server/chat.js",
      embeddingModel: EMBEDDING_MODEL,
      judgeModel: "gpt-5",
      queryCount: qaDataset.length,
      configs: CONFIGS,
      runSummaries,
      configSummaries: summarizeConfigs(runSummaries),
      rawRuns,
    };
  };

  try {
    for (const config of selectedConfigs) {
      const existing = rawRuns.filter((r) => r.summary.config === config.name).length;
      for (let i = 1; i <= runsPerConfig; i += 1) {
        const run = await runOne(config, existing + i, judgeModel);
        rawRuns.push(run);
        writeFileSync(OUT_PATH, JSON.stringify(buildOutput(), null, 2));
        console.log(`Estimated GPT-5 spend so far: $${usageSummary().estimatedCostUsd}`);
      }
    }
  } catch (err) {
    // A run cut short by the budget is discarded (never written); completed
    // runs are already saved above.
    if (!(err instanceof BudgetExceededError)) throw err;
    console.error(`Stopping early: ${err.message}`);
  } finally {
    delete process.env.RAG_CHUNK_SIZE;
    delete process.env.RAG_CHUNK_OVERLAP;
    await closeEmbeddingCache();
  }

  const output = buildOutput();
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
  console.log(`\nEstimated GPT-5 usage: ${JSON.stringify(usageSummary())}`);
  console.log("\n=== CHUNKING SWEEP SUMMARY ===");
  console.log(JSON.stringify(output.configSummaries, null, 2));
  console.log(`\nRaw results and summary written to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error("Fatal error running chunking sweep:", err);
  process.exitCode = 1;
});
