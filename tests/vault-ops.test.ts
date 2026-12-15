import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import {
  VaultDecryptionError,
  decryptVault,
  encryptVault,
  parseCvault,
  serializeCvault,
} from "../src/lib/crypto.ts";
import {
  clearLocalVault,
  hasLocalVault,
  loadLocalVault,
  reencryptAndSaveLocalVault,
  saveLocalVault,
} from "../src/lib/local-vault.ts";
import { parseBitwardenCsv } from "../src/lib/csv-importer.ts";
import { createVaultStorageAdapter, detectVaultStorageRuntime } from "../src/lib/vault-storage.ts";
import {
  cloneVaultItem,
  createVaultItem,
  deleteVaultItem,
  evaluatePasswordStrength,
  exportVaultAsBitwardenCsv,
  generateStrongPassword,
  mergeVaultItems,
  sortVaultItems,
  toggleVaultItemFavorite,
  updateVaultItem,
} from "../src/lib/vault-ops.ts";
import type { CipherDesktopBridge, EncryptedEnvelope, PasswordHistoryEntry, VaultFolder, VaultItem, VaultItemInput } from "../src/types/vault.ts";

const NOW = new Date("2026-12-15T01:02:03.000Z");
const LATER = new Date("2026-12-15T02:03:04.000Z");
const MASTER_PASSWORD = "Cvault-Master-2026!🔐";
const SYMBOLS = "!@#$%^&*()-_=+[]{}:,.?";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function sampleInput(overrides: Partial<VaultItemInput> = {}): VaultItemInput {
  return {
    folder: "01-核心基建",
    name: 'GitHub, "主账号" 🔐',
    uri: "https://github.com/login",
    username: "001234",
    password: 'P@ss,001234 "引号"',
    hiddenFields: [
      { name: "PIN", value: "001234" },
      { name: "API Key", value: 'sk_live_"abc"' },
    ],
    notes: "第一行\n第二行",
    ...overrides,
  };
}

function makeItem(id: string, name: string, updatedAt: string, overrides: Partial<VaultItem> = {}): VaultItem {
  const item: VaultItem = {
    id,
    folder: "01-核心基建",
    name,
    uri: "https://example.com/" + id,
    username: `user-${id}`,
    password: `pass-${id}-001234`,
    hiddenFields: [{ name: "PIN", value: `00-${id}` }],
    notes: `notes-${id}`,
    updatedAt,
  };
  return { ...item, ...overrides };
}

function flipBase64Char(value: string, index: number): string {
  const chars = value.split("");
  const current = chars[index];
  assert.ok(current !== undefined && current !== "=", "index must point at a Base64 data character");
  const alphabetIndex = BASE64_ALPHABET.indexOf(current);
  assert.ok(alphabetIndex >= 0, "unexpected Base64 character");
  chars[index] = BASE64_ALPHABET[(alphabetIndex + 16) % BASE64_ALPHABET.length];
  return chars.join("");
}

// ---------------------------------------------------------------------------
// Minimal in-memory IndexedDB fake (no external dependencies) that follows the
// subset of the API used by src/lib/local-vault.ts.
// ---------------------------------------------------------------------------

class FakeRequest<T> {
  result!: T;
  error: unknown = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
}

class FakeObjectStore {
  private readonly tx: FakeTransaction;
  private readonly storeName: string;

  constructor(tx: FakeTransaction, storeName: string) {
    this.tx = tx;
    this.storeName = storeName;
  }

  private storage(): Map<string, unknown> {
    const map = this.tx.db.stores.get(this.storeName);
    if (!map) throw new Error(`Object store "${this.storeName}" not found`);
    return map;
  }

  get(key: string): FakeRequest<unknown> {
    return this.tx.runRequest(() => {
      const value = this.storage().get(key);
      return value === undefined ? undefined : structuredClone(value);
    });
  }

  put(value: unknown, key: string): FakeRequest<string> {
    return this.tx.runRequest(() => {
      this.storage().set(key, structuredClone(value));
      return key;
    });
  }

  delete(key: string): FakeRequest<undefined> {
    return this.tx.runRequest(() => {
      this.storage().delete(key);
      return undefined;
    });
  }
}

class FakeTransaction {
  readonly db: FakeDatabase;
  oncomplete: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  error: unknown = null;
  private pending = 0;
  private completed = false;
  private failed = false;

  constructor(db: FakeDatabase) {
    this.db = db;
  }

  objectStore(name: string): FakeObjectStore {
    if (!this.db.stores.has(name)) throw new Error(`Object store "${name}" not found`);
    return new FakeObjectStore(this, name);
  }

  runRequest<T>(operation: () => T): FakeRequest<T> {
    const request = new FakeRequest<T>();
    this.pending += 1;
    queueMicrotask(() => {
      let succeeded = false;
      try {
        request.result = operation();
        succeeded = true;
      } catch (error) {
        request.error = error;
        this.failed = true;
      }
      this.pending -= 1;
      if (succeeded) request.onsuccess?.();
      else request.onerror?.();
      queueMicrotask(() => this.flushComplete());
    });
    return request;
  }

  private flushComplete(): void {
    if (this.completed || this.pending > 0) return;
    this.completed = true;
    if (this.failed) this.onerror?.();
    else this.oncomplete?.();
  }

  abort(): void {
    this.completed = true;
    this.onabort?.();
  }
}

class FakeDatabase {
  readonly stores = new Map<string, Map<string, unknown>>();
  readonly objectStoreNames = {
    contains: (name: string) => this.stores.has(name),
  };
  onversionchange: (() => void) | null = null;

  createObjectStore(name: string): void {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
  }

  transaction(storeName: string): FakeTransaction {
    if (!this.stores.has(storeName)) throw new Error(`Object store "${storeName}" not found`);
    return new FakeTransaction(this);
  }

  close(): void {
    // Nothing to release for the in-memory fake.
  }
}

class FakeOpenRequest {
  result!: FakeDatabase;
  error: unknown = null;
  onupgradeneeded: (() => void) | null = null;
  onsuccess: (() => void) | null = null;
  onerror: (() => void) | null = null;
}

class FakeIndexedDB {
  readonly database = new FakeDatabase();
  openedName: string | null = null;
  openedVersion: number | undefined;
  private initialized = false;

  open(name: string, version?: number): FakeOpenRequest {
    this.openedName = name;
    this.openedVersion = version;
    const request = new FakeOpenRequest();
    request.result = this.database;
    queueMicrotask(() => {
      try {
        if (!this.initialized) {
          this.initialized = true;
          request.onupgradeneeded?.();
        }
        request.onsuccess?.();
      } catch (error) {
        request.error = error;
        request.onerror?.();
      }
    });
    return request;
  }
}

