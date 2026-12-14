"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { VaultApiError, fetchVault, saveVault } from "@/lib/api-client";
import { VaultDecryptionError, decryptVault, encryptVault, serializeCvault } from "@/lib/crypto";
import { parseBitwardenCsv } from "@/lib/csv-importer";
import {
  VAULT_FOLDERS,
  type EncryptedEnvelope,
  type VaultFolder,
  type VaultItem,
} from "@/types/vault";

const CLIPBOARD_CLEAR_SECONDS = 30;
const INACTIVITY_LOCK_MS = 5 * 60 * 1000;
const MAX_CSV_BYTES = 5 * 1024 * 1024;
type FolderFilter = "all" | VaultFolder;

interface VaultWorkbenchProps {
  token: string;
  masterPassword: string;
  items: VaultItem[];
  envelope: EncryptedEnvelope;
  onSessionChange: (items: VaultItem[], envelope: EncryptedEnvelope) => void;
  onLock: (reason?: string) => void;
}

function matchesFuzzy(text: string, token: string): boolean {
  if (text.includes(token)) return true;
  const needle = Array.from(token);
  let matched = 0;
  for (const character of text) {
    if (character === needle[matched]) {
      matched += 1;
      if (matched === needle.length) return true;
    }
  }
  return false;
}

