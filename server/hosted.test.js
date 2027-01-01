// The access code and usage limits of a hosted copy, over real HTTP.
// Only the OpenAI embeddings are faked; no question reaches a paid service.
import { mkdtemp, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makePdf } from "./test-helpers/make-pdf.js";

vi.mock("./answer-question.js", () => ({
  answerQuestion: vi.fn(async () => ({ finalAnswer: "ok" })),
}));

describe("hosted copy", () => {
  const startDir = process.cwd();
  let dir;
  let server;
  let url;
  let embed;
  let answerQuestion;

  const call = (path, { code = "secret", session = "s1", ...options } = {}) =>
    fetch(url + path, {
      ...options,
      headers: {
        ...(code && { "X-Access-Code": code }),
        ...(session && { "X-Session-Id": session }),
      },
    });
  const upload = (content, options) => {
    const body = new FormData();
    body.append("file", new Blob([content]), "file.pdf");
    return call("/upload", { method: "POST", body, ...options });
  };
  const errorOf = async (response) => (await response.json()).error;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "docurag-hosted-"));
    process.chdir(dir);
  });

  afterAll(async () => {
    process.chdir(startDir);
    await rm(dir, { recursive: true });
  });

  beforeEach(async () => {
    vi.resetModules(); // fresh counters and sessions for every test
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:1");
    vi.stubEnv("ACCESS_CODE", "secret");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { OpenAIEmbeddings: Embeddings } = await import("@langchain/openai");
    embed = vi
      .spyOn(Embeddings.prototype, "embedDocuments")
      .mockImplementation(async (texts) => texts.map(() => [0.1, 0.2]));
    ({ answerQuestion } = await import("./answer-question.js"));
    answerQuestion.mockClear();
    const { app } = await import("./app.js");
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    ["GET", "/access"],
    ["POST", "/upload"],
    ["POST", "/sample"],
    ["GET", "/chat?question=hi"],
  ])("%s %s needs the right access code", async (method, path) => {
    expect((await call(path, { method, code: "" })).status).toBe(401);
    expect((await call(path, { method, code: "wrong" })).status).toBe(401);
    expect(embed).not.toHaveBeenCalled();
    expect(answerQuestion).not.toHaveBeenCalled();
  });

  it("accepts the right code, and any request when no code is set", async () => {
    expect((await call("/access")).status).toBe(200);
    vi.stubEnv("ACCESS_CODE", "");
    expect((await call("/access", { code: "" })).status).toBe(200);
  });

  it("accepts a code with spaces or other languages", async () => {
    vi.stubEnv("ACCESS_CODE", "d\u00e9mo code");
    const code = encodeURIComponent("d\u00e9mo code");
    expect((await call("/access", { code })).status).toBe(200);
  });

  it("stops repeated guessing, but not repeated page visits", async () => {
    for (let i = 0; i < 30; i++) expect((await call("/access", { code: "" })).status).toBe(401);
    expect((await call("/access")).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await call("/access", { code: `x${i}` })).status).toBe(401);
    expect((await call("/access")).status).toBe(429);
  });

  it("answers questions about the sample, indexing it once for all visitors", async () => {
    for (const session of ["a", "b"]) {
      expect((await call("/sample", { method: "POST", session })).status).toBe(200);
      const answer = await call("/chat?question=hi", { session });
      expect(await answer.json()).toEqual({ finalAnswer: "ok" });
    }
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("can load the sample again after a temporary error", async () => {
    embed.mockRejectedValueOnce(new Error("rate limited"));
    expect((await call("/sample", { method: "POST" })).status).toBe(500);
    expect((await call("/sample", { method: "POST" })).status).toBe(200);
  });

  it("stops at the daily question limit, shared by all visitors", async () => {
    vi.stubEnv("DAILY_QUESTIONS", "2");
    const ask = async (session) => {
      await call("/sample", { method: "POST", session });
      return call("/chat?question=hi", { session });
    };
    expect((await ask("a")).status).toBe(200);
    expect((await ask("b")).status).toBe(200);
    const third = await ask("c");
    expect(third.status).toBe(429);
    expect(await errorOf(third)).toMatch(/come back tomorrow/);
    expect(answerQuestion).toHaveBeenCalledTimes(2);
  });

  it("does not count questions that were never answered", async () => {
    vi.stubEnv("DAILY_QUESTIONS", "1");
    expect((await call("/chat?question=hi")).status).toBe(400); // no document yet
    await call("/sample", { method: "POST" });
    expect((await call("/chat?question=")).status).toBe(400);
    expect((await call(`/chat?question=${"x".repeat(1001)}`)).status).toBe(400);
    expect((await call("/chat?question=hi")).status).toBe(200);
  });

  it("starts a new count each day", async () => {
    vi.stubEnv("DAILY_QUESTIONS", "1");
    const { countUse } = await import("./limits.js");
    expect(countUse("QUESTIONS", "ip", new Date("2027-01-01T10:00:00Z"))).toBeNull();
    expect(countUse("QUESTIONS", "ip", new Date("2027-01-01T11:00:00Z"))).toMatch(/tomorrow/);
    expect(countUse("QUESTIONS", "ip", new Date("2027-01-02T00:00:01Z"))).toBeNull();
  });

  it("limits each visitor separately, by the address the proxy reports", async () => {
    vi.stubEnv("DAILY_QUESTIONS_PER_VISITOR", "1");
    await call("/sample", { method: "POST" });
    const ask = (from) =>
      fetch(`${url}/chat?question=hi`, {
        headers: { "X-Access-Code": "secret", "X-Session-Id": "s1", "X-Forwarded-For": from },
      });
    expect((await ask("1.1.1.1")).status).toBe(200);
    expect((await ask("1.1.1.1")).status).toBe(429);
    expect((await ask("9.9.9.9, 1.1.1.1")).status).toBe(429); // a made-up address changes nothing
    expect((await ask("2.2.2.2")).status).toBe(200);
  });

  it("limits uploads per day, before paying for embeddings", async () => {
    vi.stubEnv("DAILY_UPLOADS", "1");
    expect((await upload(makePdf(["Page one."]))).status).toBe(200);
    expect((await upload(makePdf(["Page two."]), { session: "s2" })).status).toBe(429);
    expect(embed).toHaveBeenCalledTimes(1);
  });

  it("rejects large and very long PDFs, and keeps no uploaded files", async () => {
    vi.stubEnv("MAX_UPLOAD_MB", "1");
    const large = await upload("x".repeat(1024 * 1024 + 1));
    expect(large.status).toBe(413);
    expect(await errorOf(large)).toMatch(/smaller than 1 MB/);

    vi.stubEnv("MAX_PASSAGES", "1");
    const long = await upload(makePdf(["Page one.", "Page two."]));
    expect(long.status).toBe(422);
    expect(await errorOf(long)).toMatch(/too long/);
    expect(embed).not.toHaveBeenCalled();

    expect((await upload(makePdf(["Page one."]))).status).toBe(200);
    await vi.waitFor(async () => expect(await readdir("uploads")).toEqual([]));
  });

  it("drops the least recently used and idle documents", async () => {
    vi.stubEnv("MAX_SESSIONS", "2");
    vi.stubEnv("SESSION_IDLE_MINUTES", "60");
    const { saveIndex, getIndex } = await import("./sessions.js");
    const minute = 60 * 1000;
    saveIndex("a", "A", 0);
    saveIndex("b", "B", 1);
    expect(getIndex("a", 2)).toBe("A");
    saveIndex("c", "C", 3);
    expect(getIndex("b", 4)).toBeUndefined();
    expect(getIndex("a", 5)).toBe("A");
    expect(getIndex("c", 62 * minute)).toBeUndefined();
  });

  it("hides internal error details in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await call("/sample", { method: "POST" });
    answerQuestion.mockRejectedValueOnce(new Error("internal detail"));
    const response = await call("/chat?question=hi");
    expect(response.status).toBe(500);
    expect(await errorOf(response)).toMatch(/try again in a moment/);
  });
});