const fakeIndexedDB = new FakeIndexedDB();
(globalThis as unknown as { indexedDB: unknown }).indexedDB = fakeIndexedDB;

function rawVaultStore(): Map<string, unknown> {
  const store = fakeIndexedDB.database.stores.get("vault");
  assert.ok(store, 'expected the "vault" object store to exist');
  return store;
}

// ---------------------------------------------------------------------------
// Strong password generator
// ---------------------------------------------------------------------------

describe("强密码生成器 generateStrongPassword", () => {
  test("默认生成 16 位密码，包含大小写/数字/符号四类字符且仅使用允许字符集", () => {
    const passwords = Array.from({ length: 64 }, () => generateStrongPassword());
    for (const password of passwords) {
      assert.equal(password.length, 16);
      assert.match(password, /[a-z]/);
      assert.match(password, /[A-Z]/);
      assert.match(password, /[0-9]/);
      for (const character of password) {
        const allowed =
          (character >= "a" && character <= "z") ||
          (character >= "A" && character <= "Z") ||
          (character >= "0" && character <= "9") ||
          SYMBOLS.includes(character);
        assert.ok(allowed, `unexpected character in generated password: ${character}`);
      }
    }
    assert.equal(new Set(passwords).size, passwords.length, "generated passwords should be distinct");
  });

  test("支持合法长度范围 4..256，且短密码也保证四类字符齐备", () => {
    for (const length of [4, 8, 12, 24, 64, 256]) {
      const password = generateStrongPassword(length);
      assert.equal(password.length, length);
      assert.match(password, /[a-z]/);
      assert.match(password, /[A-Z]/);
      assert.match(password, /[0-9]/);
      assert.ok(Array.from(password).some((character) => SYMBOLS.includes(character)));
    }
  });

  test("非法长度必须抛出 RangeError", () => {
    for (const invalid of [3, 0, -1, 257, 16.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => generateStrongPassword(invalid), RangeError);
    }
  });
});

// ---------------------------------------------------------------------------
// Vault item CRUD
// ---------------------------------------------------------------------------