function formatUpdatedAt(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function safeHttpUrl(uri: string): string | null {
  try {
    const url = new URL(uri);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function describeError(error: unknown): string {
  if (error instanceof VaultDecryptionError) {
    return "主密码错误，或云端密文已被篡改，无法解密。";
  }
  if (error instanceof VaultApiError) return error.message;
  if (error instanceof DOMException && error.name === "EncodingError") {
    return "文件不是有效的 UTF-8 编码，请转换编码后重试。";
  }
  if (error instanceof Error && error.message) return error.message;
  return "操作失败，请稍后重试。";
}

async function copyTextToClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through to the legacy copy path.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  try {
    const ok = document.execCommand("copy");
    if (!ok) throw new Error("浏览器拒绝了剪贴板写入。");
  } finally {
    textarea.remove();
  }
}

async function clearClipboardIfOwned(secret: string): Promise<void> {
  try {
    const current = await navigator.clipboard.readText();
    if (current === secret) {
      await navigator.clipboard.writeText("");
    }
  } catch {
    // Clipboard read permission denied or page unfocused: leave the clipboard untouched.
  }
}

function CopyButton({
  copied,
  label,
  onClick,
  disabled,
}: {
  copied: boolean;
  label: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={`shrink-0 rounded-lg border px-2.5 py-1 text-xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 ${
        copied
          ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200"
          : "border-white/10 bg-white/[0.03] text-slate-300 hover:border-emerald-400/40 hover:bg-emerald-400/10 hover:text-emerald-200"
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {copied ? "已复制" : "复制"}
    </button>
  );
}

export function VaultWorkbench({
  token,
  masterPassword,
  items,
  envelope,
  onSessionChange,
  onLock,
}: VaultWorkbenchProps) {
  const [query, setQuery] = useState("");
  const [activeFolder, setActiveFolder] = useState<FolderFilter>("all");
  const [busyAction, setBusyAction] = useState<"import" | "refresh" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [clipboardCountdown, setClipboardCountdown] = useState<number | null>(null);

  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const copiedValueRef = useRef<string | null>(null);
  const copiedKeyTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const stopClipboardCountdown = useCallback(() => {
    if (clearTimerRef.current !== null) {
      window.clearInterval(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setClipboardCountdown(null);
  }, []);

  const runClipboardCleanup = useCallback(() => {
    if (clearTimerRef.current !== null) {
      window.clearInterval(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    const owned = copiedValueRef.current;
    copiedValueRef.current = null;
    setClipboardCountdown(null);
    setCopiedKey(null);
    if (owned) void clearClipboardIfOwned(owned);
  }, []);

  const handleCopy = useCallback(
    async (value: string, key: string, label: string) => {
      if (!value) {
        showToast(`${label}为空，无可复制内容。`);
        return;
      }
      try {
        await copyTextToClipboard(value);
      } catch (copyError) {
        setError(describeError(copyError));
        return;
      }

      copiedValueRef.current = value;
      if (clearTimerRef.current !== null) window.clearInterval(clearTimerRef.current);
      if (copiedKeyTimerRef.current !== null) window.clearTimeout(copiedKeyTimerRef.current);
      setCopiedKey(key);
      setClipboardCountdown(CLIPBOARD_CLEAR_SECONDS);
      copiedKeyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 2000);

      let remaining = CLIPBOARD_CLEAR_SECONDS;
      clearTimerRef.current = window.setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          if (clearTimerRef.current !== null) {
            window.clearInterval(clearTimerRef.current);
            clearTimerRef.current = null;
          }
          const owned = copiedValueRef.current;
          copiedValueRef.current = null;
          setClipboardCountdown(null);
          setCopiedKey(null);
          if (owned) void clearClipboardIfOwned(owned);
          showToast("剪贴板已自动清空。");
        } else {
          setClipboardCountdown(remaining);
        }
      }, 1000);
    },
    [showToast],
  );

  // 5 minutes without user activity locks the vault and clears in-memory secrets.
  useEffect(() => {
    let timer = window.setTimeout(() => onLock("已因 5 分钟无操作自动锁定。"), INACTIVITY_LOCK_MS);
    let lastReset = Date.now();
    const reset = () => {
      const now = Date.now();
      if (now - lastReset < 1000) return;
      lastReset = now;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => onLock("已因 5 分钟无操作自动锁定。"), INACTIVITY_LOCK_MS);
    };
    const events: (keyof WindowEventMap)[] = [
      "pointerdown",
      "pointermove",
      "keydown",
      "wheel",
      "touchstart",
      "input",
    ];
    for (const eventName of events) {
      window.addEventListener(eventName, reset, { passive: true });
    }
    return () => {
      window.clearTimeout(timer);
      for (const eventName of events) {
        window.removeEventListener(eventName, reset);
      }
    };
  }, [onLock]);

  // Clear timers and our copied secret from the clipboard when the vault locks/unmounts.
  useEffect(() => {
    return () => {
      if (clearTimerRef.current !== null) window.clearInterval(clearTimerRef.current);
      if (copiedKeyTimerRef.current !== null) window.clearTimeout(copiedKeyTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      const owned = copiedValueRef.current;
      copiedValueRef.current = null;
      if (owned) void clearClipboardIfOwned(owned);
    };
  }, []);

  const folderCounts = useMemo(() => {
    const counts = new Map<VaultFolder, number>();
    for (const folder of VAULT_FOLDERS) counts.set(folder, 0);
    for (const item of items) {
      if (counts.has(item.folder)) counts.set(item.folder, (counts.get(item.folder) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      if (activeFolder !== "all" && item.folder !== activeFolder) return false;
      if (tokens.length === 0) return true;
      const haystack = [
        item.name,
        item.folder,
        item.uri,
        item.username,
        item.notes,
        ...item.hiddenFields.flatMap((field) => [field.name, field.value]),
      ]
        .join("\n")
        .toLowerCase();
      return tokens.every((part) => matchesFuzzy(haystack, part));
    });
  }, [items, activeFolder, query]);

  const groupedItems = useMemo(() => {
    return VAULT_FOLDERS.map((folder) => ({
      folder,
      entries: filteredItems.filter((item) => item.folder === folder),
    })).filter((group) => group.entries.length > 0 || activeFolder === group.folder);
  }, [filteredItems, activeFolder]);

  async function handleCsvSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || busyAction) return;

    setError(null);
    setConflict(false);
    if (file.size > MAX_CSV_BYTES) {
      setError("CSV 文件超过 5MB 上限，请拆分后再导入。");
      return;
    }

    setBusyAction("import");
    try {
      const buffer = await file.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      const imported = parseBitwardenCsv(text);
      if (imported.length === 0) {
        throw new TypeError("CSV 中没有可导入的条目。");
      }
      const merged = [...items, ...imported];
      const draft = await encryptVault(merged, masterPassword, envelope.revision + 1);
      const saved = await saveVault(token, envelope.revision, draft);
      const synced: EncryptedEnvelope = {
        ...draft,
        revision: saved.revision,
        updatedAt: saved.updatedAt,
      };
      onSessionChange(merged, synced);
      showToast(`已导入 ${imported.length} 条记录，并完成整库加密上传。`);
    } catch (importError) {
      if (importError instanceof VaultApiError && importError.status === 409) {
        setConflict(true);
      }
      setError(describeError(importError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRefreshLatest() {
    if (busyAction) return;
    setBusyAction("refresh");
    setError(null);
    try {
      const latest = await fetchVault(token);
      if ("exists" in latest && latest.exists === false) {
        throw new Error("云端保险库不存在，无法拉取最新密文。");
      }
      const latestEnvelope = latest as EncryptedEnvelope;
      const latestItems = await decryptVault(latestEnvelope, masterPassword);
      onSessionChange(latestItems, latestEnvelope);
      setConflict(false);
      showToast("已拉取最新密文并在本地重新解密。");
    } catch (refreshError) {
      setError(describeError(refreshError));
    } finally {
      setBusyAction(null);
    }
  }

  function handleExportCvault() {
    setError(null);
    try {
      const serialized = serializeCvault(envelope);
      const blob = new Blob([serialized], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const stamp = new Date()
        .toISOString()
        .replace(/\.\d+Z$/, "")
        .replace(/[-:]/g, "")
        .replace("T", "-");
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `ciphervault-${stamp}.cvault`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("已导出 .cvault 离线加密备份。");
    } catch (exportError) {
      setError(describeError(exportError));
    }
  }

  const totalItems = items.length;
  const visibleItems = filteredItems.length;
  const isBusy = busyAction !== null;
  const clipboardKeySuffix = (itemId: string) => `${itemId}`;

  return (
    <div className="flex min-h-screen flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[#070b14]/85 backdrop-blur-xl">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600">
              <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5 text-slate-950" aria-hidden="true">
                <path
                  d="M12 3l7 3v5.2c0 4.4-2.9 8.2-7 9.8-4.1-1.6-7-5.4-7-9.8V6l7-3z"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold tracking-tight text-slate-50">CipherVault</p>
              <p className="truncate text-xs text-slate-500">
                <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 align-middle" />
                已解锁 · 版本 {envelope.revision}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={csvInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={handleCsvSelected}
              aria-label="选择 Bitwarden CSV 文件"
            />
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5 sm:text-sm"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
                <path
                  d="M12 16V4m0 0l-4 4m4-4l4 4M5 15v3a2 2 0 002 2h10a2 2 0 002-2v-3"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {busyAction === "import" ? "导入中…" : "导入 CSV"}
            </button>
            <button
              type="button"
              onClick={handleExportCvault}
              disabled={isBusy}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs font-medium text-slate-300 transition hover:border-white/20 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-50 sm:px-3.5 sm:text-sm"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
                <path
                  d="M12 4v12m0 0l-4-4m4 4l4-4M5 15v3a2 2 0 002 2h10a2 2 0 002-2v-3"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              导出 .cvault
            </button>
            <button
              type="button"
              onClick={() => onLock()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 sm:px-3.5 sm:text-sm"
            >
              <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
                <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="1.8" />
                <path
                  d="M8 11V8a4 4 0 118 0v3"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
              锁定
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 px-4 py-6 sm:px-6">
        {conflict ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3.5 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">云端密文已被其他设备更新，本次操作未覆盖云端数据。</p>
              <p className="mt-0.5 text-xs text-amber-200/80">请先拉取最新密文并在本地重新解密，再重新执行导入。</p>
            </div>
            <button
              type="button"
              onClick={handleRefreshLatest}
              disabled={isBusy}
              className="shrink-0 rounded-xl border border-amber-300/40 bg-amber-300/15 px-3.5 py-2 text-xs font-medium text-amber-100 transition hover:bg-amber-300/25 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
            >
              {busyAction === "refresh" ? "拉取中…" : "拉取最新版本"}
            </button>
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="flex items-start justify-between gap-3 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          >
            <span className="leading-relaxed">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="shrink-0 rounded-md px-1 text-rose-300/80 hover:text-rose-100"
              aria-label="关闭错误提示"
            >
              ✕
            </button>
          </div>
        ) : null}

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative w-full lg:max-w-xl">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="1.8" />
              <path d="M16 16l4 4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="实时模糊检索：名称、网址、账号、隐藏字段、备注…"
              aria-label="检索密码条目"
              className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-10 pr-4 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5">
              共 {totalItems} 条 · 当前显示 {visibleItems} 条
            </span>
            {clipboardCountdown !== null ? (
              <span className="inline-flex items-center gap-2 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5 text-amber-200">
                剪贴板 {clipboardCountdown}s 后自动清空
                <button
                  type="button"
                  onClick={() => {
                    stopClipboardCountdown();
                    runClipboardCleanup();
                    showToast("已立即清空剪贴板。");
                  }}
                  className="rounded border border-amber-300/40 px-1.5 py-0.5 text-[11px] text-amber-100 transition hover:bg-amber-300/20"
                >
                  立即清空
                </button>
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="分类筛选">
          <button
            type="button"
            role="tab"
            aria-selected={activeFolder === "all"}
            onClick={() => setActiveFolder("all")}
            className={`rounded-xl border px-3.5 py-2 text-xs font-medium transition sm:text-sm ${
              activeFolder === "all"
                ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-100"
                : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-200"
            }`}
          >
            全部
            <span className="ml-1.5 rounded-md bg-black/25 px-1.5 py-0.5 text-[11px] text-slate-300">
              {totalItems}
            </span>
          </button>
          {VAULT_FOLDERS.map((folder) => (
            <button
              key={folder}
              type="button"
              role="tab"
              aria-selected={activeFolder === folder}
              onClick={() => setActiveFolder(folder)}
              className={`rounded-xl border px-3.5 py-2 text-xs font-medium transition sm:text-sm ${
                activeFolder === folder
                  ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-100"
                  : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-200"
              }`}
            >
              {folder}
              <span className="ml-1.5 rounded-md bg-black/25 px-1.5 py-0.5 text-[11px] text-slate-300">
                {folderCounts.get(folder) ?? 0}
              </span>
            </button>
          ))}
        </div>

        {totalItems === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-16 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
              <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7" aria-hidden="true">
                <path
                  d="M12 16V4m0 0l-4 4m4-4l4 4M5 15v3a2 2 0 002 2h10a2 2 0 002-2v-3"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <h2 className="mt-4 text-lg font-semibold text-slate-100">保险库还是空的</h2>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-slate-400">
              导入经本地清洗的 Bitwarden 11 列标准 CSV，浏览器会先在本地无损解析并整库加密，再把密文包上传到服务器。
            </p>
            <button
              type="button"
              onClick={() => csvInputRef.current?.click()}
              disabled={isBusy}
              className="mt-5 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:opacity-50"
            >
              {busyAction === "import" ? "正在加密上传…" : "导入 Bitwarden CSV"}
            </button>
          </div>
        ) : visibleItems === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-14 text-center">
            <p className="text-sm text-slate-300">没有匹配的条目</p>
            <p className="mt-1 text-xs text-slate-500">试试更换关键词，或切换到「全部」分类。</p>
          </div>
        ) : (
          <div className="space-y-8">
            {groupedItems.map((group) => (
              <section key={group.folder} aria-label={group.folder}>
                <div className="mb-3 flex items-center gap-2.5">
                  <h2 className="text-sm font-semibold tracking-wide text-slate-200">{group.folder}</h2>
                  <span className="rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-slate-400">
                    {group.entries.length}
                  </span>
                  <div className="h-px flex-1 bg-gradient-to-r from-white/10 to-transparent" />
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {group.entries.map((item) => {
                    const linkUrl = safeHttpUrl(item.uri);
                    const updatedLabel = formatUpdatedAt(item.updatedAt);
                    return (
                      <article
                        key={item.id}
                        className="flex flex-col gap-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4 shadow-sm transition hover:border-emerald-400/25 hover:bg-white/[0.045] sm:p-5"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <h3 className="min-w-0 break-words text-base font-semibold leading-snug text-slate-50">
                            {item.name || "未命名条目"}
                          </h3>
                          {updatedLabel ? (
                            <time
                              dateTime={item.updatedAt}
                              className="shrink-0 text-[11px] text-slate-500"
                              title="更新时间"
                            >
                              {updatedLabel}
                            </time>
                          ) : null}
                        </div>

                        <dl className="space-y-2 text-sm">
                          <div className="flex items-center gap-2">
                            <dt className="w-16 shrink-0 text-xs text-slate-500">用户名</dt>
                            <dd className="flex min-w-0 flex-1 items-center gap-2">
                              <span
                                className="min-w-0 flex-1 truncate font-mono text-[13px] text-slate-200"
                                title={item.username || undefined}
                              >
                                {item.username || <span className="text-slate-600">—</span>}
                              </span>
                              <CopyButton
                                copied={copiedKey === `${clipboardKeySuffix(item.id)}:username`}
                                label={`复制 ${item.name || "条目"} 的用户名`}
                                onClick={() =>
                                  void handleCopy(item.username, `${clipboardKeySuffix(item.id)}:username`, "用户名")
                                }
                                disabled={!item.username}
                              />
                            </dd>
                          </div>

                          <div className="flex items-center gap-2">
                            <dt className="w-16 shrink-0 text-xs text-slate-500">密码</dt>
                            <dd className="flex min-w-0 flex-1 items-center gap-2">
                              <span className="min-w-0 flex-1 truncate font-mono text-[13px] tracking-[0.2em] text-slate-300">
                                {item.password ? "••••••••••••" : <span className="tracking-normal text-slate-600">—</span>}
                              </span>
                              <CopyButton
                                copied={copiedKey === `${clipboardKeySuffix(item.id)}:password`}
                                label={`复制 ${item.name || "条目"} 的密码`}
                                onClick={() =>
                                  void handleCopy(item.password, `${clipboardKeySuffix(item.id)}:password`, "密码")
                                }
                                disabled={!item.password}
                              />
                            </dd>
                          </div>

                          {item.uri ? (
                            <div className="flex items-center gap-2">
                              <dt className="w-16 shrink-0 text-xs text-slate-500">网址</dt>
                              <dd className="flex min-w-0 flex-1 items-center gap-2">
                                {linkUrl ? (
                                  <a
                                    href={linkUrl}
                                    target="_blank"
                                    rel="noopener noreferrer nofollow"
                                    className="min-w-0 flex-1 truncate font-mono text-[13px] text-emerald-300 underline-offset-2 hover:underline"
                                    title={item.uri}
                                  >
                                    {item.uri}
                                  </a>
                                ) : (
                                  <span
                                    className="min-w-0 flex-1 truncate font-mono text-[13px] text-slate-300"
                                    title={item.uri}
                                  >
                                    {item.uri}
                                  </span>
                                )}
                                <CopyButton
                                  copied={copiedKey === `${clipboardKeySuffix(item.id)}:uri`}
                                  label={`复制 ${item.name || "条目"} 的网址`}
                                  onClick={() => void handleCopy(item.uri, `${clipboardKeySuffix(item.id)}:uri`, "网址")}
                                />
                              </dd>
                            </div>
                          ) : null}

                          {item.hiddenFields.map((field, fieldIndex) => {
                            const fieldKey = `${clipboardKeySuffix(item.id)}:hidden:${fieldIndex}`;
                            return (
                              <div key={fieldKey} className="flex items-center gap-2">
                                <dt
                                  className="w-16 shrink-0 truncate text-xs text-slate-500"
                                  title={field.name}
                                >
                                  {field.name || "隐藏字段"}
                                </dt>
                                <dd className="flex min-w-0 flex-1 items-center gap-2">
                                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] tracking-[0.2em] text-slate-300">
                                    {field.value ? (
                                      "••••••••••••"
                                    ) : (
                                      <span className="tracking-normal text-slate-600">—</span>
                                    )}
                                  </span>
                                  <CopyButton
                                    copied={copiedKey === fieldKey}
                                    label={`复制 ${item.name || "条目"} 的隐藏字段 ${field.name || fieldIndex + 1}`}
                                    onClick={() =>
                                      void handleCopy(field.value, fieldKey, `隐藏字段 ${field.name || fieldIndex + 1}`)
                                    }
                                    disabled={!field.value}
                                  />
                                </dd>
                              </div>
                            );
                          })}
                        </dl>

                        {item.notes ? (
                          <details className="group rounded-xl border border-white/10 bg-black/20 px-3.5 py-2.5">
                            <summary className="cursor-pointer select-none text-xs font-medium text-slate-400 transition hover:text-slate-200">
                              备注
                            </summary>
                            <p className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words text-[13px] leading-relaxed text-slate-300">
                              {item.notes}
                            </p>
                          </details>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>

      <footer className="border-t border-white/5 px-4 py-4 text-center text-[11px] leading-relaxed text-slate-600">
        主密码仅保存在当前页面内存中 · 5 分钟无操作自动锁定 · 剪贴板内容 30 秒后自动清空
      </footer>

      {toast ? (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-30 -translate-x-1/2 rounded-xl border border-emerald-400/30 bg-slate-900/95 px-4 py-2.5 text-sm text-emerald-100 shadow-xl shadow-black/40 backdrop-blur"
        >
          {toast}
        </div>
      ) : null}
    </div>
  );
}
