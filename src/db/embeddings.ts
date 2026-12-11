import { EMBEDDING_DIMENSIONS } from "./schema";

const CONCEPT_GROUPS: string[][] = [
  ["diwali", "festive", "festival", "sale", "discount", "offer", "promo", "deal"],
  ["swiggy", "zomato", "food", "delivery", "dining", "restaurant", "grocery", "meal"],
  ["upi", "payment", "payments", "checkout", "cashback", "wallet", "merchant", "phonepe"],
  ["card", "cards", "credit", "debit", "bank", "hdfc", "emi", "loan", "rewards"],
  ["flipkart", "ecommerce", "retail", "shopping", "electronics", "smartphone", "laptop"],
  ["auto", "bajaj", "ev", "electric", "scooter", "mobility", "chetak", "vehicle"],
  ["travel", "flight", "hotel", "holiday", "booking", "lounge", "airport"],
  ["cloud", "saas", "api", "telecom", "5g", "streaming", "subscription"],
];

/**
 * Deterministic 1536-dimensional normalized embedding generator for local seeding
 * and offline development. Concept clusters share base dimensions so pgvector
 * cosine similarity queries return meaningful semantic rankings immediately.
 */
export function generateDeterministicEmbedding(
  text: string,
  dimensions = EMBEDDING_DIMENSIONS
): number[] {
  const vec = new Array<number>(dimensions).fill(0);
  const lower = text.toLowerCase();

  // Populate semantic concept bands in the first 512 dimensions
  CONCEPT_GROUPS.forEach((keywords, groupIdx) => {
    let hits = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) hits += 1;
    }
    if (hits > 0) {
      const bandStart = groupIdx * 64;
      for (let offset = 0; offset < 48; offset++) {
        vec[bandStart + offset] += 1.0 + hits * 0.25;
      }
    }
  });

  // Feature-hash individual tokens into the remaining dimensions
  const tokens = lower.split(/[^a-z0-9]+/).filter((t) => t.length >= 2);
  for (const token of tokens) {
    let h = 2166136261;
    for (let i = 0; i < token.length; i++) {
      h ^= token.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = 512 + ((h >>> 0) % (dimensions - 512));
    vec[idx] += 1.0;
  }

  // Normalize to unit vector for cosine distance (<=>)
  let normSq = 0;
  for (let i = 0; i < dimensions; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq) || 1;
  return vec.map((v) => Number((v / norm).toFixed(6)));
}
