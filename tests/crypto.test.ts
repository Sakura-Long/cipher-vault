import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  VaultDecryptionError,
  decryptVault,
  encryptVault,
  parseCvault,
  serializeCvault,
} from "../src/lib/crypto.ts";
import { parseBitwardenCsv } from "../src/lib/csv-importer.ts";
import type { EncryptedEnvelope, VaultItem } from "../src/types/vault.ts";

const MASTER_PASSWORD = "Cipher-Vault-主密码-2026!🔐";
const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function sampleItems(): VaultItem[] {
  return [
    {
      id: "item-001",
      folder: "01-核心基建",
      name: 'GitHub, "主账号" 🔐',
      uri: "https://github.com/login?next=1&x=2",
      username: "001234",
      password: 'p@ss,001234 "引号" 🔑',
      hiddenFields: [
        { name: "PIN", value: "00001234" },
        { name: "API Key", value: 'sk_live_"abc",001234' },
        { name: "备注字段", value: "甲、乙、丙 😀" },
      ],
      notes:
        '第一行备注，含中文与 Emoji 🚀\n第二行含 "双引号" 与逗号, 以及前导零 001234\r\n第三行\t制表符',
      updatedAt: "2026-12-14T00:00:00.000Z",
    },
    {
      id: "item-002",
      folder: "02-金融支付",
      name: "银行卡",
      uri: "",
      username: "0000 1234",
      password: "000000",
      hiddenFields: [],
      notes: "",
      updatedAt: "2026-12-14T01:02:03.000Z",
    },
  ];
}

/** Flip one data character of a Base64 string while keeping it valid Base64. */
function tamperBase64Char(value: string, index: number): string {
  const chars = value.split("");
  const current = chars[index];
  assert.ok(current !== undefined && current !== "=", `index ${index} must point at a Base64 data char`);
  const alphabetIndex = BASE64_ALPHABET.indexOf(current);
  assert.ok(alphabetIndex >= 0, `unexpected Base64 char ${current}`);
  chars[index] = BASE64_ALPHABET[(alphabetIndex + 16) % BASE64_ALPHABET.length];
  return chars.join("");
}

function assertDecryptionRejected(envelope: EncryptedEnvelope, password: string, message: string) {
  return assert.rejects(
    () => decryptVault(envelope, password),
    (error: unknown) => {
      assert.ok(error instanceof VaultDecryptionError, `${message}: must throw VaultDecryptionError`);
      assert.equal(error.name, "VaultDecryptionError");
      assert.match(error.message, /解密失败/);
      return true;
    },
    message,
  );
}

