import { env } from "cloudflare:workers";
import { z } from "zod";
import {
  assertEmbeddingDimensions,
  deterministicEmbedding,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
} from "./embedding-contract";

export {
  assertEmbeddingDimensions,
  deterministicEmbedding,
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  vectorLiteral,
} from "./embedding-contract";

const responseSchema = z.object({
  data: z.array(z.array(z.number())),
});

type EmbeddingEnvironment = {
  AI: Ai;
  EMBEDDING_PROVIDER?: "workers-ai" | "deterministic";
};

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const runtime = env as unknown as EmbeddingEnvironment;
  if (runtime.EMBEDDING_PROVIDER === "deterministic") {
    return texts.map(deterministicEmbedding);
  }

  const raw = await runtime.AI.run(EMBEDDING_MODEL, { text: texts });
  const result = responseSchema.parse(raw);
  if (result.data.length !== texts.length) {
    throw new Error(
      `Workers AI returned ${result.data.length} embeddings for ${texts.length} texts.`,
    );
  }
  return assertEmbeddingDimensions(result.data);
}
