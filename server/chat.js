import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { MemoryVectorStore } from "@langchain/classic/vectorstores/memory";
import { ChatOpenAI } from "@langchain/openai";
import { PromptTemplate } from "@langchain/core/prompts";
import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { CachedEmbeddings } from "./cached-embeddings.js";
import { CHAT_MODEL } from "./models.js";
import { BM25Index } from "./bm25.js";
import { retrieve } from "./hybrid-retrieval.js";
import { limit } from "./limits.js";
import {
  DOCUMENT_ANSWER_TIMEOUT_MS,
  EMBEDDING_MAX_RETRIES,
  EMBEDDING_TIMEOUT_MS,
  invokeWithTimeout,
} from "./timeouts.js";

// The Redis cache key includes the model name (embed:<model>:<sha256>), so
// changing this safely starts a fresh set of cached vectors.
export const EMBEDDING_MODEL = "text-embedding-3-small";
export const DEFAULT_CHUNK_SIZE = 500;
export const DEFAULT_CHUNK_OVERLAP = 0;

export function getChunkConfig() {
  return {
    chunkSize: Number(process.env.RAG_CHUNK_SIZE ?? DEFAULT_CHUNK_SIZE),
    chunkOverlap: Number(process.env.RAG_CHUNK_OVERLAP ?? DEFAULT_CHUNK_OVERLAP),
  };
}

export const createTextSplitter = () => {
  const { chunkSize, chunkOverlap } = getChunkConfig();
  return new RecursiveCharacterTextSplitter({
    chunkSize, //  (in terms of number of characters)
    chunkOverlap,
  });
};

// The uploaded file itself is the problem, so the message is meant for the user.
export class UnreadablePdfError extends Error {}

// Load, chunk and index a PDF: an in-memory vector store (embeddings) plus a
// BM25 keyword index over the same chunks. The server calls this once per
// upload and reuses the index for every question in that session, so the PDF
// isn't re-parsed and re-indexed on each query.
export const buildDocIndex = async (filePath) => {
  const apiKey = process.env.OPENAI_API_KEY;

  // step 1:
  const loader = new PDFLoader(filePath);

  let data;
  try {
    data = await loader.load();
  } catch (err) {
    throw new UnreadablePdfError(
      "Could not read this file as a PDF. It may be damaged, password-protected or another file type.",
      { cause: err },
    );
  }

  // step 2:
  const textSplitter = createTextSplitter();

  const splitDocs = await textSplitter.splitDocuments(data);
  // Scanned PDFs load fine but contain only images. Without this check they
  // upload "successfully" and every answer comes from the web.
  if (!splitDocs.some((doc) => /[\p{L}\p{N}]/u.test(doc.pageContent))) {
    throw new UnreadablePdfError(
      "No text found in this PDF. It may be a scan or contain only images.",
    );
  }

  if (splitDocs.length > limit("MAX_PASSAGES")) {
    throw new UnreadablePdfError("This PDF is too long for the demo. Please try a shorter one.");
  }

  // chunkId lets vector results and BM25 results refer to the same chunk.
  splitDocs.forEach((doc, i) => {
    doc.metadata = { ...doc.metadata, chunkId: i };
  });

  // step 3

  // Use Redis-cached embeddings to avoid re-computing chunk vectors on every query.
  // See cached-embeddings.js for the cache key design (SHA-256 of chunk content, 7-day TTL).
  const embeddings = new CachedEmbeddings({
    model: EMBEDDING_MODEL,
    timeout: EMBEDDING_TIMEOUT_MS,
    maxRetries: EMBEDDING_MAX_RETRIES,
    ...(apiKey && { apiKey }),
  });

  const vectorStore = await MemoryVectorStore.fromDocuments(splitDocs, embeddings);
  const bm25 = new BM25Index(splitDocs.map((doc) => doc.pageContent));

  return { vectorStore, bm25, chunks: splitDocs };
};

// Retrieve from an already-built document index and answer with the chat model.
export const answerFromIndex = async (index, query) => {
  const apiKey = process.env.OPENAI_API_KEY;

  // step 4-5: retrieval + qa w/ customize the prompt
  const model = new ChatOpenAI({
    model: CHAT_MODEL,
    ...(apiKey && { apiKey }),
  });

  const template = `Use the following pieces of context to answer the question at the end.
If you don't know the answer, just say that you don't know, don't try to make up an answer.
Use three sentences maximum and keep the answer as concise as possible.

{context}
Question: {question}
Helpful Answer:`;
  const prompt = PromptTemplate.fromTemplate(template);

  // Pick the top-4 chunks: vector-only or vector + BM25 fused with RRF,
  // depending on RAG_RETRIEVAL (see hybrid-retrieval.js). `confidence` is the
  // mean vector similarity of the chosen chunks; the hybrid ranker
  // (hybrid-ranker.js) uses it to weight the document answer against the web.
  const { results, confidence } = await retrieve(index, query);
  const relevantDocs = results.map((r) => r.doc);

  // Format context from retrieved documents
  const context = relevantDocs.map((doc) => doc.pageContent).join("\n\n");

  // Create a simple chain using the prompt template
  const formattedPrompt = await prompt.format({
    context,
    question: query,
  });

  // Get response from the model
  const response = await invokeWithTimeout(
    model,
    formattedPrompt,
    DOCUMENT_ANSWER_TIMEOUT_MS,
    "Document answer",
  );

  return {
    text: response.content,
    confidence,
    sources: results.map((r) => ({
      content: r.doc.pageContent,
      // Position in the PDF file, which can differ from the printed page number.
      page: r.doc.metadata?.loc?.pageNumber ?? null,
      similarity: r.similarity,
      vectorRank: r.vectorRank,
      bm25Rank: r.bm25Rank,
    })),
  };
};

// One-shot: build the store and answer in a single call. Used by the eval
// harness, which deliberately measures the full load→chunk→embed→answer path.
const chat = async (filePath = "./uploads/hbs-lean-startup.pdf", query) => {
  const index = await buildDocIndex(filePath);
  return answerFromIndex(index, query);
};

export default chat;
