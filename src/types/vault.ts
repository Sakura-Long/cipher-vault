export const VAULT_FOLDERS = [
  "01-核心基建",
  "02-金融支付",
  "03-开发与业务",
  "04-日常低频",
] as const;

export type VaultFolder = (typeof VAULT_FOLDERS)[number];

export type VaultMode = "local" | "server";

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
}

export type VaultItemInput = Omit<VaultItem, "id" | "updatedAt">;

export type VaultItemUpdates = Partial<VaultItemInput>;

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
