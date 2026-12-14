import { encryptVault, parseCvault } from "@/lib/crypto";
import type { EncryptedEnvelope, VaultItem } from "@/types/vault";

const DATABASE_NAME = "cipher-vault-db";
const DATABASE_VERSION = 1;
const STORE_NAME = "vault";
const RECORD_KEY = "primary";

let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("当前环境不支持 IndexedDB；请在浏览器安全上下文中使用本地保险库。"));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => {
        database.close();
        databasePromise = null;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error ?? new Error("无法打开本地保险库存储。"));
  });

  void databasePromise.catch(() => {
    databasePromise = null;
  });
  return databasePromise;
}

function runRequest<T>(
  mode: IDBTransactionMode,
  createRequest: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDatabase().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = database.transaction(STORE_NAME, mode);
        } catch (error) {
          reject(error);
          return;
        }

        let request: IDBRequest<T>;
        let result: T;
        let requestSucceeded = false;
        let settled = false;
        const fail = (error: unknown) => {
          if (settled) return;
          settled = true;
          reject(error instanceof Error ? error : new Error("本地保险库事务失败。"));
        };

        transaction.oncomplete = () => {
          if (settled) return;
          if (!requestSucceeded) {
            fail(new Error("本地保险库事务未返回结果。"));
            return;
          }
          settled = true;
          resolve(result);
        };
        transaction.onerror = () => fail(transaction.error ?? new Error("本地保险库事务失败。"));
        transaction.onabort = () => fail(transaction.error ?? new Error("本地保险库事务已中止。"));

        try {
          request = createRequest(transaction.objectStore(STORE_NAME));
        } catch (error) {
          try {
            transaction.abort();
          } catch {
            // The transaction may already be inactive.
          }
          fail(error);
          return;
        }
        request.onsuccess = () => {
          result = request.result;
          requestSucceeded = true;
        };
        request.onerror = () => fail(request.error ?? new Error("本地保险库请求失败。"));
      }),
  );
}

function validateAndCloneEnvelope(value: unknown): EncryptedEnvelope {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw new TypeError("只能保存结构有效的加密保险库密文包。");
  }
  if (!serialized) throw new TypeError("只能保存结构有效的加密保险库密文包。");
  try {
    return parseCvault(serialized);
  } catch {
    throw new TypeError("只能保存结构有效的加密保险库密文包。");
  }
}

function readStoredEnvelope(value: unknown): EncryptedEnvelope {
  return validateAndCloneEnvelope(value);
}

/** True only when the primary record exists and contains a valid encrypted envelope. */
export async function hasLocalVault(): Promise<boolean> {
  const value = await runRequest<unknown>("readonly", (store) => store.get(RECORD_KEY));
  if (value === undefined) return false;
  readStoredEnvelope(value);
  return true;
}

/** Load the encrypted local vault, or null when this browser has no primary record. */
export async function loadLocalVault(): Promise<EncryptedEnvelope | null> {
  const value = await runRequest<unknown>("readonly", (store) => store.get(RECORD_KEY));
  return value === undefined ? null : readStoredEnvelope(value);
}

/** Persist only the validated EncryptedEnvelope under the fixed primary key. */
export async function saveLocalVault(envelope: EncryptedEnvelope): Promise<void> {
  const safeEnvelope = validateAndCloneEnvelope(envelope);
  await runRequest<IDBValidKey>("readwrite", (store) => store.put(safeEnvelope, RECORD_KEY));
}

/**
 * Re-encrypt entries with a fresh random salt + IV as a brand-new local vault
 * lineage (revision always starts at 1) and persist the validated envelope.
 * Any revision number from an imported .cvault is intentionally discarded so a
 * hostile/huge source revision can never make the next revision + 1 save
 * overflow Number.MAX_SAFE_INTEGER and brick local saving.
 */
export async function reencryptAndSaveLocalVault(
  items: VaultItem[],
  masterPassword: string,
): Promise<EncryptedEnvelope> {
  const envelope = await encryptVault(items, masterPassword, 1);
  await saveLocalVault(envelope);
  return envelope;
}

/** Delete the local encrypted envelope without storing or retaining plaintext. */
export async function clearLocalVault(): Promise<void> {
  await runRequest<undefined>("readwrite", (store) => store.delete(RECORD_KEY));
}