describe("保险库条目增删改纯函数", () => {
  test("createVaultItem 生成唯一 id 与 updatedAt，完整保留特殊字符且不修改输入", () => {
    const input = sampleInput();
    const snapshot = JSON.stringify(input);

    const first = createVaultItem(input, NOW);
    const second = createVaultItem(sampleInput({ name: "另一个条目" }), NOW);

    assert.match(first.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.notEqual(first.id, second.id);
    assert.equal(first.updatedAt, NOW.toISOString());
    assert.equal(first.folder, "01-核心基建");
    assert.equal(first.name, 'GitHub, "主账号" 🔐');
    assert.equal(first.username, "001234");
    assert.equal(first.password, 'P@ss,001234 "引号"');
    assert.deepEqual(first.hiddenFields, input.hiddenFields);
    assert.equal(first.notes, "第一行\n第二行");
    assert.equal(JSON.stringify(input), snapshot, "input must not be mutated");

    first.hiddenFields[0].value = "mutated";
    assert.equal(input.hiddenFields[0].value, "001234", "hiddenFields must be deep-cloned");
  });

  test("createVaultItem 拒绝非法分类与非法时间", () => {
    assert.throws(() => createVaultItem(sampleInput({ folder: "05-未知分类" as unknown as VaultFolder }), NOW), TypeError);
    assert.throws(() => createVaultItem(sampleInput(), new Date("not-a-date")), TypeError);
  });

  test("updateVaultItem 只更新指定条目与指定字段，并推进 updatedAt，不修改原数组", () => {
    const first = createVaultItem(sampleInput(), NOW);
    const second = createVaultItem(sampleInput({ name: "其他条目" }), NOW);
    const items = [first, second];
    const snapshot = JSON.stringify(items);

    const updated = updateVaultItem(
      items,
      first.id,
      {
        name: "更新后的名称",
        password: "NewPass-000123",
        hiddenFields: [{ name: "PIN", value: " 001234 " }],
      },
      LATER,
    );

    assert.equal(updated.length, 2);
    assert.notEqual(updated, items);
    assert.notEqual(updated[0], first);
    assert.equal(updated[0].id, first.id);
    assert.equal(updated[0].name, "更新后的名称");
    assert.equal(updated[0].password, "NewPass-000123");
    assert.equal(updated[0].updatedAt, LATER.toISOString());
    assert.deepEqual(updated[0].hiddenFields, [{ name: "PIN", value: " 001234 " }]);
    assert.equal(updated[0].username, first.username, "unspecified fields must stay unchanged");
    assert.equal(updated[0].notes, first.notes);
    assert.deepEqual(updated[1], second);
    assert.equal(JSON.stringify(items), snapshot, "original items array must not be mutated");

    const renamedOnly = updateVaultItem(items, first.id, { name: "只改名称" }, LATER);
    assert.deepEqual(renamedOnly[0].hiddenFields, first.hiddenFields, "hiddenFields kept when not supplied");
    assert.equal(renamedOnly[0].folder, first.folder);
  });

  test("updateVaultItem 拒绝未知 id、空 id 与非法更新字段", () => {
    const item = createVaultItem(sampleInput(), NOW);
    const items = [item];

    assert.throws(() => updateVaultItem(items, "missing-id", { name: "x" }, LATER), RangeError);
    assert.throws(() => updateVaultItem(items, "", { name: "x" }, LATER), TypeError);
    assert.throws(
      () => updateVaultItem(items, item.id, { folder: "05-未知分类" as unknown as VaultFolder }, LATER),
      TypeError,
    );
    assert.throws(() => updateVaultItem(items, item.id, { name: "x" }, new Date("invalid")), TypeError);
  });

  test("deleteVaultItem 仅移除指定条目，缺失 id 保持原内容，不修改原数组", () => {
    const first = createVaultItem(sampleInput(), NOW);
    const second = createVaultItem(sampleInput({ name: "其他条目" }), NOW);
    const items = [first, second];
    const snapshot = JSON.stringify(items);

    const deleted = deleteVaultItem(items, first.id);
    assert.deepEqual(deleted, [second]);
    assert.notEqual(deleted, items);
    assert.equal(JSON.stringify(items), snapshot, "original items array must not be mutated");

    const unchanged = deleteVaultItem(items, "missing-id");
    assert.deepEqual(unchanged, items);
    assert.notEqual(unchanged, items);

    assert.throws(() => deleteVaultItem(items, ""), TypeError);
  });
});

describe("Phase 5 便利操作", () => {
  test("密码生成选项遵守字符开关、长度与排除易混淆字符", () => {
    const password = generateStrongPassword({ length: 24, lowercase: false, uppercase: true, numbers: true, symbols: false, excludeAmbiguous: true });
    assert.equal(password.length, 24);
    assert.match(password, /[A-Z]/);
    assert.match(password, /[2-9]/);
    assert.doesNotMatch(password, /[a-z0-1OIl]/);
    assert.throws(() => generateStrongPassword({ lowercase: false, uppercase: false, numbers: false, symbols: false }), RangeError);
    assert.equal(evaluatePasswordStrength("123456").score, 0);
    assert.ok(evaluatePasswordStrength("Qx8!mP2#vL9@tR4$").score >= 3);
  });

  test("密码变更保留最近五条旧密码，收藏与克隆不共享可变数据", () => {
    const item = createVaultItem(sampleInput({
      passwordHistory: Array.from({ length: 5 }, (_, index) => ({ password: `old-${index}`, changedAt: NOW.toISOString() })),
    }), NOW);
    const changed = updateVaultItem([item], item.id, { password: "new-secret" }, LATER)[0];
    assert.deepEqual(changed.passwordHistory?.map(({ password }) => password), [item.password, "old-0", "old-1", "old-2", "old-3"]);
    const favorited = toggleVaultItemFavorite([changed], item.id, new Date("2026-12-15T03:00:00Z"))[0];
    assert.equal(favorited.favorite, true);
    const clone = cloneVaultItem(favorited, new Date("2026-12-15T04:00:00Z"));
    assert.notEqual(clone.id, item.id);
    assert.equal(clone.favorite, false);
    assert.deepEqual(clone.passwordHistory, []);
    clone.hiddenFields[0].value = "changed clone";
    assert.notEqual(favorited.hiddenFields[0].value, "changed clone");
  });

  test("排序收藏置顶且稳定，Bitwarden CSV 导出可解析并保留特殊字符", () => {
    const older = createVaultItem(sampleInput({ name: "Zeta, \"账户\"", notes: "第一行\r\n第二行", hiddenFields: [{ name: "API Key", value: " leading  " }] }), NOW);
    const newer = createVaultItem(sampleInput({ name: "Alpha", favorite: true, password: "001234,\"密\"" }), LATER);
    const sorted = sortVaultItems([older, newer], "updatedAt");
    assert.deepEqual(sorted.map(({ id }) => id), [newer.id, older.id]);
    assert.deepEqual(sortVaultItems([older, newer], "name").map(({ id }) => id), [newer.id, older.id]);
    const imported = parseBitwardenCsv(exportVaultAsBitwardenCsv([older, newer]));
    assert.equal(imported[0].name, older.name);
    assert.equal(imported[0].notes, older.notes);
    assert.equal(imported[0].hiddenFields[0].value, " leading  ");
    assert.equal(imported[1].password, newer.password);
    assert.deepEqual(imported[1].hiddenFields.find(({ name }) => name === "favorite"), { name: "favorite", value: "1" });
  });
});

// ---------------------------------------------------------------------------
// .cvault private password verification
// ---------------------------------------------------------------------------

describe(".cvault 私人密码校验（parseCvault + decryptVault）", () => {
  test("正确私人密码可解密出原始条目，序列化往返一致", async () => {
    const items = [
      createVaultItem(sampleInput(), NOW),
      createVaultItem(sampleInput({ name: "银行卡 001234", folder: "02-金融支付", password: "000000" }), NOW),
    ];
    const envelope = await encryptVault(items, MASTER_PASSWORD, 2);
    const serialized = serializeCvault(envelope);
    const parsed = parseCvault(serialized);

    assert.deepEqual(parsed, envelope);
    assert.equal(parsed.revision, 2);
    assert.deepEqual(await decryptVault(parsed, MASTER_PASSWORD), items);
  });

  test("错误私人密码必须抛出 VaultDecryptionError 并拒绝导入", async () => {
    const items = [createVaultItem(sampleInput(), NOW)];
    const envelope = parseCvault(serializeCvault(await encryptVault(items, MASTER_PASSWORD, 1)));
    const snapshot = JSON.stringify(envelope);

    await assert.rejects(
      () => decryptVault(envelope, `${MASTER_PASSWORD}-wrong`),
      (error: unknown) => {
        assert.ok(error instanceof VaultDecryptionError);
        assert.equal(error.name, "VaultDecryptionError");
        assert.match(error.message, /解密失败/);
        return true;
      },
    );
    await assert.rejects(
      () => decryptVault(envelope, "another-wrong-password"),
      (error: unknown) => error instanceof VaultDecryptionError,
    );
    assert.equal(JSON.stringify(envelope), snapshot, "failed verification must not modify the envelope");
  });

  test("密文或 IV 被篡改时必须拒绝解密", async () => {
    const items = [createVaultItem(sampleInput(), NOW)];
    const envelope = await encryptVault(items, MASTER_PASSWORD, 1);

    const ciphertextDataLength = envelope.ciphertext.replace(/=+$/, "").length;
    const tamperedCiphertext: EncryptedEnvelope = {
      ...envelope,
      ciphertext: flipBase64Char(envelope.ciphertext, Math.floor(ciphertextDataLength / 2)),
    };
    await assert.rejects(
      () => decryptVault(tamperedCiphertext, MASTER_PASSWORD),
      (error: unknown) => error instanceof VaultDecryptionError,
    );

    const ivDataLength = envelope.iv.replace(/=+$/, "").length;
    const tamperedIv: EncryptedEnvelope = { ...envelope, iv: flipBase64Char(envelope.iv, Math.floor(ivDataLength / 2)) };
    await assert.rejects(
      () => decryptVault(tamperedIv, MASTER_PASSWORD),
      (error: unknown) => error instanceof VaultDecryptionError,
    );
  });

  test("非法 .cvault 格式在输入私人密码前即被拒绝", () => {
    assert.throws(
      () => parseCvault("{not-valid-json"),
      (error: unknown) => error instanceof TypeError && /无效的 \.cvault 文件/.test(error.message),
    );
    assert.throws(() => parseCvault(JSON.stringify({ version: 1 })), /无效的 \.cvault 文件/);
    assert.throws(
      () => parseCvault(JSON.stringify({ version: 1, kdf: "PBKDF2-SHA256", iterations: 1 })),
      /无效的 \.cvault 文件/,
    );
  });
});

// ---------------------------------------------------------------------------
// Merge vs full replace strategies
// ---------------------------------------------------------------------------

describe("合并与覆盖策略 mergeVaultItems", () => {
  test("合并按 id 去重：同 id 取 updatedAt 较新者，保留现有顺序并追加新条目", () => {
    const existing = [
      makeItem("a", "A-old", "2026-12-14T00:00:00.000Z"),
      makeItem("b", "B-new-local", "2026-12-15T00:00:00.000Z"),
      makeItem("local-only", "D-local-only", "2026-12-13T00:00:00.000Z"),
    ];
    const incoming = [
      makeItem("a", "A-new-imported", "2026-12-15T06:00:00.000Z", {
        hiddenFields: [{ name: "PIN", value: "999999" }],
      }),
      makeItem("b", "B-old-imported", "2026-12-14T00:00:00.000Z"),
      makeItem("c", "C-imported-only", "2026-12-12T00:00:00.000Z"),
    ];
    const existingSnapshot = JSON.stringify(existing);
    const incomingSnapshot = JSON.stringify(incoming);

    const merged = mergeVaultItems(existing, incoming);

    assert.deepEqual(
      merged.map((item) => item.id),
      ["a", "b", "local-only", "c"],
    );
    assert.equal(merged[0].name, "A-new-imported", "incoming newer version wins");
    assert.deepEqual(merged[0].hiddenFields, [{ name: "PIN", value: "999999" }]);
    assert.equal(merged[1].name, "B-new-local", "existing newer version wins");
    assert.equal(merged[2].name, "D-local-only", "existing-only item is preserved");
    assert.equal(merged[3].name, "C-imported-only", "incoming-only item is appended");
    assert.equal(JSON.stringify(existing), existingSnapshot, "existing input must not be mutated");
    assert.equal(JSON.stringify(incoming), incomingSnapshot, "incoming input must not be mutated");

    merged[0].name = "mutated-result";
    assert.equal(existing[0].name, "A-old", "merged items must be cloned");
    assert.equal(incoming[0].name, "A-new-imported", "merged items must be cloned");
  });

  test("合并去重时相同 id 的重复条目以较新 updatedAt 为准，非法时间戳被拒绝", () => {
    const existing = [makeItem("dup", "existing", "2026-12-14T00:00:00.000Z")];
    const incoming = [
      makeItem("dup", "incoming-older", "2026-12-13T00:00:00.000Z"),
      makeItem("dup", "incoming-newer", "2026-12-15T00:00:00.000Z"),
    ];
    const merged = mergeVaultItems(existing, incoming);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].name, "incoming-newer");

    assert.throws(
      () => mergeVaultItems([makeItem("bad", "bad", "not-a-date")], []),
      TypeError,
    );
  });

  test("全量替换策略：仅保留导入条目全集，当前库独有条目不保留", () => {
    const existing = [
      makeItem("local-only", "local-only", "2026-12-15T00:00:00.000Z"),
      makeItem("shared", "shared-existing", "2026-12-15T00:00:00.000Z"),
    ];
    const imported = [
      makeItem("shared", "shared-imported", "2026-12-14T00:00:00.000Z"),
      makeItem("imported-only", "imported-only", "2026-12-14T00:00:00.000Z"),
    ];

    const merged = mergeVaultItems(existing, imported);
    const replaced = imported.map((item) => ({
      ...item,
      hiddenFields: item.hiddenFields.map((field) => ({ ...field })),
    }));

    assert.deepEqual(
      merged.map((item) => item.id),
      ["local-only", "shared", "imported-only"],
    );
    assert.deepEqual(
      replaced.map((item) => item.id),
      ["shared", "imported-only"],
    );
    assert.equal(replaced.some((item) => item.id === "local-only"), false);
    assert.equal(replaced.find((item) => item.id === "shared")?.name, "shared-imported");
    assert.equal(replaced.length, imported.length);
  });
});

