# Evaluation

DocuRAG includes a repeatable test suite for answer quality, retrieval and speed, so changes to the model, prompts or settings can be measured before release.

## Key results

| Metric | Result |
|---|---|
| Answer correctness (25 questions, mean of 3 runs) | **86.7%** |
| Correct when supporting evidence was retrieved (253 of 279 answers) | **91%** |
| Repeat document indexing | **4.9× faster** (924 → 189 ms) |
| Embedding time on repeat uploads | **94% less** (784 → 46 ms) |
| Cache hit rate after the first question | **100%** (212 of 212 passages) |
| Automated tests | **78**, including simulated service outages |

Answer quality was measured with `gpt-5`.

## What is measured

| Area | How |
|---|---|
| **Answer quality** | Answers are graded against written reference answers |
| **Retrieval** | Retrieved passages are checked for the evidence each answer needs |
| **Speed** | Each stage is timed separately, with an empty and a filled cache |
| **Reliability** | Automated tests stall each external service and check the fallback |

Questions are hand-written from a real 26-page document and run against live OpenAI and Redis services, with repeated runs for consistency.

## Embedding cache

Mean of 10 paired runs:

| | First upload | Repeat upload |
|---|---|---|
| Embedding step | 784 ms | **46 ms** |
| Total indexing time | 924 ms | **189 ms** |

## Run it

```bash
cd server
node eval/run-eval.js                # answers and retrieval
node eval/run-retrieval-compare.js   # retrieval modes
node eval/run-chunking-sweep.js      # chunk settings
node eval/run-cache-latency.js       # cache timing
```

Place the evaluation document at `server/uploads/hbs-lean-startup.pdf` first. It is a licensed publication, so it is not included here. The scripts call the OpenAI API and use paid credits.
