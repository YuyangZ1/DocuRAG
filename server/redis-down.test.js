import { createServer } from "net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAIEmbeddings } from "@langchain/openai";
import { CachedEmbeddings } from "./cached-embeddings.js";

// Uses the real Redis client against a port with nothing listening. The mocked
// tests in cached-embeddings.test.js make connect() reject at once, which hid
// that the real client retried forever and never reached the fallback.
async function unusedPort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

describe("CachedEmbeddings with Redis not running", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("falls back to direct embedding instead of hanging", async () => {
    vi.stubEnv("REDIS_URL", `redis://127.0.0.1:${await unusedPort()}`);
    const embedSpy = vi
      .spyOn(OpenAIEmbeddings.prototype, "embedDocuments")
      .mockImplementation(async (texts) => texts.map(() => [0.1, 0.2]));
    const embeddings = new CachedEmbeddings({
      apiKey: "test-key",
      model: "text-embedding-3-small",
    });

    // Twice: a failed first attempt must not break the next upload.
    expect(await embeddings.embedDocuments(["chunk a"])).toEqual([[0.1, 0.2]]);
    expect(await embeddings.embedDocuments(["chunk b"])).toEqual([[0.1, 0.2]]);
    expect(embedSpy).toHaveBeenCalledTimes(2);
  }, 5_000);
});