// ---------------------------------------------------------------------------
// IndexedDB storage boundary (local-vault.ts)
// ---------------------------------------------------------------------------

describe("IndexedDB 本地库存储边界（仅密文包，不落明文与主密码）", () => {
  beforeEach(async () => {
    await clearLocalVault();
  });

  test("saveLocalVault 只向 vault/primary 写入合法 EncryptedEnvelope，不含明文或主密码", async () => {
    const items = [
      createVaultItem(
        sampleInput({
          name: "PLAINTEXT-NAME-MARKER",
          username: "PLAINTEXT-USER-001234",
          password: "PLAINTEXT-PASS-001234!",
          notes: "PLAINTEXT-NOTES-MARKER",
        }),
        NOW,
      ),
    ];
    const envelope = await encryptVault(items, MASTER_PASSWORD, 1);
    await saveLocalVault(envelope);

    assert.equal(fakeIndexedDB.openedName, "cipher-vault-db");
    assert.equal(fakeIndexedDB.openedVersion, 1);

    const rawStore = rawVaultStore();
    assert.deepEqual([...rawStore.keys()], ["primary"]);
    const raw = rawStore.get("primary") as Record<string, unknown>;
    assert.deepEqual(Object.keys(raw).sort(), [
      "ciphertext",
      "iterations",
      "iv",
      "kdf",
      "revision",
      "salt",
      "updatedAt",
      "version",
    ]);

    const rawJson = JSON.stringify(raw);
    for (const secret of [
      MASTER_PASSWORD,
      "PLAINTEXT-NAME-MARKER",
      "PLAINTEXT-USER-001234",
      "PLAINTEXT-PASS-001234!",
      "PLAINTEXT-NOTES-MARKER",
      "hiddenFields",
    ]) {
      assert.equal(rawJson.includes(secret), false, `storage must not contain plaintext marker: ${secret}`);
    }
    assert.equal("masterPassword" in raw, false, "storage must never contain the master password");

    assert.equal(await hasLocalVault(), true);
    assert.deepEqual(await loadLocalVault(), envelope);
  });

  test("明文条目、带主密码字段或非法密文包必须被 saveLocalVault 拒绝，且不覆盖已有密文", async () => {
    const items = [
      createVaultItem(sampleInput({ name: "KEEP-ME", password: "KEEP-PASS-001234" }), NOW),
    ];
    const validEnvelope = await encryptVault(items, MASTER_PASSWORD, 1);
    await saveLocalVault(validEnvelope);
    const snapshot = JSON.stringify(rawVaultStore().get("primary"));

    await assert.rejects(
      () => saveLocalVault(items as unknown as EncryptedEnvelope),
      (error: unknown) =>
        error instanceof TypeError && /只能保存结构有效的加密保险库密文包/.test(error.message),
    );
    await assert.rejects(
      () =>
        saveLocalVault({
          ...validEnvelope,
          masterPassword: MASTER_PASSWORD,
        } as unknown as EncryptedEnvelope),
      TypeError,
    );
    await assert.rejects(
      () => saveLocalVault({ ...validEnvelope, iv: "AAAA" } as unknown as EncryptedEnvelope),
      TypeError,
    );
    await assert.rejects(
      () => saveLocalVault({ ...validEnvelope, ciphertext: "plaintext-not-base64" } as unknown as EncryptedEnvelope),
      TypeError,
    );
    await assert.rejects(() => saveLocalVault(null as unknown as EncryptedEnvelope), TypeError);

    assert.equal(JSON.stringify(rawVaultStore().get("primary")), snapshot, "stored ciphertext must stay untouched");
    assert.deepEqual(await loadLocalVault(), validEnvelope);
    assert.equal(await hasLocalVault(), true);
  });

  test("锁屏 .cvault 导入到全新本地库时 revision 重置为 1，后续保存不会安全整数溢出", async () => {
    const items = [createVaultItem(sampleInput({ name: "极端 revision 导入条目" }), NOW)];
    const sourceEnvelope = await encryptVault(items, MASTER_PASSWORD, Number.MAX_SAFE_INTEGER);
    const parsedSource = parseCvault(serializeCvault(sourceEnvelope));
    assert.equal(parsedSource.revision, Number.MAX_SAFE_INTEGER);
    const sourceItems = await decryptVault(parsedSource, MASTER_PASSWORD);
    assert.deepEqual(sourceItems, items);

    const localEnvelope = await reencryptAndSaveLocalVault(sourceItems, MASTER_PASSWORD);

    assert.equal(localEnvelope.revision, 1, "imported local vault lineage must reset revision to 1");
    assert.notEqual(localEnvelope.salt, sourceEnvelope.salt, "fresh salt must be generated on import");
    assert.notEqual(localEnvelope.iv, sourceEnvelope.iv, "fresh IV must be generated on import");
    assert.notEqual(localEnvelope.ciphertext, sourceEnvelope.ciphertext);
    assert.deepEqual(await loadLocalVault(), localEnvelope);
    assert.deepEqual(await decryptVault(localEnvelope, MASTER_PASSWORD), sourceItems);

    const nextRevision = localEnvelope.revision + 1;
    assert.ok(Number.isSafeInteger(nextRevision), "next revision after import must stay a safe integer");
    const nextEnvelope = await encryptVault(sourceItems, MASTER_PASSWORD, nextRevision);
    await saveLocalVault(nextEnvelope);
    assert.equal((await loadLocalVault())?.revision, 2);
    assert.deepEqual(await decryptVault(nextEnvelope, MASTER_PASSWORD), sourceItems);
  });

  test("clearLocalVault 删除本地密文后 loadLocalVault 返回 null 且 hasLocalVault 为 false", async () => {
    const envelope = await encryptVault([createVaultItem(sampleInput(), NOW)], MASTER_PASSWORD, 1);
    await saveLocalVault(envelope);
    assert.equal(await hasLocalVault(), true);

    await clearLocalVault();

    assert.equal(await hasLocalVault(), false);
    assert.equal(await loadLocalVault(), null);
    assert.equal(rawVaultStore().size, 0);
  });
});

