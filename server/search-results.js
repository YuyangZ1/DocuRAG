// search-results.js
// Turns a raw SerpAPI response into a compact text block for the LLM.
// The raw JSON carries pagination, ads, search metadata, etc. — passing all of
// it wastes tokens and distracts the model, so we keep only title/snippet/link.

const topOrganic = (results, num) => (results?.organic_results ?? []).slice(0, num);

export function formatSearchResults(results, num) {
  const organic = topOrganic(results, num);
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

// The same results as a list for the UI. `id` matches the [n] numbering in
// formatSearchResults, which the web answer uses for its citations.
export function extractWebSources(results, num) {
  return topOrganic(results, num).map((r, i) => ({
    id: i + 1,
    title: r.title || r.link || "Untitled",
    link: r.link ?? null,
  }));
}
