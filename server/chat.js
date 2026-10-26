import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";
import { MemoryVectorStore } from "@langchain/classic/vectorstores/memory";
import { ChatOpenAI } from "@langchain/openai";
import { PromptTemplate } from "@langchain/core/prompts";
import { PDFLoader } from "@langchain/community/document_loaders/fs/pdf";
import { CachedEmbeddings } from "./cached-embeddings.js";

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

// Load, chunk and embed a PDF into an in-memory vector store. The server calls
// this once per upload and reuses the store for every question in that session,
// so the PDF isn't re-parsed and re-indexed on each query.
export const buildVectorStore = async (filePath) => {
  const apiKey = process.env.OPENAI_API_KEY;

  // step 1:
  const loader = new PDFLoader(filePath);

  const data = await loader.load();

  // step 2:
  const textSplitter = createTextSplitter();

  const splitDocs = await textSplitter.splitDocuments(data);

  // step 3

  // Use Redis-cached embeddings to avoid re-computing chunk vectors on every query.
  // See cached-embeddings.js for the cache key design (SHA-256 of chunk content, 7-day TTL).
  const embeddings = new CachedEmbeddings({
    model: EMBEDDING_MODEL,
    ...(apiKey && { apiKey }),
  });

  return MemoryVectorStore.fromDocuments(splitDocs, embeddings);
};

// Retrieve from an already-built vector store and answer with GPT-5.
export const answerFromStore = async (vectorStore, query) => {
  const apiKey = process.env.OPENAI_API_KEY;

  // step 4-5: retrieval + qa w/ customize the prompt
  const model = new ChatOpenAI({
    model: "gpt-5",
    ...(apiKey && { apiKey }),
  });

  const template = `Use the following pieces of context to answer the question at the end.
If you don't know the answer, just say that you don't know, don't try to make up an answer.
Use three sentences maximum and keep the answer as concise as possible.

{context}
Question: {question}
Helpful Answer:`;
  const prompt = PromptTemplate.fromTemplate(template);

  // Retrieve top-4 chunks WITH similarity scores.
  // The scores let the hybrid ranker (see hybrid-ranker.js) judge how confident
  // RAG is about the answer, which decides the fusion weighting with web results.
  const docsWithScores = await vectorStore.similaritySearchWithScore(query, 4);
  const relevantDocs = docsWithScores.map(([doc]) => doc);

  // Average the top-k similarity scores into a single "RAG confidence" signal.
  // Range: 0 (no semantic match anywhere) to 1 (perfect match).
  const confidence =
    docsWithScores.length > 0
      ? docsWithScores.reduce((sum, [, score]) => sum + score, 0) /
        docsWithScores.length
      : 0;

  // Format context from retrieved documents
  const context = relevantDocs.map((doc) => doc.pageContent).join("\n\n");

  // Create a simple chain using the prompt template
  const formattedPrompt = await prompt.format({
    context,
    question: query,
  });

  // Get response from the model
  const response = await model.invoke(formattedPrompt);

  return {
    text: response.content,
    confidence,
    sources: docsWithScores.map(([doc, score]) => ({
      content: doc.pageContent,
      similarity: score,
    })),
  };
};

// One-shot: build the store and answer in a single call. Used by the eval
// harness, which deliberately measures the full load→chunk→embed→answer path.
const chat = async (filePath = "./uploads/hbs-lean-startup.pdf", query) => {
  const vectorStore = await buildVectorStore(filePath);
  return answerFromStore(vectorStore, query);
};

export default chat;
