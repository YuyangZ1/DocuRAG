// Calls the real routes over HTTP. Only the OpenAI embeddings are faked.
import { mkdtemp, mkdir, readdir, rm } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { OpenAIEmbeddings } from "@langchain/openai";
import { app } from "./app.js";
import { makePdf } from "./test-helpers/make-pdf.js";

describe("routes", () => {
  const startDir = process.cwd();
  let dir;
  let server;
  let url;
  let embed;

  const upload = (content, session = "s1") => {
    const form = new FormData();
    if (content !== undefined) form.append("file", new Blob([content]), "file.pdf");
    return fetch(`${url}/upload`, {
      method: "POST",
      headers: { "X-Session-Id": session },
      body: form,
    });
  };

  beforeAll(async () => {
    // Uploads are saved relative to the working directory, so use a temporary one.
    dir = await mkdtemp(join(tmpdir(), "docurag-routes-"));
    await mkdir(join(dir, "uploads"));
    process.chdir(dir);
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubEnv("REDIS_URL", "redis://127.0.0.1:1");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    embed = vi
      .spyOn(OpenAIEmbeddings.prototype, "embedDocuments")
      .mockImplementation(async (texts) => texts.map(() => [0.1, 0.2]));
    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    url = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    process.chdir(startDir);
    await rm(dir, { recursive: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("rejects an upload without a file and keeps running", async () => {
    const response = await upload(undefined);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatch(/No file received/);
  });

  it("rejects a PDF with no text, without paying for embeddings", async () => {
    const response = await upload(makePdf(["", ""]));
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(/No text found/);
    expect(embed).not.toHaveBeenCalled();
    expect(await readdir("uploads")).toEqual([]);
  });

  it("explains when the file is not a PDF", async () => {
    const response = await upload("just some text");
    expect(response.status).toBe(422);
    expect((await response.json()).error).toMatch(/Could not read this file as a PDF/);
  });

  it("accepts a PDF with text", async () => {
    expect((await upload(makePdf(["Refunds are issued within thirty days."]))).status).toBe(200);
  });

  it.each(["", "?question=", "?question=%20%20"])("rejects an empty question (%s)", async (query) => {
    const response = await fetch(`${url}/chat${query}`, { headers: { "X-Session-Id": "s1" } });
    expect(response.status).toBe(400);
    expect((await response.json()).error).toBe("Please enter a question.");
  });
});
