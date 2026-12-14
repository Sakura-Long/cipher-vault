import type { EncryptedEnvelope, VaultItem } from "@/types/vault";

const KDF_ITERATIONS = 600_000;
const SALT_LENGTH = 16;
const IV_LENGTH = 12;
const AES_KEY_LENGTH = 256;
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

export class VaultDecryptionError extends Error {
  constructor() {
    super("解密失败：主密码错误或密文已被篡改。");
    this.name = "VaultDecryptionError";
  }
}

function requireWebCrypto(): Crypto {
  if (!globalThis.crypto?.subtle || !globalThis.crypto.getRandomValues) {
    throw new Error("当前环境不支持 Web Crypto API。");
  }
  return globalThis.crypto;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeBase64(value: string, field: string): Uint8Array {
  if (!value || value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new TypeError(`EncryptedEnvelope.${field} 不是有效的 Base64 数据。`);
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new TypeError(`EncryptedEnvelope.${field} 不是有效的 Base64 数据。`);
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

function validateEnvelope(value: unknown): asserts value is EncryptedEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("无效的 .cvault 文件：内容必须是加密包对象。");
  }
  const envelope = value as Record<string, unknown>;
  if (
    Object.keys(envelope).length !== ENVELOPE_KEYS.length ||
    ENVELOPE_KEYS.some((key) => !(key in envelope)) ||
    envelope.version !== 1 ||
    envelope.kdf !== "PBKDF2-SHA256" ||
    envelope.iterations !== KDF_ITERATIONS ||
    typeof envelope.salt !== "string" ||
    typeof envelope.iv !== "string" ||
    typeof envelope.ciphertext !== "string" ||
    !Number.isSafeInteger(envelope.revision) ||
    (envelope.revision as number) < 1 ||
    typeof envelope.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(envelope.updatedAt))
  ) {
    throw new TypeError("无效的 .cvault 文件：加密包字段或参数不符合规范。");
  }
  if (decodeBase64(envelope.salt, "salt").length !== SALT_LENGTH) {
    throw new TypeError("无效的 .cvault 文件：salt 必须为 16 bytes。");
  }
  if (decodeBase64(envelope.iv, "iv").length !== IV_LENGTH) {
    throw new TypeError("无效的 .cvault 文件：iv 必须为 12 bytes。");
  }
  if (decodeBase64(envelope.ciphertext, "ciphertext").length < 16) {
    throw new TypeError("无效的 .cvault 文件：ciphertext 缺少 AES-GCM 认证标签。");
  }
}

export async function deriveKey(
  masterPassword: string,
  salt: Uint8Array,
): Promise<CryptoKey> {
  if (typeof masterPassword !== "string" || masterPassword.length === 0) {
    throw new TypeError("主密码不能为空。");
  }
  if (!(salt instanceof Uint8Array) || salt.length !== SALT_LENGTH) {
    throw new TypeError("PBKDF2 salt 必须为 16 bytes。");
  }

  const cryptoApi = requireWebCrypto();
  const material = await cryptoApi.subtle.importKey(
    "raw",
    new TextEncoder().encode(masterPassword),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return cryptoApi.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: toArrayBuffer(salt), iterations: KDF_ITERATIONS },
    material,
    { name: "AES-GCM", length: AES_KEY_LENGTH },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function encryptVault(
  items: VaultItem[],
  masterPassword: string,
  revision: number,
): Promise<EncryptedEnvelope> {
  if (!Array.isArray(items)) {
    throw new TypeError("待加密密码库必须是数组。");
  }
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new TypeError("revision 必须是大于零的安全整数。");
  }

  const cryptoApi = requireWebCrypto();
  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_LENGTH));
  // A fresh IV is generated for every encryption/save operation.
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_LENGTH));
  const key = await deriveKey(masterPassword, salt);
  const plaintext = new TextEncoder().encode(JSON.stringify(items));
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: "AES-GCM", iv: toArrayBuffer(iv) },
    key,
    plaintext,
  );

  return {
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations: KDF_ITERATIONS,
    salt: encodeBase64(salt),
    iv: encodeBase64(iv),
    ciphertext: encodeBase64(new Uint8Array(ciphertext)),
    revision,
    updatedAt: new Date().toISOString(),
  };
}

export async function decryptVault(
  envelope: EncryptedEnvelope,
  masterPassword: string,
): Promise<VaultItem[]> {
  validateEnvelope(envelope);
  const cryptoApi = requireWebCrypto();
  const salt = decodeBase64(envelope.salt, "salt");
  const iv = decodeBase64(envelope.iv, "iv");
  const ciphertext = decodeBase64(envelope.ciphertext, "ciphertext");
  try {
    const key = await deriveKey(masterPassword, salt);
    const plaintext = await cryptoApi.subtle.decrypt(
      { name: "AES-GCM", iv: toArrayBuffer(iv) },
      key,
      toArrayBuffer(ciphertext),
    );
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
    if (!Array.isArray(parsed)) {
      throw new TypeError("解密后的密码库格式无效。");
    }
    return parsed as VaultItem[];
  } catch (error) {
    if (error instanceof TypeError && error.message === "解密后的密码库格式无效。") {
      throw error;
    }
    throw new VaultDecryptionError();
  }
}

/** Serialize an encrypted envelope for writing to a local .cvault file. */
export function serializeCvault(envelope: EncryptedEnvelope): string {
  validateEnvelope(envelope);
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/** Parse and validate the JSON contents of a local .cvault file. */
export function parseCvault(serialized: string): EncryptedEnvelope {
  if (typeof serialized !== "string") {
    throw new TypeError("无效的 .cvault 文件：文件内容必须是文本。");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized.replace(/^\uFEFF/, ""));
  } catch {
    throw new TypeError("无效的 .cvault 文件：JSON 格式错误。");
  }
  validateEnvelope(parsed);
  return parsed;
}
