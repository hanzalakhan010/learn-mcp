import { describe, expect, it } from "vitest";
import {
  assertEmbeddingDimensions,
  deterministicEmbedding,
  EMBEDDING_DIMENSIONS,
  vectorLiteral,
} from "../src/embeddings";

describe("embeddings", () => {
  it("creates stable, normalized test vectors with the production dimensions", () => {
    const first = deterministicEmbedding("new customer discount policy");
    const second = deterministicEmbedding("new customer discount policy");
    expect(first).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(first).toEqual(second);
    expect(Math.sqrt(first.reduce((sum, value) => sum + value * value, 0))).toBeCloseTo(1);
  });

  it("rejects dimension mismatches before they reach pgvector", () => {
    expect(() => assertEmbeddingDimensions([[1, 2, 3]])).toThrow(
      "expected 1024",
    );
  });

  it("serializes validated vectors for parameterized pgvector queries", () => {
    expect(vectorLiteral(deterministicEmbedding("returns"))).toMatch(/^\[.+\]$/);
  });
});
