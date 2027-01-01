import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { getJson } from "serpapi";
import { extractWebSources, formatSearchResults } from "./search-results.js";
import { SERPAPI_TIMEOUT_MS } from "./timeouts.js";

const SERPAPI_KEY = process.env.SERPAPI_KEY;

//Create Mcp server instance
const server = new McpServer({
  name: "serpapi-search",
  version: "1.0.0",
});

//Register the search tool
server.registerTool(
  "search_web",
  {
    description:
      "Search the web using SerpAPI. Returns the top organic results as title, snippet and link.",
    inputSchema: {
      query: z.string().describe("The search query to execute"),
      num: z
        .number()
        .optional()
        .describe("Number of results to return (default: 10)"),
    },
  },
  async ({ query, num = 10 }) => {
    try {
      const results = await getJson({
        engine: "google",
        q: query,
        num: num,
        api_key: SERPAPI_KEY,
        timeout: SERPAPI_TIMEOUT_MS,
      });

      //Return only title/snippet/link of the organic results
      return {
        content: [
          {
            type: "text",
            text: formatSearchResults(results, num),
          },
        ],
        //Same results, same numbering, for the UI's source list
        structuredContent: { sources: extractWebSources(results, num) },
      };
    } catch (error) {
      //Flag the failure so the client treats it as an error instead of
      //summarizing the error message as if it were a search result
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: `Error performing web search: ${error.message}`,
          },
        ],
      };
    }
  },
);

//Main function to run the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("SerpAPI MCP Server running on stdio");
}

//Always run the server when this file is executed
//This is needed when spawned as a child process
main().catch((error) => {
  console.error("Fatal error in MCP server:", error);
  process.exit(1);
});

export default server;
