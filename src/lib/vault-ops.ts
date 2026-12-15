import { VAULT_FOLDERS, type PasswordGeneratorOptions, type PasswordStrengthEvaluation, type VaultFolder, type VaultItem, type VaultItemInput, type VaultItemSortMode, type VaultItemUpdates } from "@/types/vault";

const LOWERCASE = "abcdefghijklmnopqrstuvwxyz";
const UPPERCASE = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const DIGITS = "0123456789";
const SYMBOLS = "!@#$%^&*()-_=+[]{}:,.?";
const AMBIGUOUS_CHARACTERS = new Set("0O1lI");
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
  if (item.favorite !== undefined && typeof item.favorite !== "boolean") throw new TypeError("favorite 必须是布尔值。");
  if (item.passwordHistory !== undefined && (!Array.isArray(item.passwordHistory) || item.passwordHistory.some((entry) => !entry || typeof entry.password !== "string" || typeof entry.changedAt !== "string" || !Number.isFinite(Date.parse(entry.changedAt))))) {
    throw new TypeError("passwordHistory 必须是有效的密码历史记录数组。");
  }
  return {
    ...item,
    hiddenFields: cloneHiddenFields(item.hiddenFields),
    ...(item.passwordHistory === undefined ? {} : { passwordHistory: item.passwordHistory.slice(0, 5).map((entry) => ({ ...entry })) }),
  };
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
    ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
    ...(input.passwordHistory === undefined ? {} : { passwordHistory: input.passwordHistory.map((entry) => ({ ...entry })) }),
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
  options: { trackPasswordHistory?: boolean } = {},
): VaultItem[] {
  assertItems(items);
  if (typeof id !== "string" || id.length === 0) throw new TypeError("条目 id 不能为空。");
  if (!updates || typeof updates !== "object") throw new TypeError("条目更新内容无效。");
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) throw new RangeError(`找不到 id 为 ${id} 的保险库条目。`);

  const current = cloneItem(items[index]);
  const updatedAt = timestamp(now);
  const passwordChanged = updates.password !== undefined && updates.password !== current.password;
  const history = passwordChanged && options.trackPasswordHistory !== false && current.password.length > 0
    ? [{ password: current.password, changedAt: updatedAt }, ...(current.passwordHistory ?? [])].slice(0, 5)
    : current.passwordHistory;
  const next: VaultItem = {
    ...current,
    ...updates,
    id: current.id,
    updatedAt,
    hiddenFields: updates.hiddenFields === undefined ? current.hiddenFields : cloneHiddenFields(updates.hiddenFields),
    ...(history === undefined ? {} : { passwordHistory: history.map((entry) => ({ ...entry })) }),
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

/** Generate a cryptographically secure password with unbiased sampling. */
export function generateStrongPassword(lengthOrOptions: number | PasswordGeneratorOptions = 16): string {
  const options = typeof lengthOrOptions === "number" ? { length: lengthOrOptions } : lengthOrOptions;
  if (!options || typeof options !== "object") throw new TypeError("密码生成选项无效。");
  const length = options.length ?? 16;
  if (!Number.isSafeInteger(length) || length < 4 || length > MAX_PASSWORD_LENGTH) throw new RangeError(`密码长度必须是 4 到 ${MAX_PASSWORD_LENGTH} 之间的整数。`);
  const classes = [
    options.lowercase === false ? "" : LOWERCASE,
    options.uppercase === false ? "" : UPPERCASE,
    options.numbers === false ? "" : DIGITS,
    options.symbols === false ? "" : SYMBOLS,
  ].map((characters) => options.excludeAmbiguous ? [...characters].filter((character) => !AMBIGUOUS_CHARACTERS.has(character)).join("") : characters).filter(Boolean);
  if (classes.length === 0) throw new RangeError("至少启用一种密码字符类型。");
  if (length < classes.length) throw new RangeError("密码长度不能小于启用的字符类型数量。");
  if (!globalThis.crypto?.getRandomValues) throw new Error("当前环境不支持安全随机数生成。");

  const pool = classes.join("");
  const characters = classes.map((characterClass) => characterClass[randomIndex(characterClass.length)]);
  while (characters.length < length) {
    characters.push(pool[randomIndex(pool.length)]);
  }
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1);
    [characters[index], characters[swapIndex]] = [characters[swapIndex], characters[index]];
  }
  return characters.join("");
}

