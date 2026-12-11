import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

const envPath = path.resolve(process.cwd(), ".env");
if (!process.env.DATABASE_URL && fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const globalForDb = globalThis as unknown as {
  pool?: Pool;
};

export function getConnectionString(): string {
  return (
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@localhost:5433/agentpulse"
  );
}

export const pool =
  globalForDb.pool ??
  new Pool({
    connectionString: getConnectionString(),
    max: 10,
  });

if (process.env.NODE_ENV !== "production") {
  globalForDb.pool = pool;
}

export const db = drizzle(pool, { schema });

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

export function generateApiKey(prefix = "agp_live"): {
  rawKey: string;
  keyHash: string;
} {
  const token = crypto.randomBytes(24).toString("hex");
  const rawKey = `${prefix}_${token}`;
  return {
    rawKey,
    keyHash: hashApiKey(rawKey),
  };
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(20).toString("hex")}`;
}
