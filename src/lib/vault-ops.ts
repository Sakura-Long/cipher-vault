import { VAULT_FOLDERS, type VaultFolder, type VaultItem, type VaultItemInput, type VaultItemUpdates } from "@/types/vault";

const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";
const UPPERCASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{}:,.?";
const ALL_CHARACTERS = LOWERCASE + UPPERCASE + DIGITS + SYMBOLS;
const MAX_PASSWORD_LENGTH = 256;

function randomIndex(maxExclusive: number): number {
  if (!Number.isSafeInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > 0x1_0000_0000) {
    throw new RangeError("随机采样范围无效。");
  }
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error("当前环境不支持安全随机数生成。");
  }

  const range = 0x1_0000_0000;
  const limit = Math.floor(range / maxExclusive) * maxExclusive;
  const sample = new Uint32Array(1);
  do {
    globalThis.crypto.getRandomValues(sample);
  } while (sample[0] >= limit);
  return sample[0] % maxExclusive;
}

function cloneHiddenFields(fields: VaultItem["hiddenFields"]): VaultItem["hiddenFields"] {
  if (!Array.isArray(fields)) throw new TypeError("hiddenFields 必须是数组。");
  return fields.map((field) => {
    if (!field || typeof field.name !== "string" || typeof field.value !== "string") {
      throw new TypeError("每个隐藏字段都必须包含文本 name 和 value。");
    }
    return { name: field.name, value: field.value };
  });
}

function assertFolder(folder: unknown): asserts folder is VaultFolder {
  if (typeof folder !== "string" || !(VAULT_FOLDERS as readonly string[]).includes(folder)) {
    throw new TypeError("folder 必须是受支持的保险库分类。");
  }
}

function timestamp(date: Date): string {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) {
    throw new TypeError("更新时间必须是有效日期。");
  }
  return date.toISOString();
}

function cloneItem(item: VaultItem): VaultItem {
  if (!item || typeof item.id !== "string" || item.id.length === 0) {
    throw new TypeError("保险库条目必须包含非空 id。");
  }
  assertFolder(item.folder);
  for (const field of ["name", "uri", "username", "password", "notes", "updatedAt"] as const) {
    if (typeof item[field] !== "string") throw new TypeError(`${field} 必须是字符串。`);
  }
  const updatedAt = Date.parse(item.updatedAt);
  if (!Number.isFinite(updatedAt)) throw new TypeError("updatedAt 必须是有效时间戳。");
  return { ...item, hiddenFields: cloneHiddenFields(item.hiddenFields) };
}

function assertItems(items: VaultItem[]): void {
  if (!Array.isArray(items)) throw new TypeError("保险库条目必须是数组。");
}

/** Create a new validated item without modifying the supplied input. */
export function createVaultItem(input: VaultItemInput, now = new Date()): VaultItem {
  if (!input || typeof input !== "object") throw new TypeError("新条目输入无效。");
  assertFolder(input.folder);
  const item: VaultItem = {
    id: globalThis.crypto?.randomUUID?.() ?? createUuidFromRandomValues(),
    folder: input.folder,
    name: input.name,
    uri: input.uri,
    username: input.username,
    password: input.password,
    hiddenFields: cloneHiddenFields(input.hiddenFields),
    notes: input.notes,
    updatedAt: timestamp(now),
  };
  return cloneItem(item);
}

function createUuidFromRandomValues(): string {
  if (!globalThis.crypto?.getRandomValues) throw new Error("当前环境不支持安全随机数生成。");
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Replace an item by id and advance its updatedAt timestamp. */
export function updateVaultItem(
  items: VaultItem[],
  id: string,
  updates: VaultItemUpdates,
  now = new Date(),
): VaultItem[] {
  assertItems(items);
  if (typeof id !== "string" || id.length === 0) throw new TypeError("条目 id 不能为空。");
  if (!updates || typeof updates !== "object") throw new TypeError("条目更新内容无效。");
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new RangeError(`找不到 id 为 ${id} 的保险库条目。`);

  const current = cloneItem(items[index]);
  const next: VaultItem = {
    ...current,
    ...updates,
    id: current.id,
    updatedAt: timestamp(now),
    hiddenFields: updates.hiddenFields === undefined ? current.hiddenFields : cloneHiddenFields(updates.hiddenFields),
  };
  return items.map((item, itemIndex) => (itemIndex === index ? cloneItem(next) : cloneItem(item)));
}

/** Delete an item by id. Missing ids leave the logical contents unchanged. */
export function deleteVaultItem(items: VaultItem[], id: string): VaultItem[] {
  assertItems(items);
  if (typeof id !== "string" || id.length === 0) throw new TypeError("条目 id 不能为空。");
  return items.filter((item) => item.id !== id).map(cloneItem);
}

function newerItem(left: VaultItem, right: VaultItem): VaultItem {
  const leftTime = Date.parse(left.updatedAt);
  const rightTime = Date.parse(right.updatedAt);
  if (!Number.isFinite(leftTime) || !Number.isFinite(rightTime)) {
    throw new TypeError("合并条目的 updatedAt 必须是有效时间戳。");
  }
  return cloneItem(rightTime > leftTime ? right : left);
}

/** Merge by id, retaining original order and appending previously unseen incoming items. */
export function mergeVaultItems(existing: VaultItem[], incoming: VaultItem[]): VaultItem[] {
  assertItems(existing);
  assertItems(incoming);
  const merged: VaultItem[] = [];
  const indexById = new Map<string, number>();

  for (const item of existing) {
    const safeItem = cloneItem(item);
    const existingIndex = indexById.get(safeItem.id);
    if (existingIndex === undefined) {
      indexById.set(safeItem.id, merged.length);
      merged.push(safeItem);
    } else {
      merged[existingIndex] = newerItem(merged[existingIndex], safeItem);
    }
  }

  for (const item of incoming) {
    const safeItem = cloneItem(item);
    const existingIndex = indexById.get(safeItem.id);
    if (existingIndex === undefined) {
      indexById.set(safeItem.id, merged.length);
      merged.push(safeItem);
    } else {
      merged[existingIndex] = newerItem(merged[existingIndex], safeItem);
    }
  }
  return merged;
}

/** Generate a cryptographically secure password with each character class represented. */
export function generateStrongPassword(length = 16): string {
  if (!Number.isSafeInteger(length) || length < 4 || length > MAX_PASSWORD_LENGTH) {
    throw new RangeError(`密码长度必须是 4 到 ${MAX_PASSWORD_LENGTH} 之间的整数。`);
  }
  if (!globalThis.crypto?.getRandomValues) throw new Error("当前环境不支持安全随机数生成。");

  const characters = [
    LOWERCASE[randomIndex(LOWERCASE.length)],
    UPPERCASE[randomIndex(UPPERCASE.length)],
    DIGITS[randomIndex(DIGITS.length)],
    SYMBOLS[randomIndex(SYMBOLS.length)],
  ];
  while (characters.length < length) {
    characters.push(ALL_CHARACTERS[randomIndex(ALL_CHARACTERS.length)]);
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1);
    [characters[index], characters[swapIndex]] = [characters[swapIndex], characters[index]];
  }
  return characters.join("");
}