/** Estimate password strength without sending or persisting the supplied text. */
export function evaluatePasswordStrength(password: string): PasswordStrengthEvaluation {
  if (typeof password !== "string") throw new TypeError("密码必须是字符串。");
  let poolSize = 0;
  if (/[a-z]/.test(password)) poolSize += 26;
  if (/[A-Z]/.test(password)) poolSize += 26;
  if (/\d/.test(password)) poolSize += 10;
  if (/[^a-zA-Z0-9]/.test(password)) poolSize += 32;
  const entropyBits = password.length && poolSize ? Math.round(password.length * Math.log2(poolSize)) : 0;
  const feedback: string[] = [];
  if (password.length < 12) feedback.push("建议使用至少 12 个字符。");
  if (poolSize < 62) feedback.push("混合使用大小写字母、数字和符号。");
  if (/(.)\1{2,}/u.test(password)) feedback.push("避免连续重复字符。");
  if (/^(?:password|123456|qwerty)/i.test(password)) feedback.push("避免常见密码模式。");
  const score: PasswordStrengthEvaluation["score"] = password.length < 8 || entropyBits < 28 ? 0 : entropyBits < 45 ? 1 : entropyBits < 65 ? 2 : entropyBits < 90 ? 3 : 4;
  const labels = ["非常弱", "较弱", "一般", "较强", "很强"] as const;
  return { score, label: labels[score], entropyBits, feedback };
}

/** Toggle favorite without mutating the source list. */
export function toggleVaultItemFavorite(items: VaultItem[], id: string, now = new Date()): VaultItem[] {
  assertItems(items);
  if (typeof id !== "string" || id.length === 0) throw new TypeError("条目 id 不能为空。");
  const item = items.find((candidate) => candidate.id === id);
  if (!item) throw new RangeError(`找不到 id 为 ${id} 的保险库条目。`);
  return updateVaultItem(items, id, { favorite: !item.favorite }, now);
}

/** Create an independent copy with a fresh id and no inherited password history. */
export function cloneVaultItem(item: VaultItem, now = new Date()): VaultItem {
  const safe = cloneItem(item);
  return createVaultItem({
    folder: safe.folder,
    name: `${safe.name}（副本）`,
    uri: safe.uri,
    username: safe.username,
    password: safe.password,
    hiddenFields: safe.hiddenFields,
    notes: safe.notes,
    favorite: false,
    passwordHistory: [],
  }, now);
}

/** Sort favorites first, then by recency or locale-aware name; source order breaks ties. */
export function sortVaultItems(items: VaultItem[], mode: VaultItemSortMode = "updatedAt"): VaultItem[] {
  assertItems(items);
  if (mode !== "updatedAt" && mode !== "name") throw new TypeError("不支持的保险库排序方式。");
  return items.map((item, index) => ({ item: cloneItem(item), index })).sort((left, right) => {
    const favoriteOrder = Number(Boolean(right.item.favorite)) - Number(Boolean(left.item.favorite));
    if (favoriteOrder) return favoriteOrder;
    const order = mode === "name"
      ? left.item.name.localeCompare(right.item.name, "zh-CN", { sensitivity: "base" })
      : Date.parse(right.item.updatedAt) - Date.parse(left.item.updatedAt);
    return order || left.index - right.index;
  }).map(({ item }) => item);
}

/** Export all standard fields as RFC 4180-compatible 11-column Bitwarden CSV. */
export function exportVaultAsBitwardenCsv(items: VaultItem[]): string {
  assertItems(items);
  const headers = ["folder", "favorite", "type", "name", "notes", "fields", "reprompt", "login_uri", "login_username", "login_password", "login_totp"];
  const escape = (value: string) => /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
  const metadata = new Set(["favorite", "type", "Imported folder", "reprompt", "login_totp"]);
  const rows = items.map((raw) => {
    const item = cloneItem(raw);
    const fields = item.hiddenFields.filter((field) => !metadata.has(field.name)).map((field) => `${field.name}: ${field.value}`).join("\n");
    const hidden = new Map(item.hiddenFields.filter((field) => metadata.has(field.name)).map((field) => [field.name, field.value]));
    const favorite = item.favorite === undefined ? hidden.get("favorite") ?? "0" : item.favorite ? "1" : "0";
    return [item.folder, favorite, hidden.get("type") ?? "login", item.name, item.notes, fields, hidden.get("reprompt") ?? "0", item.uri, item.username, item.password, hidden.get("login_totp") ?? ""].map(escape).join(",");
  });
  return `${headers.join(",")}\r\n${rows.map((row) => `${row}\r\n`).join("")}`;
}