describe("AES-256-GCM 整库加解密（PBKDF2 60 万次）", () => {
  test("正确主密码加密后往返解密，中文/Emoji/前导零/引号/逗号字节级一致", async () => {
    const items = sampleItems();
    const envelope = await encryptVault(items, MASTER_PASSWORD, 1);

    assert.equal(envelope.version, 1);
    assert.equal(envelope.kdf, "PBKDF2-SHA256");
    assert.equal(envelope.iterations, 600_000);
    assert.equal(envelope.revision, 1);
    assert.equal(Buffer.from(envelope.salt, "base64").length, 16);
    assert.equal(Buffer.from(envelope.iv, "base64").length, 12);
    assert.ok(Number.isFinite(Date.parse(envelope.updatedAt)));

    const decrypted = await decryptVault(envelope, MASTER_PASSWORD);
    assert.deepStrictEqual(decrypted, items);

    const originalBytes = Buffer.from(JSON.stringify(items), "utf8");
    const decryptedBytes = Buffer.from(JSON.stringify(decrypted), "utf8");
    assert.equal(Buffer.compare(originalBytes, decryptedBytes), 0, "decrypted payload must equal original bytes");

    const first = decrypted[0];
    assert.equal(first.username, "001234", "leading zeros must survive");
    assert.equal(first.password, 'p@ss,001234 "引号" 🔑');
    assert.equal(first.hiddenFields[0].value, "00001234");
    assert.ok(first.notes.includes("🚀"));
    assert.ok(first.notes.includes('"双引号"'));
  });

  test("每次加密都强制生成全新的 12-byte 随机 IV", async () => {
    const items = sampleItems();
    const first = await encryptVault(items, MASTER_PASSWORD, 1);
    const second = await encryptVault(items, MASTER_PASSWORD, 2);

    assert.equal(Buffer.from(first.iv, "base64").length, 12);
    assert.equal(Buffer.from(second.iv, "base64").length, 12);
    assert.notEqual(first.iv, second.iv, "IV must never be reused between saves");
    assert.notEqual(first.ciphertext, second.ciphertext);
    assert.deepStrictEqual(await decryptVault(second, MASTER_PASSWORD), items);
  });

  test("错误主密码必须抛出明确的认证失败异常", async () => {
    const envelope = await encryptVault(sampleItems(), MASTER_PASSWORD, 1);
    await assertDecryptionRejected(envelope, `${MASTER_PASSWORD}-wrong`, "wrong master password");
    await assertDecryptionRejected(envelope, "totally-different-password", "another wrong master password");
  });

  test("密文任意位置篡改 1 个字符后 AES-GCM 必须拒绝解密", async () => {
    const envelope = await encryptVault(sampleItems(), MASTER_PASSWORD, 1);
    const ciphertextDataLength = envelope.ciphertext.replace(/=+$/, "").length;
    const positions = [0, Math.floor(ciphertextDataLength / 2), ciphertextDataLength - 1];

    for (const position of positions) {
      const tampered: EncryptedEnvelope = {
        ...envelope,
        ciphertext: tamperBase64Char(envelope.ciphertext, position),
      };
      assert.notEqual(tampered.ciphertext, envelope.ciphertext);
      assert.equal(
        Buffer.from(tampered.ciphertext, "base64").length,
        Buffer.from(envelope.ciphertext, "base64").length,
      );
      await assertDecryptionRejected(tampered, MASTER_PASSWORD, `tampered ciphertext at index ${position}`);
    }
  });

  test("IV 任意位置篡改 1 个字符后 AES-GCM 必须拒绝解密", async () => {
    const envelope = await encryptVault(sampleItems(), MASTER_PASSWORD, 1);
    const ivDataLength = envelope.iv.replace(/=+$/, "").length;
    const positions = [0, Math.floor(ivDataLength / 2), ivDataLength - 1];

    for (const position of positions) {
      const tampered: EncryptedEnvelope = {
        ...envelope,
        iv: tamperBase64Char(envelope.iv, position),
      };
      assert.notEqual(tampered.iv, envelope.iv);
      assert.equal(Buffer.from(tampered.iv, "base64").length, 12, "tampered IV stays 12 bytes");
      await assertDecryptionRejected(tampered, MASTER_PASSWORD, `tampered iv at index ${position}`);
    }
  });

  test(".cvault 序列化/反序列化往返一致，并拒绝非法密文包", async () => {
    const envelope = await encryptVault(sampleItems(), MASTER_PASSWORD, 3);
    const serialized = serializeCvault(envelope);
    assert.deepStrictEqual(parseCvault(serialized), envelope);
    assert.throws(() => parseCvault("{not-valid-json"), /无效的 \.cvault 文件/);
    assert.throws(() => parseCvault(JSON.stringify({ ...envelope, iterations: 1 })), /无效的 \.cvault 文件/);
    assert.throws(() => parseCvault(JSON.stringify({ ...envelope, iv: "AAAA" })), /无效的 \.cvault 文件/);
  });
});

const BITWARDEN_HEADER =
  "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp";

function buildBitwardenCsv(): string {
  const rows = [
    BITWARDEN_HEADER,
    [
      "01-核心基建",
      "0",
      "login",
      '"GitHub, ""主账号"" 🔐"',
      '"第一行备注, 含英文逗号\n第二行含 ""双引号"" 与 Emoji 🚀"',
      '"PIN: 001234\nAPI Key: sk_live_""abc"",00123\nIndent Key:  secret\nTrail Key: value \n备用: 甲""乙"',
      "0",
      '"https://github.com/login?next=1&x=2"',
      "001234",
      '"p@ss,001234 ""quoted"""',
      "otpauth://totp/Example:alice?secret=001234&issuer=Example",
    ].join(","),
    [
      "03-开发与业务",
      "",
      "login",
      "内网后台",
      "",
      '""',
      "",
      "http://10.0.0.8:8080/admin",
      "000001",
      "00000000",
      "",
    ].join(","),
    [
      "旧分类-待整理",
      "1",
      "note",
      '"旧备忘, ""A"""',
      '"多行\n文本，含 ""引号"""',
      "",
      "0",
      "",
      "",
      "",
      "",
    ].join(","),
  ];
  return `${rows.join("\r\n")}\r\n`;
}

