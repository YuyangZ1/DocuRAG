// answer-question.js
// Orchestrates one /chat request: run the RAG and web paths in parallel, then
// fuse them. The document answer is the core of the product, so only a RAG
// failure fails the request — if the web path or the fusion step fails, we
// still return the document answer, labelled as document-only.

function documentOnly(ragResp, webResp = null) {
  return {
    finalAnswer: ragResp.text,
    strategy: "document_only",
    ragWeight: 1,
    webWeight: 0,
    confidence: ragResp.confidence,
    ragAnswer: ragResp.text,
    mcpAnswer: webResp?.text ?? null,
    sources: ragResp.sources ?? [],
    webSources: webResp?.sources ?? [],
  };
}

/**
 * @param {string} question
 * @param {object} deps  { rag(question), web(question), fuse(question, ragResp, webResp) }
 */
export async function answerQuestion(question, { rag, web, fuse }) {
  // allSettled rather than all: a web-search failure shouldn't throw away a
  // perfectly good document answer.
  const [ragOutcome, webOutcome] = await Promise.allSettled([
    rag(question),
    web(question),
  ]);

  if (ragOutcome.status === "rejected") {
    throw ragOutcome.reason;
  }
  const ragResp = ragOutcome.value;

  if (webOutcome.status === "rejected") {
    console.warn(
      "[answerQuestion] web search failed, answering from document only:",
      webOutcome.reason?.message,
    );
    return documentOnly(ragResp);
  }
  const mcpResp = webOutcome.value;

  let fused;
  try {
    fused = await fuse(question, ragResp, mcpResp);
  } catch (err) {
    console.warn("[answerQuestion] fusion failed, answering from document only:", err.message);
    return documentOnly(ragResp, mcpResp);
  }

  return {
    finalAnswer: fused.finalAnswer,
    strategy: fused.strategy,
    ragWeight: fused.ragWeight,
    webWeight: fused.webWeight,
    confidence: fused.confidence,
    // Keep the raw candidates so the UI can show "show your work" details.
    ragAnswer: ragResp.text,
    mcpAnswer: mcpResp.text,
    // What each candidate was based on, so the user can check the answer.
    sources: ragResp.sources ?? [],
    webSources: mcpResp.sources ?? [],
  };
}
