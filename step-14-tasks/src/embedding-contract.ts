export const EMBEDDING_MODEL = "@cf/baai/bge-m3" as const;
export const EMBEDDING_DIMENSIONS = 1024;

function hashToken(token: string): number {
  let hash = 2166136261;
  for (const character of token) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function normalized(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (magnitude === 0) return vector;
  return vector.map((value) => value / magnitude);
}

/**
 * Stable bag-of-words vectors keep unit tests offline. They are deliberately
 * not a quality substitute for bge-m3 and are never selected in production.
 */
export function deterministicEmbedding(text: string): number[] {
  const vector = Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const aliases: Record<string, string> = {
    account: "customer",
    buyer: "customer",
    customers: "customer",
    cut: "discount",
    discounts: "discount",
    defective: "broken",
    established: "established",
    invoice: "payment",
    item: "product",
    items: "product",
    opened: "opened",
    pay: "payment",
    price: "discount",
    products: "product",
    refundable: "return",
    regular: "established",
    representative: "representative",
    representatives: "representative",
    returned: "return",
    sealed: "unopened",
    send: "return",
    sales: "representative",
    work: "broken",
  };
  const stopWords = new Set([
    "a", "an", "and", "are", "as", "at", "be", "can", "does", "during",
    "for", "give", "have", "how", "i", "in", "is", "it", "much", "not",
    "of", "off", "on", "or", "take", "that", "the", "their", "to", "up",
    "what", "when", "with",
  ]);
  const rawTokens = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const tokens = new Set(
    rawTokens
      .filter((token) => !stopWords.has(token))
      .map((token) => aliases[token] ?? token),
  );
  for (const token of tokens) {
    vector[hashToken(token) % EMBEDDING_DIMENSIONS] += 1;
  }
  return normalized(vector);
}

export function assertEmbeddingDimensions(vectors: number[][]): number[][] {
  for (const [index, vector] of vectors.entries()) {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding ${index} has ${vector.length} dimensions; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    if (vector.some((value) => !Number.isFinite(value))) {
      throw new Error(`Embedding ${index} contains a non-finite value.`);
    }
  }
  return vectors;
}

export function vectorLiteral(vector: number[]): string {
  assertEmbeddingDimensions([vector]);
  return `[${vector.join(",")}]`;
}