// ---------------------------------------------------------------------------
// Phase 5.5 — password history retention details
// ---------------------------------------------------------------------------

describe("密码历史保留细节（trackPasswordHistory）", () => {
  test("trackPasswordHistory: false 时换密不记录历史，默认开启", () => {
    const item = createVaultItem(sampleInput(), NOW);

    const untracked = updateVaultItem([item], item.id, { password: "brand-new-pass" }, LATER, { trackPasswordHistory: false })[0];
    assert.equal(untracked.passwordHistory, undefined);
    assert.equal(untracked.password, "brand-new-pass");

    const tracked = updateVaultItem([item], item.id, { password: "brand-new-pass" }, LATER)[0];
    assert.deepEqual(tracked.passwordHistory, [{ password: item.password, changedAt: LATER.toISOString() }]);
  });

  test("密码未变化或旧密码为空时不产生历史记录", () => {
    const item = createVaultItem(sampleInput(), NOW);
    const samePassword = updateVaultItem([item], item.id, { password: item.password, name: "只改名称" }, LATER)[0];
    assert.equal(samePassword.passwordHistory, undefined, "同值换密不应写入历史");
    assert.equal(samePassword.name, "只改名称");

    const emptyPassword = createVaultItem(sampleInput({ password: "" }), NOW);
    const firstSet = updateVaultItem([emptyPassword], emptyPassword.id, { password: "first-pass" }, LATER)[0];
    assert.equal(firstSet.passwordHistory, undefined, "空旧密码不应写入历史");
  });

  test("连续换密最多保留五条且最新在前，最早密码被挤出", () => {
    let items = [createVaultItem(sampleInput(), NOW)];
    const stamps = [
      "2026-12-15T04:00:00.000Z",
      "2026-12-15T05:00:00.000Z",
      "2026-12-15T06:00:00.000Z",
      "2026-12-15T07:00:00.000Z",
      "2026-12-15T08:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
    ];
    for (let round = 0; round < stamps.length; round += 1) {
      items = updateVaultItem(items, items[0].id, { password: `pass-${round + 1}` }, new Date(stamps[round]));
    }

    const history = items[0].passwordHistory;
    assert.ok(history, "六轮换密后必须仍有历史");
    assert.equal(history.length, 5);
    assert.deepEqual(
      history.map((entry) => entry.password),
      ["pass-5", "pass-4", "pass-3", "pass-2", "pass-1"],
    );
    assert.deepEqual(
      history.map((entry) => entry.changedAt),
      ["2026-12-15T09:00:00.000Z", "2026-12-15T08:00:00.000Z", "2026-12-15T07:00:00.000Z", "2026-12-15T06:00:00.000Z", "2026-12-15T05:00:00.000Z"],
    );
    assert.equal(
      history.some((entry) => entry.password === sampleInput().password),
      false,
      "最初的密码应已被挤出五条上限",
    );
  });

  test("createVaultItem 拒绝非法 passwordHistory 结构", () => {
    const badEntries: unknown[] = [
      "not-an-array",
      [{ password: "x" }],
      [{ changedAt: NOW.toISOString() }],
      [{ password: "x", changedAt: "not-a-date" }],
      [null],
    ];
    for (const passwordHistory of badEntries) {
      assert.throws(
        () => createVaultItem(sampleInput({ passwordHistory: passwordHistory as PasswordHistoryEntry[] }), NOW),
        TypeError,
        `expected TypeError for passwordHistory: ${JSON.stringify(passwordHistory)}`,
      );
    }
    const emptyHistory = createVaultItem(sampleInput({ passwordHistory: [] }), NOW);
    assert.deepEqual(emptyHistory.passwordHistory, []);
  });
});

// ---------------------------------------------------------------------------
// Phase 5.5 — favorite / clone / sort details
// ---------------------------------------------------------------------------

