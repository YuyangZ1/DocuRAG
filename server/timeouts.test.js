import { createServer } from "http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChatOpenAI } from "@langchain/openai";
import { invokeWithTimeout } from "./timeouts.js";

describe("invokeWithTimeout", () => {
  let server;
  let model;
  let requests = 0;

  // A stand-in for the OpenAI API that accepts requests and never answers.
  beforeAll(async () => {
    server = createServer(() => {
      requests += 1;
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    model = new ChatOpenAI({
      model: "test-model",
      apiKey: "test-key",
      configuration: { baseURL: `http://127.0.0.1:${server.address().port}/v1` },
    });
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it("stops a stalled model call, without retrying, and names the step", async () => {
    await expect(
      invokeWithTimeout(model, "hi", 500, "Document answer"),
    ).rejects.toThrow("Document answer timed out after 0.5s");
    expect(requests).toBe(1);
  }, 5_000);

  it("passes through results and non-timeout errors unchanged", async () => {
    const ok = { invoke: async () => ({ content: "answer" }) };
    expect(await invokeWithTimeout(ok, "hi", 1_000, "X")).toEqual({ content: "answer" });

    const broken = {
      invoke: async () => {
        throw new Error("invalid api key");
      },
    };
    await expect(invokeWithTimeout(broken, "hi", 1_000, "X")).rejects.toThrow("invalid api key");
  });
});