describe("Bitwarden 11 列标准 CSV 无损解析", () => {
  test("多行备注、双引号转义、逗号、Emoji 与前导零均原样保留", () => {
    const csv = buildBitwardenCsv();
    const items = parseBitwardenCsv(csv);

    assert.equal(items.length, 3);
    assert.equal(new Set(items.map((item) => item.id)).size, 3, "each item gets a unique id");
    for (const item of items) {
      assert.ok(Number.isFinite(Date.parse(item.updatedAt)), "updatedAt must be a valid ISO timestamp");
    }

    const [github, internal, legacy] = items;

    assert.equal(github.folder, "01-核心基建");
    assert.equal(github.name, 'GitHub, "主账号" 🔐');
    assert.equal(github.uri, "https://github.com/login?next=1&x=2");
    assert.equal(github.username, "001234", "leading zeros in username must survive");
    assert.equal(github.password, 'p@ss,001234 "quoted"');
    assert.equal(
      github.notes,
      '第一行备注, 含英文逗号\n第二行含 "双引号" 与 Emoji 🚀',
      "embedded newlines, commas, escaped quotes and Emoji must be preserved verbatim",
    );
    assert.deepStrictEqual(github.hiddenFields, [
      { name: "PIN", value: "001234" },
      { name: "API Key", value: 'sk_live_"abc",00123' },
      { name: "Indent Key", value: " secret" },
      { name: "Trail Key", value: "value " },
      { name: "备用", value: '甲"乙' },
      { name: "favorite", value: "0" },
      { name: "type", value: "login" },
      { name: "reprompt", value: "0" },
      { name: "login_totp", value: "otpauth://totp/Example:alice?secret=001234&issuer=Example" },
    ]);
    assert.equal(
      github.hiddenFields.find((field) => field.name === "Indent Key")?.value,
      " secret",
      "a custom field with two spaces after ':' keeps its leading space (only one separator space is stripped)",
    );
    assert.equal(
      github.hiddenFields.find((field) => field.name === "Trail Key")?.value,
      "value ",
      "trailing spaces in a custom field value must be preserved",
    );

    assert.equal(internal.folder, "03-开发与业务");
    assert.equal(internal.name, "内网后台");
    assert.equal(internal.uri, "http://10.0.0.8:8080/admin");
    assert.equal(internal.username, "000001");
    assert.equal(internal.password, "00000000", "all-zero password must not be coerced");
    assert.equal(internal.notes, "");
    assert.deepStrictEqual(internal.hiddenFields, [{ name: "type", value: "login" }]);

    assert.equal(legacy.folder, "04-日常低频", "unknown folder falls back to the low-frequency category");
    assert.equal(legacy.name, '旧备忘, "A"');
    assert.equal(legacy.notes, '多行\n文本，含 "引号"');
    assert.equal(legacy.uri, "");
    assert.equal(legacy.username, "");
    assert.equal(legacy.password, "");
    assert.deepStrictEqual(legacy.hiddenFields, [
      { name: "favorite", value: "1" },
      { name: "type", value: "note" },
      { name: "Imported folder", value: "旧分类-待整理" },
      { name: "reprompt", value: "0" },
    ]);
  });

  test("兼容 UTF-8 BOM 表头且不破坏首列数据", () => {
    const items = parseBitwardenCsv(`\uFEFF${buildBitwardenCsv()}`);
    assert.equal(items.length, 3);
    assert.equal(items[0].folder, "01-核心基建");
    assert.equal(items[0].username, "001234");
    assert.equal(items[1].username, "000001");
  });
});
