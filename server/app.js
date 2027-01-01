// app.js
// The Express routes. server.js starts them; tests import the app directly.

import express from "express";
import cors from "cors"; // Lets the frontend (another port) call this API
import multer from "multer"; // Import multer
import crypto from "crypto";
import { mkdir, unlink } from "fs/promises";
import { buildDocIndex, answerFromIndex, UnreadablePdfError } from "./chat.js";
import chatMCP from "./chat-mcp.js";
import { hybridRank } from "./hybrid-ranker.js";
import { answerQuestion } from "./answer-question.js";

export const app = express();
app.use(cors());

// Configure multer
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    // Create the folder on first use, so a fresh install works right away.
    mkdir("uploads", { recursive: true }).then(() => cb(null, "uploads/"), cb);
  },
  // Save under a random name: two users uploading "report.pdf" would
  // otherwise overwrite each other's file on disk.
  filename: function (req, file, cb) {
    cb(null, `${crypto.randomUUID()}.pdf`);
  },
});
const upload = multer({ storage: storage });

// Per-session document state: { filePath, index } where index is
// { vectorStore, bm25, chunks } from buildDocIndex(). Keyed by the
// X-Session-Id header the frontend generates once per browser (see
// src/utils/session.js). The index is built once at upload time, so
// each question only needs to embed the query and search — not re-parse,
// re-chunk and re-index the whole PDF.
const sessionDocs = new Map();

function getSessionId(req) {
  return req.headers["x-session-id"];
}

app.post("/upload", upload.single("file"), async (req, res) => {
  const sessionId = getSessionId(req);
  if (!sessionId) {
    return res.status(400).send({ error: "Missing X-Session-Id header." });
  }

  if (!req.file) {
    return res.status(400).send({ error: "No file received. Please choose a PDF." });
  }

  // Use multer to handle file upload
  const filePath = req.file.path; // The path where the file is saved
  try {
    const index = await buildDocIndex(filePath);

    // Replacing this session's document: drop the old file from disk too.
    const previous = sessionDocs.get(sessionId);
    sessionDocs.set(sessionId, { filePath, index });
    if (previous) {
      unlink(previous.filePath).catch(() => {});
    }

    res.send(req.file.originalname + " upload successfully.");
  } catch (err) {
    console.error("[/upload] error:", err);
    unlink(filePath).catch(() => {});
    // UnreadablePdfError is a problem with the file, anything else is ours.
    const status = err instanceof UnreadablePdfError ? 422 : 500;
    res.status(status).send({ error: err.message });
  }
});

app.get("/chat", async (req, res) => {
  try {
    const question = String(req.query.question ?? "").trim();
    if (!question) {
      return res.status(400).send({ error: "Please enter a question." });
    }
    const sessionId = getSessionId(req);
    if (!sessionId) {
      return res.status(400).send({ error: "Missing X-Session-Id header." });
    }

    const doc = sessionDocs.get(sessionId);
    if (!doc) {
      return res.status(400).send({
        error: "No document uploaded yet for this session. Please upload a PDF first.",
      });
    }

    // RAG and web search run in parallel, then get fused by the hybrid ranker
    // (see server/hybrid-ranker.js). If web search or fusion fails, the
    // document answer is returned on its own — see answer-question.js.
    const answer = await answerQuestion(question, {
      rag: (q) => answerFromIndex(doc.index, q),
      web: chatMCP,
      fuse: hybridRank,
    });

    res.send(answer);
  } catch (err) {
    console.error("[/chat] error:", err);
    res.status(500).send({ error: err.message });
  }
});