describe("收藏、克隆与排序细节", () => {
  test("toggleVaultItemFavorite 可反复开关并推进 updatedAt，不修改源数组", () => {
    const item = createVaultItem(sampleInput(), NOW);
    const snapshot = JSON.stringify([item]);

    const favorited = toggleVaultItemFavorite([item], item.id, LATER);
    assert.equal(favorited[0].favorite, true);
    assert.equal(favorited[0].updatedAt, LATER.toISOString());

    const unFavorited = toggleVaultItemFavorite(favorited, item.id, new Date("2026-12-15T03:00:00.000Z"));
    assert.equal(unFavorited[0].favorite, false);

    assert.equal(JSON.stringify([item]), snapshot, "源条目不得被修改");
    assert.throws(() => toggleVaultItemFavorite([item], "missing-id", NOW), RangeError);
    assert.throws(() => toggleVaultItemFavorite([item], "", NOW), TypeError);
  });

  test("cloneVaultItem 生成独立副本：新 id、（副本）后缀、不继承收藏与历史", () => {
    const source = createVaultItem(
      sampleInput({
        favorite: true,
        passwordHistory: [{ password: "old-secret", changedAt: NOW.toISOString() }],
      }),
      NOW,
    );
    const snapshot = JSON.stringify(source);

    const clone = cloneVaultItem(source, LATER);
    assert.notEqual(clone.id, source.id);
    assert.match(clone.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(clone.name, `${source.name}（副本）`);
    assert.equal(clone.favorite, false);
    assert.deepEqual(clone.passwordHistory, []);
    assert.equal(clone.updatedAt, LATER.toISOString());
    assert.equal(clone.folder, source.folder);
    assert.equal(clone.uri, source.uri);
    assert.equal(clone.username, source.username);
    assert.equal(clone.password, source.password);
    assert.equal(clone.notes, source.notes);
    assert.deepEqual(clone.hiddenFields, source.hiddenFields);
    assert.notEqual(clone.hiddenFields, source.hiddenFields, "hiddenFields 必须深拷贝");

    clone.hiddenFields[0].value = "mutated-clone";
    assert.equal(source.hiddenFields[0].value, "001234");
    assert.equal(JSON.stringify(source), snapshot, "源条目不得被修改");
  });

  test("sortVaultItems 收藏置顶、按名称拼音排序、同值稳定且拒绝非法模式", () => {
    const older = "2026-12-14T00:00:00.000Z";
    const newer = "2026-12-15T00:00:00.000Z";
    const items = [
      makeItem("a", "Alpha 账户", older),
      makeItem("b", "Beta 账户", newer),
      makeItem("c", "Gamma 收藏但更旧", "2026-12-13T00:00:00.000Z", { favorite: true }),
    ];

    assert.deepEqual(sortVaultItems(items, "updatedAt").map(({ id }) => id), ["c", "b", "a"]);
    assert.deepEqual(sortVaultItems(items, "name").map(({ id }) => id), ["c", "a", "b"]);

    const zhang = makeItem("z1", "张三", older);
    const li = makeItem("l2", "李四", older);
    assert.deepEqual(sortVaultItems([zhang, li], "name").map(({ id }) => id), ["l2", "z1"], "zh-CN 拼音排序：李四在张三之前");

    const sameTime = [makeItem("x", "X 条目", newer), makeItem("y", "Y 条目", newer)];
    assert.deepEqual(sortVaultItems(sameTime, "updatedAt").map(({ id }) => id), ["x", "y"], "updatedAt 相同时保持源顺序（稳定）");
    assert.deepEqual(items.map(({ id }) => id), ["a", "b", "c"], "源数组不得被修改");
    assert.throws(() => sortVaultItems(items, "createdAt" as unknown as "updatedAt"), TypeError);
  });
});

// ---------------------------------------------------------------------------
// Phase 5.5 — customized strong password & strength evaluation details
// ---------------------------------------------------------------------------

describe("定制强密码生成与强度评估细节", () => {
  test("字符开关组合：单一字符集输出仅限该字符集", () => {
    const digitsOnly = generateStrongPassword({ length: 32, lowercase: false, uppercase: false, numbers: true, symbols: false });
    assert.match(digitsOnly, /^[0-9]{32}$/);

    const lowerOnly = generateStrongPassword({ length: 32, uppercase: false, numbers: false, symbols: false });
    assert.match(lowerOnly, /^[a-z]{32}$/);

    const noSymbols = generateStrongPassword({ length: 64, symbols: false });
    assert.ok(Array.from(noSymbols).every((character) => /[a-zA-Z0-9]/.test(character)));
  });

  test("excludeAmbiguous 移除 0O1lI：200 次生成均不出现易混淆字符", () => {
    for (let round = 0; round < 200; round += 1) {
      const password = generateStrongPassword({ length: 12, excludeAmbiguous: true });
      assert.doesNotMatch(password, /[0O1lI]/);
    }
  });

  test("长度充足时每个启用字符类至少出现一次", () => {
    for (let round = 0; round < 50; round += 1) {
      const password = generateStrongPassword({ length: 8 });
      assert.match(password, /[a-z]/);
      assert.match(password, /[A-Z]/);
      assert.match(password, /[0-9]/);
      assert.ok(Array.from(password).some((character) => SYMBOLS.includes(character)));
    }
  });

  test("非法生成选项必须被拒绝", () => {
    assert.throws(() => generateStrongPassword("16" as unknown as number), TypeError);
    assert.throws(() => generateStrongPassword(null as unknown as number), TypeError);
    assert.throws(() => generateStrongPassword({ length: 16.5 }), RangeError);
  });

  test("evaluatePasswordStrength 输出精确熵值、评分、标签与反馈", () => {
    assert.throws(() => evaluatePasswordStrength(12345 as unknown as string), TypeError);

    const empty = evaluatePasswordStrength("");
    assert.deepEqual(empty, { score: 0, label: "非常弱", entropyBits: 0, feedback: ["建议使用至少 12 个字符。", "混合使用大小写字母、数字和符号。"] });

    const weakDigits = evaluatePasswordStrength("12345678");
    assert.equal(weakDigits.entropyBits, 27);
    assert.equal(weakDigits.score, 0);
    assert.ok(weakDigits.feedback.some((entry) => entry.includes("常见密码模式")));

    const medium = evaluatePasswordStrength("abcdefghij");
    assert.equal(medium.entropyBits, 47);
    assert.equal(medium.score, 2);
    assert.equal(medium.label, "一般");

    const repeat = evaluatePasswordStrength("aaaaaaa1!");
    assert.ok(repeat.feedback.some((entry) => entry.includes("连续重复")));

    const almostStrong = evaluatePasswordStrength("Qx8mP2vL9tR4");
    assert.equal(almostStrong.entropyBits, 71);
    assert.equal(almostStrong.score, 3);
    assert.equal(almostStrong.label, "较强");
    assert.deepEqual(almostStrong.feedback, []);

    const strong = evaluatePasswordStrength("Qx8!mP2#vL9@tR4$zW6&");
    assert.equal(strong.score, 4);
    assert.equal(strong.label, "很强");
    assert.ok(strong.entropyBits >= 90);
    assert.deepEqual(strong.feedback, []);
  });
});

// ---------------------------------------------------------------------------
// Phase 5.5 — Bitwarden CSV export lossless round-trip
// ---------------------------------------------------------------------------

describe("Bitwarden CSV 导出无损回环（export → parse → export 逐字节一致）", () => {
  const CSV_HEADER = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp";

  function roundTrip(items: VaultItem[]): { first: string; second: string; imported: VaultItem[] } {
    const first = exportVaultAsBitwardenCsv(items);
    const imported = parseBitwardenCsv(first);
    const second = exportVaultAsBitwardenCsv(imported);
    return { first, second, imported };
  }

  test("复杂字段逐项无损：逗号、引号、换行、Emoji、前导零、冒号与空格", () => {
    const items = [
      createVaultItem(
        sampleInput({
          name: '站点, "A" 🔐',
          notes: "第一行\r\n第二行\n第三行,含,逗号",
          username: "001234",
          password: 'p@ss,"001234" ',
          uri: "",
          hiddenFields: [
            { name: "API Key", value: 'sk_live_"abc"' },
            { name: "备份链接", value: "url: https://example.com/a?b=1&c=2" },
            { name: "空格保真", value: "  leading and trailing  " },
          ],
        }),
        NOW,
      ),
      createVaultItem(sampleInput({ folder: "02-金融支付", name: "空账号空密码", uri: "", username: "", password: "" }), LATER),
    ];

    const { first, second, imported } = roundTrip(items);

    assert.ok(first.startsWith(`${CSV_HEADER}\r\n`), "导出必须以 11 列表头加 CRLF 开始");
    assert.equal(first, second, "二次导出必须与首次逐字节一致（回环幂等）");
    assert.equal(imported.length, items.length);

    for (let index = 0; index < items.length; index += 1) {
      const original = items[index];
      const actual = imported[index];
      assert.equal(actual.folder, original.folder);
      assert.equal(actual.name, original.name);
      assert.equal(actual.notes, original.notes, "notes 中的 \\r\\n 与 \\n 必须原样保留");
      assert.equal(actual.uri, original.uri);
      assert.equal(actual.username, original.username, "前导零 001234 必须字节级保留");
      assert.equal(actual.password, original.password);
      assert.match(actual.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.ok(Number.isFinite(Date.parse(actual.updatedAt)));

      const originalHidden = original.hiddenFields.filter((field) => !["favorite", "type", "Imported folder", "reprompt", "login_totp"].includes(field.name));
      for (const field of originalHidden) {
        assert.deepEqual(
          actual.hiddenFields.find((candidate) => candidate.name === field.name),
          field,
          `隐藏字段必须无损：${field.name}`,
        );
      }
      const metadata = actual.hiddenFields.filter((field) => ["favorite", "type", "reprompt"].includes(field.name));
      assert.ok(metadata.every((field) => typeof field.value === "string"));
    }

    assert.deepEqual(imported[0].hiddenFields.find((field) => field.name === "API Key"), { name: "API Key", value: 'sk_live_"abc"' });
    assert.deepEqual(imported[0].hiddenFields.find((field) => field.name === "空格保真"), { name: "空格保真", value: "  leading and trailing  " });
  });

  test("favorite 与 type 元数据经回环后落在隐藏字段中，语义保持一致", () => {
    const items = [
      createVaultItem(sampleInput({ name: "收藏条目", favorite: true }), NOW),
      createVaultItem(sampleInput({ name: "普通条目", favorite: false }), NOW),
    ];
    const { imported } = roundTrip(items);

    assert.deepEqual(imported[0].hiddenFields.find((field) => field.name === "favorite"), { name: "favorite", value: "1" });
    assert.deepEqual(imported[1].hiddenFields.find((field) => field.name === "favorite"), { name: "favorite", value: "0" });
    for (const item of imported) {
      assert.deepEqual(item.hiddenFields.find((field) => field.name === "type"), { name: "type", value: "login" });
    }
    // 收藏语义可由隐藏字段还原
    assert.equal(imported[0].hiddenFields.find((field) => field.name === "favorite")?.value, "1");
  });

  test("空条目导出仅表头，解析器拒绝无记录 CSV", () => {
    const csv = exportVaultAsBitwardenCsv([]);
    assert.equal(csv, `${CSV_HEADER}\r\n`);
    assert.throws(() => parseBitwardenCsv(csv), TypeError);
    assert.throws(() => parseBitwardenCsv(""), TypeError);
  });
});

// ---------------------------------------------------------------------------
// Phase 5.5 — cross-platform .cvault interoperability
// (simulated Android export → desktop password-verified import)
// ---------------------------------------------------------------------------

describe("跨端 .cvault 互通：模拟 Android 导出 → 桌面端密码校验导入", () => {
  const PHONE_PASSWORD = "Phone-Master-001234!🔐";
  const DESKTOP_PASSWORD = "Desktop-Master-99#abc";

  beforeEach(async () => {
    await clearLocalVault();
  });

  test("Android 端 serializeCvault 产物符合桌面端 parseCvault 契约（同一 EncryptedEnvelope 格式）", async () => {
    const phoneItems = [
      createVaultItem(sampleInput(), NOW),
      createVaultItem(sampleInput({ folder: "02-金融支付", name: "手机银行 001234", password: "000000" }), NOW),
    ];
    // Android 端（Capacitor Filesystem 写 ciphervault-local.cvault / Share 导出）与桌面端共用 serializeCvault。
    const phoneFile = serializeCvault(await encryptVault(phoneItems, PHONE_PASSWORD, 3));

    assert.ok(phoneFile.startsWith("{\n"), ".cvault 文件必须是 UTF-8 JSON 文本");
    assert.ok(phoneFile.endsWith("}\n"));

    const parsed = parseCvault(phoneFile);
    assert.deepEqual(parsed, await parseCvault(phoneFile));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.kdf, "PBKDF2-SHA256");
    assert.equal(parsed.iterations, 600_000);
    assert.equal(parsed.revision, 3);
    assert.equal(Uint8Array.from(atob(parsed.salt), (character) => character.charCodeAt(0)).length, 16);
    assert.equal(Uint8Array.from(atob(parsed.iv), (character) => character.charCodeAt(0)).length, 12);
    assert.ok(Number.isFinite(Date.parse(parsed.updatedAt)));
    assert.equal(parsed.ciphertext.includes("手机银行"), false, "密文包不得包含明文条目");

    assert.deepEqual(await decryptVault(parsed, PHONE_PASSWORD), phoneItems);
  });

  test("桌面端导入校验：错误私人密码被拒绝，且桌面现有本地库原封不动", async () => {
    const desktopItems = [createVaultItem(sampleInput({ name: "桌面已有条目" }), NOW)];
    const desktopEnvelope = await encryptVault(desktopItems, DESKTOP_PASSWORD, 5);
    await saveLocalVault(desktopEnvelope);
    const desktopSnapshot = JSON.stringify(rawVaultStore().get("primary"));

    // 模拟经微信/U 盘传来的手机 .cvault 文件。
    const phoneEnvelope = parseCvault(
      serializeCvault(await encryptVault([createVaultItem(sampleInput({ name: "手机条目" }), NOW)], PHONE_PASSWORD, 1)),
    );

    await assert.rejects(
      () => decryptVault(phoneEnvelope, `${PHONE_PASSWORD}-wrong`),
      (error: unknown) => error instanceof VaultDecryptionError,
    );
    await assert.rejects(
      () => decryptVault(phoneEnvelope, DESKTOP_PASSWORD),
      (error: unknown) => error instanceof VaultDecryptionError,
      "桌面主密码不能打开手机的 .cvault",
    );

    assert.equal(JSON.stringify(rawVaultStore().get("primary")), desktopSnapshot, "验证失败前不得改动本地库");
    assert.deepEqual(await loadLocalVault(), desktopEnvelope);
  });

  test("校验通过后合并导入：同 id 取较新者，并用桌面主密码与全新 salt/IV 重加密落盘", async () => {
    const desktopItems = [
      createVaultItem(sampleInput({ name: "桌面独有", username: "001234" }), NOW),
      makeItem("shared-1", "桌面共享条目（旧）", "2026-12-14T00:00:00.000Z"),
    ];
    const desktopEnvelope = await encryptVault(desktopItems, DESKTOP_PASSWORD, 5);
    await saveLocalVault(desktopEnvelope);

    const phoneItems = [
      createVaultItem(sampleInput({ name: "手机独有" }), NOW),
      makeItem("shared-1", "手机共享条目（新）", "2026-12-15T06:00:00.000Z", { password: "phone-newer-pass" }),
    ];
    const phoneEnvelope = parseCvault(serializeCvault(await encryptVault(phoneItems, PHONE_PASSWORD, 1)));

    const decryptedFromPhone = await decryptVault(phoneEnvelope, PHONE_PASSWORD);
    assert.deepEqual(decryptedFromPhone, phoneItems);

    const merged = mergeVaultItems(desktopItems, decryptedFromPhone);
    assert.equal(merged.length, 3);
    assert.deepEqual(
      merged.map(({ id }) => id),
      [desktopItems[0].id, "shared-1", decryptedFromPhone[0].id],
    );
    const shared = merged.find(({ id }) => id === "shared-1");
    assert.ok(shared);
    assert.equal(shared.name, "手机共享条目（新）", "同 id 取 updatedAt 较新者");
    assert.equal(shared.password, "phone-newer-pass");

    const reEncrypted = await encryptVault(merged, DESKTOP_PASSWORD, desktopEnvelope.revision + 1);
    assert.notEqual(reEncrypted.salt, phoneEnvelope.salt, "必须使用全新 salt");
    assert.notEqual(reEncrypted.iv, phoneEnvelope.iv, "必须使用全新 IV");
    await saveLocalVault(reEncrypted);

    const stored = await loadLocalVault();
    assert.ok(stored);
    assert.equal(stored.revision, 6);
    assert.deepEqual(await decryptVault(stored, DESKTOP_PASSWORD), merged);
  });

  test("Electron 桌面端存储适配器：仅经密文桥落盘，拒绝明文与主密码", async () => {
    const files = new Map<string, string>();
    const bridge: CipherDesktopBridge = {
      async readVault() {
        return files.has("data/ciphervault.cvault") ? (files.get("data/ciphervault.cvault") as string) : null;
      },
      async writeVault(envelopeJson: string) {
        files.set("data/ciphervault.cvault", envelopeJson);
      },
      async clearVault() {
        files.delete("data/ciphervault.cvault");
      },
    };
    (globalThis as unknown as { window?: unknown }).window = { cipherDesktop: bridge };
    try {
      assert.equal(detectVaultStorageRuntime("local"), "electron");
      const adapter = createVaultStorageAdapter("electron");
      assert.equal(adapter.runtime, "electron");
      assert.equal(await adapter.has(), false);

      const items = [createVaultItem(sampleInput({ name: "桌面 Electron 条目" }), NOW)];
      const envelope = await encryptVault(items, DESKTOP_PASSWORD, 1);
      await adapter.save(envelope);

      const onDisk = files.get("data/ciphervault.cvault");
      assert.ok(onDisk, "密文必须写入 <安装目录>/data/ciphervault.cvault 模拟路径");
      assert.equal(onDisk, serializeCvault(envelope), "落盘内容必须是 serializeCvault 输出");
      assert.equal(onDisk.includes("桌面 Electron 条目"), false);
      assert.equal(onDisk.includes(DESKTOP_PASSWORD), false);
      assert.equal(onDisk.includes("masterPassword"), false);

      assert.equal(await adapter.has(), true);
      assert.deepEqual(await adapter.load(), envelope);

      await assert.rejects(() => adapter.save(items as unknown as EncryptedEnvelope), TypeError);
      await assert.rejects(
        () => adapter.save({ ...envelope, masterPassword: DESKTOP_PASSWORD } as unknown as EncryptedEnvelope),
        TypeError,
      );
      assert.equal(files.get("data/ciphervault.cvault"), onDisk, "非法保存不得触碰已落盘密文");

      await adapter.clear();
      assert.equal(await adapter.has(), false);
      assert.equal(await adapter.load(), null);
    } finally {
      delete (globalThis as unknown as { window?: unknown }).window;
    }
  });

  test("运行时检测边界：server 模式不走本地适配器，Node 环境默认 web-local", () => {
    assert.equal(detectVaultStorageRuntime("server"), "web-server");
    assert.throws(() => createVaultStorageAdapter("web-server"), /服务端模式/);
    assert.equal(detectVaultStorageRuntime("local"), "web-local");
    const adapter = createVaultStorageAdapter("web-local");
    assert.equal(adapter.runtime, "web-local");
  });
});
