import express from "express"; //backend API backage
import cors from "cors"; //允许跨域访问一些API或者一些资源
import dotenv from "dotenv"; //.env的文件，需要加这个package才能用
import multer from "multer"; // Import multer
import crypto from "crypto";
import { unlink } from "fs/promises";
import { buildDocIndex, answerFromIndex } from "./chat.js";
import chatMCP from "./chat-mcp.js";
import { hybridRank } from "./hybrid-ranker.js";
import { answerQuestion } from "./answer-question.js";

dotenv.config();

const app = express();
app.use(cors());

// Configure multer
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, "uploads/");
  },
  // Save under a random name: two users uploading "report.pdf" would
  // otherwise overwrite each other's file on disk.
  filename: function (req, file, cb) {
    cb(null, `${crypto.randomUUID()}.pdf`);
  },
});
const upload = multer({ storage: storage });

const PORT = 5001;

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
    res.status(500).send({ error: err.message });
  }
});

app.get("/chat", async (req, res) => {
  try {
    const question = req.query.question;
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

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
