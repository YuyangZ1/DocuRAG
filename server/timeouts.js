// timeouts.js
// Upper bounds for every external call, so a stalled service turns into an
// error (or a fallback) instead of a request that never finishes.

export const REDIS_CONNECT_TIMEOUT_MS = 2_000;

// Per attempt; with one retry an embedding batch settles in about 30 s.
export const EMBEDDING_TIMEOUT_MS = 15_000;
export const EMBEDDING_MAX_RETRIES = 1;

// SerpAPI gives up first, so its own error reaches the client before the
// MCP call around it times out.
export const SERPAPI_TIMEOUT_MS = 10_000;
export const MCP_TOOL_TIMEOUT_MS = 15_000;

export const DOCUMENT_ANSWER_TIMEOUT_MS = 60_000;
export const WEB_ANSWER_TIMEOUT_MS = 30_000;
export const FUSION_TIMEOUT_MS = 30_000;

/**
 * model.invoke() with a cap on the total time, retries included. The client's
 * own `timeout` option is per attempt, and LangChain retries up to 6 times.
 *
 * @param {{ invoke: Function }} model
 * @param {string} prompt
 * @param {number} timeoutMs
 * @param {string} label  Names the step in the error, e.g. "Document answer".
 */
export async function invokeWithTimeout(model, prompt, timeoutMs, label) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    return await model.invoke(prompt, { signal });
  } catch (err) {
    if (signal.aborted) {
      throw new Error(`${label} timed out after ${timeoutMs / 1000}s`, { cause: err });
    }
    throw err;
  }
}
