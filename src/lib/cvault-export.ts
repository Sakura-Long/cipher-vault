import { Capacitor } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { serializeCvault } from "@/lib/crypto";
import type { EncryptedEnvelope } from "@/types/vault";

export interface CvaultExportResult {
  fileName: string;
  method: "native-share" | "download";
  canceled: boolean;
}

export function buildCvaultFileName(now = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d+Z$/, "")
    .replace(/[-:]/g, "")
    .replace("T", "-");
  return `ciphervault-${stamp}.cvault`;
}

function isShareCanceled(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase();
  return normalized.includes("cancel") || normalized.includes("abort");
}

/**
 * Export the current encrypted envelope as a .cvault backup.
 * - Native (Capacitor): write ONLY the ciphertext envelope into the app cache
 *   via Filesystem and open the system share sheet via Share.
 * - Web/Electron: trigger a standard browser download of the same ciphertext JSON.
 */
export async function exportCvaultBackup(envelope: EncryptedEnvelope): Promise<CvaultExportResult> {
  const serialized = serializeCvault(envelope);
  const fileName = buildCvaultFileName();

  if (Capacitor.isNativePlatform()) {
    const written = await Filesystem.writeFile({
      path: `exports/${fileName}`,
      directory: Directory.Cache,
      encoding: Encoding.UTF8,
      data: serialized,
      recursive: true,
    });
    try {
      await Share.share({
        title: "CipherVault 加密备份",
        text: "CipherVault .cvault 离线加密备份（纯密文包）",
        files: [written.uri],
        dialogTitle: "导出或分享 .cvault 加密备份",
      });
      return { fileName, method: "native-share", canceled: false };
    } catch (error) {
      if (isShareCanceled(error)) return { fileName, method: "native-share", canceled: true };
      throw error;
    }
  }

  const blob = new Blob([serialized], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { fileName, method: "download", canceled: false };
}
