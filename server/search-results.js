// search-results.js
// Turns a raw SerpAPI response into a compact text block for the LLM.
// The raw JSON carries pagination, ads, search metadata, etc. — passing all of
// it wastes tokens and distracts the model, so we keep only title/snippet/link.

export function formatSearchResults(results, num) {
  const organic = (results?.organic_results ?? []).slice(0, num);
  if (organic.length === 0) {
    return "";
  }

  return organic
    .map((r, i) =>
      [`[${i + 1}] ${r.title ?? ""}`, r.snippet ?? "", r.link ?? ""]
        .filter(Boolean)
        .join("\n"),
    )
    .join("\n\n");
}
