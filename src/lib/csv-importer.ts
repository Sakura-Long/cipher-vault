import { VAULT_FOLDERS, type HiddenField, type VaultFolder, type VaultItem } from "@/types/vault";

const REQUIRED_HEADERS = ["type", "name", "notes", "fields", "login_uri", "login_username", "login_password"] as const;
const CORE_HEADERS = new Set<string>([
  "folder",
  "favorite",
  "type",
  "name",
  "notes",
  "fields",
  "login_uri",
  "login_username",
  "login_password",
]);

function parseCsvRecords(csv: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let index = 0; index < csv.length; index += 1) {
    const character = csv[index];
    if (inQuotes) {
      if (character === '"') {
        if (csv[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += character;
      }
      continue;
    }

    if (character === '"') {
      if (cell.length !== 0) {
        throw new TypeError(`CSV 第 ${records.length + 1} 行包含未转义的引号。`);
      }
      inQuotes = true;
    } else if (character === ",") {
      record.push(cell);
      cell = "";
    } else if (character === "\r" || character === "\n") {
      record.push(cell);
      records.push(record);
      record = [];
      cell = "";
      if (character === "\r" && csv[index + 1] === "\n") index += 1;
    } else {
      cell += character;
    }
  }

  if (inQuotes) {
    throw new TypeError(`CSV 第 ${records.length + 1} 行存在未闭合的双引号。`);
  }
  if (record.length > 0 || cell.length > 0) {
    record.push(cell);
    records.push(record);
  }
  return records;
}

function splitHiddenFields(value: string): HiddenField[] {
  if (value === "") return [];
  return value.split(/\r\n|\n|\r/).map((line, index) => {
    const separator = line.indexOf(":");
    if (separator < 0) return { name: `Field ${index + 1}`, value: line };
    const rawValue = line.slice(separator + 1);
    // Strip at most one formatting space after ":", preserving intentional leading/trailing spaces.
    const value = rawValue.startsWith(" ") ? rawValue.slice(1) : rawValue;
    return { name: line.slice(0, separator).trim(), value };
  });
}

function newItemId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function getFolder(sourceFolder: string): VaultFolder {
  if ((VAULT_FOLDERS as readonly string[]).includes(sourceFolder)) return sourceFolder as VaultFolder;
  return "04-日常低频";
}

/** Parse Bitwarden's header-based CSV export while preserving cell text verbatim. */
export function parseBitwardenCsv(csv: string): VaultItem[] {
  if (typeof csv !== "string" || csv.length === 0) {
    throw new TypeError("Bitwarden CSV 内容不能为空。");
  }
  const records = parseCsvRecords(csv.replace(/^\uFEFF/, ""));
  while (records.length > 0 && records.at(-1)?.every((cell) => cell === "")) records.pop();
  if (records.length < 2) throw new TypeError("Bitwarden CSV 必须包含表头和至少一条记录。");

  const headers = records[0].map((header) => header.trim().toLowerCase());
  if (new Set(headers).size !== headers.length || REQUIRED_HEADERS.some((header) => !headers.includes(header))) {
    throw new TypeError("Bitwarden CSV 表头缺失必需列或包含重复列。");
  }
  if (headers.length !== 11) {
    throw new TypeError(`Bitwarden CSV 应包含 11 列，实际为 ${headers.length} 列。`);
  }
  const column = (row: string[], name: string): string => row[headers.indexOf(name)] ?? "";

  return records.slice(1).map((row, rowIndex) => {
    if (row.length !== headers.length) {
      throw new TypeError(`Bitwarden CSV 第 ${rowIndex + 2} 行应有 ${headers.length} 列，实际为 ${row.length} 列。`);
    }
    const folderText = column(row, "folder");
    const hiddenFields = splitHiddenFields(column(row, "fields"));
    const favorite = column(row, "favorite");
    const type = column(row, "type");
    if (favorite !== "") hiddenFields.push({ name: "favorite", value: favorite });
    if (type !== "") hiddenFields.push({ name: "type", value: type });
    if (folderText && !(VAULT_FOLDERS as readonly string[]).includes(folderText)) {
      hiddenFields.push({ name: "Imported folder", value: folderText });
    }
    headers.forEach((header, index) => {
      if (!CORE_HEADERS.has(header) && row[index] !== "") {
        hiddenFields.push({ name: header, value: row[index] });
      }
    });

    const name = column(row, "name");
    return {
      id: newItemId(),
      folder: getFolder(folderText),
      name,
      uri: column(row, "login_uri"),
      username: column(row, "login_username"),
      password: column(row, "login_password"),
      hiddenFields,
      notes: column(row, "notes"),
      updatedAt: new Date().toISOString(),
    };
  });
}
