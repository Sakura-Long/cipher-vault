import { mkdirSync } from "node:fs";
import path from "node:path";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { PrismaClient } from "@/generated/prisma/client";

const DEFAULT_DATABASE_URL = "file:./storage/ciphervault.db";

const CREATE_VAULT_STORAGE_TABLE = `CREATE TABLE IF NOT EXISTS "VaultStorage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "envelopeJson" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
)`;

interface PrismaGlobals {
  __cipherVaultPrisma?: PrismaClient;
  __cipherVaultSchemaReady?: Promise<void>;
}

const globalForPrisma = globalThis as unknown as PrismaGlobals;

function databaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  return url || DEFAULT_DATABASE_URL;
}

function resolveSqliteFilePath(url: string): string | null {
  if (!url.startsWith("file:")) return null;
  let filePath = url.slice("file:".length);
  const queryIndex = filePath.indexOf("?");
  if (queryIndex >= 0) filePath = filePath.slice(0, queryIndex);
  try {
    filePath = decodeURIComponent(filePath);
  } catch {
    // Keep the raw path if decoding fails.
  }
  if (!filePath) return null;
  return path.resolve(/* turbopackIgnore: true */ process.cwd(), filePath);
}

function createPrismaClient(): PrismaClient {
  const url = databaseUrl();
  const filePath = resolveSqliteFilePath(url);
  if (filePath) {
    mkdirSync(path.dirname(filePath), { recursive: true });
  }
  const adapter = new PrismaLibSql({ url });
  return new PrismaClient({ adapter });
}

function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.__cipherVaultPrisma) {
    globalForPrisma.__cipherVaultPrisma = createPrismaClient();
  }
  return globalForPrisma.__cipherVaultPrisma;
}

/**
 * Returns the singleton Prisma client and makes sure the single-row
 * VaultStorage table exists, even on a brand-new SQLite database file.
 */
export async function getDb(): Promise<PrismaClient> {
  const prisma = getPrismaClient();
  if (!globalForPrisma.__cipherVaultSchemaReady) {
    globalForPrisma.__cipherVaultSchemaReady = prisma
      .$executeRawUnsafe(CREATE_VAULT_STORAGE_TABLE)
      .then(() => undefined)
      .catch((error: unknown) => {
        globalForPrisma.__cipherVaultSchemaReady = undefined;
        throw error;
      });
  }
  await globalForPrisma.__cipherVaultSchemaReady;
  return prisma;
}
