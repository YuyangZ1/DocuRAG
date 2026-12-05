// run-retrieval-compare.js
// A/B test: vector-only retrieval vs hybrid retrieval (vector + BM25, fused
// with RRF). Everything else is held fixed: same PDF, same chunking (the
// default 500/0), same top-4 chunks to the LLM, same prompt, same GPT-5 judge.
//
// Part 1 — retrieval only (deterministic, no GPT-5 calls):
//   For every question in qa-dataset.js, does the top-4 context contain the
//   hand-checked evidence phrases? Reports coverage, strict hit rate, and the
//   RAG confidence each mode would hand to hybrid-ranker.js.
// Part 2 — end-to-end answers (GPT-5 generation + GPT-5 judge):
//   RUNS runs per mode, interleaved (vector r1, hybrid r1, vector r2, ...) so
//   any API drift during the session hits both modes equally.
//
// The document index is built once and shared by both modes — the modes only
// differ in which chunks they pick, which is exactly what we want to compare.
//
// Usage: cd server && node eval/run-retrieval-compare.js [--retrieval-only] [--runs N]
// EVAL_BUDGET_USD caps estimated GPT-5 spend (see usage-tracker.js).

import dotenv from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { performance } from "perf_hooks";
import { writeFileSync } from "fs";
import { ChatOpenAI } from "@langchain/openai";
import { buildDocIndex, answerFromIndex, getChunkConfig, EMBEDDING_MODEL } from "../chat.js";
import { retrieve, FINAL_K, CANDIDATE_K, RETRIEVAL_MODES } from "../hybrid-retrieval.js";
import { RRF_K } from "../rrf.js";
import { closeEmbeddingCache } from "../cached-embeddings.js";
import { qaDataset } from "./qa-dataset.js";
import { installUsageTracker, usageSummary, BudgetExceededError } from "./usage-tracker.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dirname, "../.env") });

const PDF_PATH = join(__dirname, "../uploads/hbs-lean-startup.pdf");
const OUT_PATH = join(__dirname, "retrieval-compare-results.json");
const DEFAULT_RUNS = 3;

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r3 = (x) => Number(x.toFixed(3));

// Whitespace is collapsed before matching. The PDF text extractor often emits
// double spaces ("coined  the  term"), so a raw substring check can never
// match 10 of the 56 evidence phrases no matter what is retrieved. run-eval.js
// and run-chunking-sweep.js still use the raw check (kept so their published
// numbers stay reproducible); see eval/HYBRID-RETRIEVAL.md.
const normalize = (s) => s.toLowerCase().replace(/\s+/g, " ");

