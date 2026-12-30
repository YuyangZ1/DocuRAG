// usage-tracker.js
// Tallies GPT token usage across every ChatOpenAI.invoke() in the process
// (the RAG answer in chat.js and the judge calls alike) and aborts once the
// estimated spend crosses a budget, so an eval run can't drain the account.
//
// Prices are USD per 1M tokens for gpt-6.1-terra (output includes reasoning tokens).
// This is an estimate from LangChain's usage_metadata, not a billing figure.

import { ChatOpenAI } from "@langchain/openai";

const PRICE_PER_M = { input: 1, cachedInput: 0.05, output: 5 };

export const usage = { calls: 0, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };

export class BudgetExceededError extends Error {}

export function estimatedCostUsd() {
  const uncachedInput = usage.inputTokens - usage.cachedInputTokens;
  return (
    (uncachedInput * PRICE_PER_M.input +
      usage.cachedInputTokens * PRICE_PER_M.cachedInput +
      usage.outputTokens * PRICE_PER_M.output) /
    1e6
  );
}

export function usageSummary() {
  return { ...usage, estimatedCostUsd: Number(estimatedCostUsd().toFixed(4)) };
}

export function installUsageTracker(budgetUsd) {
  const originalInvoke = ChatOpenAI.prototype.invoke;
  ChatOpenAI.prototype.invoke = async function (...args) {
    if (estimatedCostUsd() >= budgetUsd) {
      throw new BudgetExceededError(
        `Budget of $${budgetUsd} reached (est. $${estimatedCostUsd().toFixed(2)} spent)`,
      );
    }
    const response = await originalInvoke.apply(this, args);
    const meta = response.usage_metadata;
    if (meta) {
      usage.calls += 1;
      usage.inputTokens += meta.input_tokens ?? 0;
      usage.cachedInputTokens += meta.input_token_details?.cache_read ?? 0;
      usage.outputTokens += meta.output_tokens ?? 0;
    }
    return response;
  };
}
