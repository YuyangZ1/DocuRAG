// app.js
// The Express routes. server.js starts them; tests import the app directly.

import express from "express";
import cors from "cors"; // Lets the frontend (another port) call this API
import multer from "multer";
import crypto from "crypto";
import { existsSync } from "fs";
import { mkdir, unlink } from "fs/promises";
import { fileURLToPath } from "url";
import { requireAccess } from "./access.js";
import { buildDocIndex, answerFromIndex, UnreadablePdfError } from "./chat.js";
import chatMCP from "./chat-mcp.js";
import { hybridRank } from "./hybrid-ranker.js";
import { answerQuestion } from "./answer-question.js";
import { countUse, limit } from "./limits.js";
import { getIndex, saveIndex } from "./sessions.js";

const SAMPLE_PDF = fileURLToPath(new URL("./samples/data-breach-policy.pdf", import.meta.url));
const INTERFACE_DIR = fileURLToPath(new URL("../build", import.meta.url));
const MAX_QUESTION_LENGTH = 1000;

export const app = express();
app.disable("x-powered-by");
// Behind a hosting proxy, req.ip is the address that proxy saw.
app.set("trust proxy", 1);
app.use(cors());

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

function receivePdf(req, res, next) {
  const refusal = countUse("UPLOADS", req.ip);
  if (refusal) return res.status(429).send({ error: refusal });

  const maxMb = limit("MAX_UPLOAD_MB");
  const upload = multer({ storage, limits: { fileSize: maxMb * 1024 * 1024 } });
  upload.single("file")(req, res, (err) => {
    if (err?.code === "LIMIT_FILE_SIZE") {
      return res.status(413).send({ error: `Please choose a PDF smaller than ${maxMb} MB.` });
    }
    next(err);
  });
}

function requireSession(req, res, next) {
  if (!req.get("X-Session-Id")) {
    return res.status(400).send({ error: "Missing X-Session-Id header." });
  }
  next();
}

// Details stay in the server log on a hosted copy; locally they help setup.
function sendServerError(res, err) {
  const error =
    process.env.NODE_ENV === "production"
      ? "The service is busy right now. Please try again in a moment."
      : err.message;
  res.status(500).send({ error });
}

// Lets the page find out whether it needs to ask for an access code.
app.get("/access", requireAccess, (req, res) => res.send({ ok: true }));

// The index is built once at upload time, so each question only needs to embed
// the query and search, not re-parse, re-chunk and re-index the whole PDF.
app.post("/upload", requireAccess, requireSession, receivePdf, async (req, res) => {
  if (!req.file) {
    return res.status(400).send({ error: "No file received. Please choose a PDF." });
  }

  try {
    saveIndex(req.get("X-Session-Id"), await buildDocIndex(req.file.path));
    res.type("text").send(req.file.originalname + " upload successfully.");
  } catch (err) {
    console.error("[/upload] error:", err);
    // UnreadablePdfError is a problem with the file, anything else is ours.
    if (err instanceof UnreadablePdfError) {
      res.status(422).send({ error: err.message });
    } else {
      sendServerError(res, err);
    }
  } finally {
    // Questions use the index, so the file itself is not kept.
    unlink(req.file.path).catch(() => {});
  }
});

// Every visitor shares one index of the sample document, built on first use.
let sampleIndex = null;

app.post("/sample", requireAccess, requireSession, async (req, res) => {
  try {
    sampleIndex ??= buildDocIndex(SAMPLE_PDF);
    saveIndex(req.get("X-Session-Id"), await sampleIndex);
    res.send({ ok: true });
  } catch (err) {
    sampleIndex = null; // try again on the next request
    console.error("[/sample] error:", err);
    sendServerError(res, err);
  }
});

app.get("/chat", requireAccess, async (req, res) => {
  try {
    const question = String(req.query.question ?? "").trim();
    if (!question) {
      return res.status(400).send({ error: "Please enter a question." });
    }
    if (question.length > MAX_QUESTION_LENGTH) {
      return res.status(400).send({
        error: `Please keep the question under ${MAX_QUESTION_LENGTH} characters.`,
      });
    }
    const sessionId = req.get("X-Session-Id");
    if (!sessionId) {
      return res.status(400).send({ error: "Missing X-Session-Id header." });
    }

    const index = getIndex(sessionId);
    if (!index) {
      return res.status(400).send({
        error: "No document uploaded yet for this session. Please upload a PDF first.",
      });
    }

    const refusal = countUse("QUESTIONS", req.ip);
    if (refusal) {
      return res.status(429).send({ error: refusal });
    }

    // RAG and web search run in parallel, then get fused by the hybrid ranker
    // (see server/hybrid-ranker.js). If web search or fusion fails, the
    // document answer is returned on its own — see answer-question.js.
    const answer = await answerQuestion(question, {
      rag: (q) => answerFromIndex(index, q),
      web: chatMCP,
      fuse: hybridRank,
    });

    res.send(answer);
  } catch (err) {
    console.error("[/chat] error:", err);
    sendServerError(res, err);
  }
});

// After `npm run build`, this server also serves the interface.
if (existsSync(INTERFACE_DIR)) {
  app.use(express.static(INTERFACE_DIR));
}
