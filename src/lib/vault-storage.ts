import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { parseCvault, serializeCvault } from "@/lib/crypto";
import { clearLocalVault, hasLocalVault, loadLocalVault, saveLocalVault } from "@/lib/local-vault";
import type { EncryptedEnvelope, VaultMode, VaultStorageRuntime } from "@/types/vault";

const CAPACITOR_VAULT_PATH = "ciphervault-local.cvault";

export interface VaultStorageAdapter {
  readonly runtime: VaultStorageRuntime;
  has(): Promise<boolean>;
  load(): Promise<EncryptedEnvelope | null>;
  save(envelope: EncryptedEnvelope): Promise<void>;
  clear(): Promise<void>;
}

function validateEnvelope(value: unknown): EncryptedEnvelope {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new TypeError("只能保存结构有效的加密保险库密文包。");
  }
  if (!json) throw new TypeError("只能保存结构有效的加密保险库密文包。");
  return parseCvault(json);
}

function requireDesktopBridge() {
  if (typeof window === "undefined" || !window.cipherDesktop) {
    throw new Error("Electron 密文存储桥接不可用。");
  }
  return window.cipherDesktop;
}

function capacitorFileExists(): Promise<boolean> {
  return Filesystem.stat({ path: CAPACITOR_VAULT_PATH, directory: Directory.Data })
    .then(() => true)
    .catch((error: unknown) => {
      const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
      const message = error instanceof Error ? error.message.toLowerCase() : "";
      if (code === "FILE_NOTFound" || code === "ENOENT" || message.includes("not found") || message.includes("does not exist")) return false;
      throw new Error("无法检查 Android 本地保险库文件。", { cause: error });
    });
}

export function detectVaultStorageRuntime(mode: VaultMode = "local"): VaultStorageRuntime {
  if (mode === "server") return "web-server";
  if (typeof window !== "undefined" && window.cipherDesktop) return "electron";
  if (Capacitor.isNativePlatform()) return "capacitor";
  return "web-local";
}

/** Selects encrypted-envelope-only storage for the current client runtime. */
export function createVaultStorageAdapter(runtime = detectVaultStorageRuntime()): VaultStorageAdapter {
  if (runtime === "web-server") {
    throw new Error("服务端模式通过现有保险库 API 保存密文，不使用本地存储适配器。");
  }

  if (runtime === "electron") {
    return {
      runtime,
      async has() {
        const serialized = await requireDesktopBridge().readVault();
        if (serialized === null) return false;
        parseCvault(serialized);
        return true;
      },
      async load() {
        const serialized = await requireDesktopBridge().readVault();
        return serialized === null ? null : parseCvault(serialized);
      },
      async save(envelope) {
        await requireDesktopBridge().writeVault(serializeCvault(validateEnvelope(envelope)));
      },
      async clear() {
        await requireDesktopBridge().clearVault();
      },
    };
  }

  if (runtime === "capacitor") {
    return {
      runtime,
      async has() {
        const exists = await capacitorFileExists();
        if (exists) await this.load();
        return exists;
      },
      async load() {
        if (!(await capacitorFileExists())) return null;
        try {
          const result = await Filesystem.readFile({ path: CAPACITOR_VAULT_PATH, directory: Directory.Data, encoding: Encoding.UTF8 });
          if (typeof result.data !== "string") throw new TypeError("保险库文件必须为 UTF-8 文本。");
          return parseCvault(result.data);
        } catch (error) {
          throw new Error("无法读取或验证 Android 本地保险库密文。", { cause: error });
        }
      },
      async save(envelope) {
        const serialized = serializeCvault(validateEnvelope(envelope));
        await Filesystem.writeFile({ path: CAPACITOR_VAULT_PATH, directory: Directory.Data, encoding: Encoding.UTF8, data: serialized, recursive: true });
      },
      async clear() {
        if (await capacitorFileExists()) await Filesystem.deleteFile({ path: CAPACITOR_VAULT_PATH, directory: Directory.Data });
      },
    };
  }

  return {
    runtime: "web-local",
    has: hasLocalVault,
    load: loadLocalVault,
    async save(envelope) {
      await saveLocalVault(validateEnvelope(envelope));
    },
    clear: clearLocalVault,
  };
}