function coverageOf(contents, evidenceKeywords) {
  const context = normalize(contents.join(" "));
  const missing = evidenceKeywords.filter((k) => !context.includes(normalize(k)));
  return { coverage: 1 - missing.length / evidenceKeywords.length, missing };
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

// Same judge prompt as run-eval.js / run-chunking-sweep.js, so numbers are comparable.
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

async function retrievalOnly(index) {
  const perMode = {};
  for (const mode of RETRIEVAL_MODES) {
    const rows = [];
    for (const item of qaDataset) {
      const t = performance.now();
      const { results, confidence } = await retrieve(index, item.question, { mode });
      const retrievalMs = performance.now() - t;
      const { coverage, missing } = coverageOf(
        results.map((r) => r.doc.pageContent),
        item.evidenceKeywords,
      );
      rows.push({
        id: item.id,
        coverage: r3(coverage),
        strictHit: coverage === 1 ? 1 : 0,
        confidence: r3(confidence),
        retrievalMs: Math.round(retrievalMs),
        chunkIds: results.map((r) => r.doc.metadata.chunkId),
        fromBm25Only: results.filter((r) => r.vectorRank > CANDIDATE_K).length,
        missingKeywords: missing,
      });
    }
    perMode[mode] = {
      avgCoverage: r3(mean(rows.map((r) => r.coverage))),
      strictHitRate: r3(mean(rows.map((r) => r.strictHit))),
      avgConfidence: r3(mean(rows.map((r) => r.confidence))),
      rows,
    };
  }

  // Per-question diff: where did hybrid help or hurt?
  const diff = qaDataset
    .map((item, i) => ({
      id: item.id,
      question: item.question,
      vector: perMode.vector.rows[i].coverage,
      hybrid: perMode.hybrid.rows[i].coverage,
    }))
    .filter((d) => d.vector !== d.hybrid);

  return { perMode, diff };
}

async function answerRun(index, mode, runIndex, judgeModel) {
  process.env.RAG_RETRIEVAL = mode;
  const rows = [];
  try {
    for (const item of qaDataset) {
      const t = performance.now();
      const rag = await answerFromIndex(index, item.question);
      const latencyMs = performance.now() - t;
      const verdict = await judge(judgeModel, item.question, item.referenceAnswer, rag.text);
      rows.push({
        id: item.id,
        verdict: verdict.verdict,
        reason: verdict.reason,
        latencyMs: Math.round(latencyMs),
        answer: rag.text,
      });
      console.log(`[${mode} r${runIndex} ${item.id}/${qaDataset.length}] ${verdict.verdict}`);
    }
  } finally {
    delete process.env.RAG_RETRIEVAL;
  }
  const correct = rows.filter((r) => r.verdict === "correct").length;
  return {
    mode,
    runIndex,
    correct,
    total: rows.length,
    accuracy: r3(correct / rows.length),
    failedQuestionIds: rows.filter((r) => r.verdict !== "correct").map((r) => r.id),
    rows,
  };
}

function summarizeAnswers(runs) {
  return Object.fromEntries(
    RETRIEVAL_MODES.map((mode) => {
      const mine = runs.filter((r) => r.mode === mode);
      const failedSets = mine.map((r) => new Set(r.failedQuestionIds));
      return [
        mode,
        {
          runs: mine.length,
          avgAccuracy: mine.length ? r3(mean(mine.map((r) => r.accuracy))) : null,
          accuracyByRun: mine.map((r) => r.accuracy),
          failedQuestionIdsByRun: mine.map((r) => r.failedQuestionIds),
          alwaysFailed: mine.length
            ? qaDataset.map((q) => q.id).filter((id) => failedSets.every((s) => s.has(id)))
            : [],
        },
      ];
    }),
  );
}

async function main() {
  if (!process.env.OPENAI_API_KEY) {
    console.error("OPENAI_API_KEY not set — aborting.");
    process.exitCode = 1;
    return;
  }
  const argv = process.argv.slice(2);
  const retrievalOnlyFlag = argv.includes("--retrieval-only");
  const runsIdx = argv.indexOf("--runs");
  const runs = runsIdx >= 0 ? Number(argv[runsIdx + 1]) : DEFAULT_RUNS;
  installUsageTracker(Number(process.env.EVAL_BUDGET_USD ?? Infinity));

  const output = {
    generatedAt: new Date().toISOString(),
    pdf: "uploads/hbs-lean-startup.pdf",
    embeddingModel: EMBEDDING_MODEL,
    generationAndJudgeModel: "gpt-5",
    chunking: getChunkConfig(),
    finalK: FINAL_K,
    candidateK: CANDIDATE_K,
    rrfK: RRF_K,
    queryCount: qaDataset.length,
  };

  try {
    console.log("Building document index (vector store + BM25)...");
    const index = await buildDocIndex(PDF_PATH);
    output.chunkCount = index.chunks.length;

    console.log("\n=== Part 1: retrieval only ===");
    output.retrieval = await retrievalOnly(index);
    for (const mode of RETRIEVAL_MODES) {
      const m = output.retrieval.perMode[mode];
      console.log(`${mode}: coverage=${m.avgCoverage} strict=${m.strictHitRate} confidence=${m.avgConfidence}`);
    }
    console.log("Questions where coverage changed:", JSON.stringify(output.retrieval.diff, null, 1));
    writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

    if (!retrievalOnlyFlag) {
      console.log(`\n=== Part 2: answers, ${runs} run(s) per mode ===`);
      const judgeModel = new ChatOpenAI({ model: "gpt-5", apiKey: process.env.OPENAI_API_KEY });
      output.answerRuns = [];
      try {
        for (let i = 1; i <= runs; i += 1) {
          for (const mode of RETRIEVAL_MODES) {
            output.answerRuns.push(await answerRun(index, mode, i, judgeModel));
            output.answers = summarizeAnswers(output.answerRuns);
            output.estimatedGpt5Usage = usageSummary();
            writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
            console.log(`  spend so far: $${usageSummary().estimatedCostUsd}`);
          }
        }
      } catch (err) {
        if (!(err instanceof BudgetExceededError)) throw err;
        console.error(`Stopping early: ${err.message}`);
      }
      console.log("\n=== Answer accuracy ===");
      console.log(JSON.stringify(output.answers, null, 2));
    }
  } finally {
    await closeEmbeddingCache();
  }
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));
  console.log(`\nWritten to ${OUT_PATH}`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exitCode = 1;
});
