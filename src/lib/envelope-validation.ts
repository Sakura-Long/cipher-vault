import type { EncryptedEnvelope } from "@/types/vault";

const ENVELOPE_KEYS = [
  "version",
  "kdf",
  "iterations",
  "salt",
  "iv",
  "ciphertext",
  "revision",
  "updatedAt",
] as const;

const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function decodeBase64Strict(value: string): Buffer | null {
  if (!value || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) return null;
  return Buffer.from(value, "base64");
}

/**
 * Server-side structural validation of a client-submitted EncryptedEnvelope.
 * Mirrors the crypto core contract without performing any decryption.
 */
export function isValidEnvelope(value: unknown): value is EncryptedEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  const keys = Object.keys(envelope);
  if (keys.length !== ENVELOPE_KEYS.length) return false;
  if (!ENVELOPE_KEYS.every((key) => key in envelope)) return false;
  if (
    envelope.version !== 1 ||
    envelope.kdf !== "PBKDF2-SHA256" ||
    envelope.iterations !== 600_000 ||
    typeof envelope.salt !== "string" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ciphertext !== "string" ||
    !Number.isSafeInteger(envelope.revision) ||
    (envelope.revision as number) < 1 ||
    typeof envelope.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(envelope.updatedAt))
  ) {
    return false;
  }
  const salt = decodeBase64Strict(envelope.salt);
  const iv = decodeBase64Strict(envelope.iv);
  const ciphertext = decodeBase64Strict(envelope.ciphertext);
  if (!salt || salt.length !== 16) return false;
  if (!iv || iv.length !== 12) return false;
  if (!ciphertext || ciphertext.length < 16) return false;
  return true;
}
