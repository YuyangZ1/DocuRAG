import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { ChatOpenAI } from "@langchain/openai";
import { PromptTemplate } from "@langchain/core/prompts";
import { CHAT_MODEL } from "./models.js";
import {
  MCP_TOOL_TIMEOUT_MS,
  WEB_ANSWER_TIMEOUT_MS,
  invokeWithTimeout,
} from "./timeouts.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Absolute path to the MCP server file (will be spawned as a child process)
const serverPath = join(__dirname, "mcp-server.js");

//Reusable MCP client instance
let client = null;
let transport = null;
let isConnecting = false;
let connectionPromise = null;

//Initialize the MCP client connection (lazy initialization)
const ensureConnected = async () => {
  //If already connected, return
  if (client && transport) {
    return;
  }

  //If connection is in progress, wait for it
  if (isConnecting && connectionPromise) {
    await connectionPromise;
    return;
  }

  //Start new connection
  isConnecting = true;
  connectionPromise = (async () => {
    try {
      //Create MCP client
      client = new Client({
        name: "chat-client",
        version: "1.0.0",
      });

      //Get the path to the MCP server
      transport = new StdioClientTransport({
        command: "node",
        args: [serverPath],
        env: {
          ...process.env,
        },
      });

      //Connect to the MCP server
      await client.connect(transport);
    } finally {
      isConnecting = false;
      connectionPromise = null;
    }
  })();

  await connectionPromise;
};

const WEB_ANSWER_TEMPLATE = `Answer the user's question using the web search results below.
If the results don't answer it, say so instead of guessing.
Keep the answer to three sentences maximum.

Question: {question}

Search Results:
{searchResults}

Helpful Answer:`;

export const buildWebAnswerPrompt = (question, searchResults) =>
  PromptTemplate.fromTemplate(WEB_ANSWER_TEMPLATE).format({
    question,
    searchResults: searchResults || "No such results available",
  });

const chatMCP = async (query) => {
  const apiKey = process.env.OPENAI_API_KEY;

  try {
    //Ensure client is connected (reuse excisting connections)
    await ensureConnected();

    //Always perform web search
    const toolResult = await client.callTool(
      {
        name: "search_web",
        arguments: {
          query: query,
          num: 5,
        },
      },
      undefined,
      { timeout: MCP_TOOL_TIMEOUT_MS },
    );

    let searchResults = "";

    if (toolResult.content && toolResult.content.length > 0) {
      searchResults = toolResult.content[0].text;
    }

    if (toolResult.isError) {
      throw new Error(searchResults || "search_web tool failed");
    }

    //Use the LLM to answer the question based on search result
    const model = new ChatOpenAI({
      model: CHAT_MODEL,
      apiKey,
    });

    const formattedPrompt = await buildWebAnswerPrompt(query, searchResults);

    const response = await invokeWithTimeout(
      model,
      formattedPrompt,
      WEB_ANSWER_TIMEOUT_MS,
      "Web answer",
    );
    const finalAnswer = response.content;

    return {
      text: finalAnswer,
      sources: toolResult.structuredContent?.sources ?? [],
    };
  } catch (error) {
    //If connection error, reset client to allow reconnection on next request
    if (client) {
      try {
        await client.close();
      } catch (e) {
        //Ignore cleanup errors
      }
      client = null;
      transport = null;
    }
    throw error;
  }
};

export default chatMCP;
