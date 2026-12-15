export const VAULT_FOLDERS = [
  "01-核心基建",
  "02-金融支付",
  "03-开发与业务",
  "04-日常低频",
] as const;

export type VaultFolder = (typeof VAULT_FOLDERS)[number];

export type VaultMode = "local" | "server";

export type VaultStorageRuntime = "electron" | "capacitor" | "web-local" | "web-server";

export interface HiddenField {
  name: string;
  value: string;
}

export interface VaultItem {
  id: string;
  folder: VaultFolder;
  name: string;
  uri: string;
  username: string;
  password: string;
  hiddenFields: HiddenField[];
  notes: string;
  updatedAt: string;
  favorite?: boolean;
  passwordHistory?: PasswordHistoryEntry[];
}

export interface PasswordHistoryEntry {
  password: string;
  changedAt: string;
}

export type VaultItemInput = Omit<VaultItem, "id" | "updatedAt">;

export type VaultItemUpdates = Partial<VaultItemInput>;

export interface PasswordGeneratorOptions {
  length?: number;
  lowercase?: boolean;
  uppercase?: boolean;
  numbers?: boolean;
  symbols?: boolean;
  excludeAmbiguous?: boolean;
}

export type PasswordStrengthScore = 0 | 1 | 2 | 3 | 4;

export interface PasswordStrengthEvaluation {
  score: PasswordStrengthScore;
  label: "非常弱" | "较弱" | "一般" | "较强" | "很强";
  entropyBits: number;
  feedback: string[];
}

export type VaultItemSortMode = "updatedAt" | "name";

/** Minimal encrypted-data bridge exposed by Electron preload. */
export interface CipherDesktopBridge {
  readVault(): Promise<string | null>;
  writeVault(envelopeJson: string): Promise<void>;
  clearVault(): Promise<void>;
}

declare global {
  interface Window {
    cipherDesktop?: CipherDesktopBridge;
  }
}

export interface EncryptedEnvelope {
  version: 1;
  kdf: "PBKDF2-SHA256";
  iterations: 600_000;
  salt: string;
  iv: string;
  ciphertext: string;
  revision: number;
  updatedAt: string;
}
