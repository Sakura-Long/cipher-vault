"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { CvaultImportDialog, type PendingCvault } from "@/components/cvault-import-dialog";
import { PasswordStrengthMeter, QuickCaptureModal, VaultItemModal } from "@/components/vault-item-modal";
import { VaultApiError, fetchVault, saveVault } from "@/lib/api-client";
import { VaultDecryptionError, decryptVault, encryptVault, parseCvault } from "@/lib/crypto";
import { parseBitwardenCsv } from "@/lib/csv-importer";
import { exportCvaultBackup } from "@/lib/cvault-export";
import {
  cloneVaultItem,
  createVaultItem,
  deleteVaultItem,
  evaluatePasswordStrength,
  generateStrongPassword,
  mergeVaultItems,
  sortVaultItems,
  toggleVaultItemFavorite,
  updateVaultItem,
} from "@/lib/vault-ops";
import type { VaultStorageAdapter } from "@/lib/vault-storage";
import {
  VAULT_FOLDERS,
  type EncryptedEnvelope,
  type VaultFolder,
  type VaultItem,
  type VaultItemInput,
  type VaultItemSortMode,
  type VaultMode,
  type VaultStorageRuntime,
} from "@/types/vault";

const CLIPBOARD_CLEAR_SECONDS = 30;
const INACTIVITY_LOCK_MS = 5 * 60 * 1000;
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_CVAULT_BYTES = 10 * 1024 * 1024;
const MIN_MASTER_PASSWORD_LENGTH = 8;
const BACKUP_REMINDER_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Only a non-sensitive "last .cvault export" timestamp is stored here; never secrets or vault data. */
const LAST_EXPORT_STORAGE_KEY = "cipher-vault:last-cvault-export-at";

type FolderFilter = "all" | VaultFolder;
type BusyAction = null | "csv" | "refresh" | "save" | "delete" | "password" | "cvault" | "export" | "rotate";
type ItemModalState = { mode: "create"; quick?: boolean } | { mode: "edit"; item: VaultItem };
type CvaultStrategy = "merge" | "replace";

interface VaultWorkbenchProps {
  mode: VaultMode;
  runtime: VaultStorageRuntime;
  storage: VaultStorageAdapter | null;
  token: string;
  masterPassword: string;
  items: VaultItem[];
  envelope: EncryptedEnvelope;
  onSessionChange: (items: VaultItem[], envelope: EncryptedEnvelope) => void;
  onMasterPasswordChange: (newMasterPassword: string, envelope: EncryptedEnvelope) => void;
  onLock: (reason?: string) => void;
}

const RUNTIME_LABELS: Record<VaultStorageRuntime, string> = {
  electron: "Electron 本地文件",
  capacitor: "Android 本地文件",
  "web-local": "本地离线库",
  "web-server": "私有服务端",
};

const toolbarButtonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-xs font-medium text-slate-300 transition hover:border-white/20 hover:bg-white/[0.07] disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm";
const primaryToolbarButtonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2.5 text-xs font-medium text-emerald-100 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm";
const quickToolbarButtonClass =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2.5 text-xs font-medium text-amber-100 transition hover:bg-amber-400/20 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm";
const cardActionClass =
  "rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-40";
const cardActionPrimaryClass =
  "rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-40";
const cardActionDangerClass =
  "rounded-lg border border-rose-400/20 bg-rose-500/5 px-2.5 py-1.5 text-xs text-rose-200 transition hover:bg-rose-500/15 disabled:cursor-not-allowed disabled:opacity-40";

function readLastExportAt(): string | null {
  try {
    const value = window.localStorage.getItem(LAST_EXPORT_STORAGE_KEY);
    if (!value) return null;
    return Number.isFinite(Date.parse(value)) ? value : null;
  } catch {
    return null;
  }
}

function writeLastExportAt(isoTimestamp: string): void {
  try {
    window.localStorage.setItem(LAST_EXPORT_STORAGE_KEY, isoTimestamp);
  } catch {
    // Storage may be unavailable (private mode / quota); the reminder simply stays visible.
  }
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
    return "解密失败：主密码错误或密文已被篡改。";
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

function EyeIcon({ visible }: { visible: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
      <path
        d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="12" r="2.7" stroke="currentColor" strokeWidth="1.7" />
      {visible ? <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /> : null}
    </svg>
  );
}

function StarIcon({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
      <path
        d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.2-4.1 5.8-.8L12 3.6z"
        fill={filled ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  );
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
      className={`h-8 shrink-0 rounded-lg border px-2.5 text-xs transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 ${
        copied
          ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200"
          : "border-white/10 bg-white/[0.03] text-slate-300 hover:border-emerald-400/40 hover:bg-emerald-400/10 hover:text-emerald-200"
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {copied ? "已复制" : "复制"}
    </button>
  );
}

function RevealButton({
  visible,
  label,
  onClick,
  disabled,
}: {
  visible: boolean;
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
      title={visible ? "隐藏明文" : "显示明文"}
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-40"
    >
      <EyeIcon visible={visible} />
    </button>
  );
}

function ModalShell({
  title,
  subtitle,
  onClose,
  closeDisabled,
  children,
}: {
  title: string;
  subtitle: string;
  onClose: () => void;
  closeDisabled: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-[94dvh] w-full overflow-y-auto rounded-t-3xl border border-white/10 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl shadow-black/60 sm:max-w-md sm:rounded-3xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-50">{title}</h2>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={closeDisabled}
            aria-label="关闭弹窗"
            className="rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function ChangePasswordDialog({
  submitting,
  onCancel,
  onSubmit,
}: {
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (newPassword: string) => Promise<void>;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (newPassword.length < MIN_MASTER_PASSWORD_LENGTH) {
      setError(`新主密码至少需要 ${MIN_MASTER_PASSWORD_LENGTH} 位。`);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("两次输入的新主密码不一致。");
      return;
    }
    try {
      await onSubmit(newPassword);
    } catch (submitError) {
      setError(describeError(submitError));
    }
  }

  const inputClass =
    "w-full rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-3 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 disabled:opacity-60 sm:text-sm";

  return (
    <ModalShell
      title="修改主密码"
      subtitle="验证后将用新主密码与全新随机 salt / IV 重新加密全部条目，旧主密码立即失效。"
      onClose={onCancel}
      closeDisabled={submitting}
    >
      <form className="mt-5 space-y-4" onSubmit={handleSubmit} autoComplete="off" noValidate>
        <div>
          <label htmlFor="new-master-password" className="mb-1.5 block text-xs font-medium text-slate-400">
            新主密码
          </label>
          <div className="flex items-center gap-2">
            <input
              id="new-master-password"
              type={showPassword ? "text" : "password"}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder={`设定至少 ${MIN_MASTER_PASSWORD_LENGTH} 位新主密码`}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={submitting}
              className={inputClass}
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              disabled={submitting}
              aria-label={showPassword ? "隐藏新主密码明文" : "显示新主密码明文"}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
            >
              <EyeIcon visible={showPassword} />
            </button>
          </div>
        </div>
        <div>
          <label htmlFor="confirm-new-master-password" className="mb-1.5 block text-xs font-medium text-slate-400">
            确认新主密码
          </label>
          <input
            id="confirm-new-master-password"
            type={showPassword ? "text" : "password"}
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="请再次输入新主密码"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={submitting}
            className={inputClass}
          />
        </div>

        <div className="rounded-xl border border-amber-400/25 bg-amber-400/10 px-4 py-3 text-xs leading-relaxed text-amber-100">
          修改后其他设备上的旧密码将无法解密最新密文；如使用私有服务端，其他设备需重新拉取并用新主密码解锁。
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
          >
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="rounded-xl border border-white/10 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? "正在重新加密保存…" : "确认修改主密码"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

function RotatePasswordDialog({
  item,
  submitting,
  onCancel,
  onSubmit,
}: {
  item: VaultItem;
  submitting: boolean;
  onCancel: () => void;
  onSubmit: (newPassword: string) => Promise<void>;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  function handleGenerate() {
    try {
      setNewPassword(generateStrongPassword({ length: 20 }));
      setShowPassword(true);
      setError(null);
    } catch (generateError) {
      setError(generateError instanceof Error ? generateError.message : "生成强密码失败。");
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    if (!newPassword) {
      setError("请输入新密码，或点击生成强密码。");
      return;
    }
    if (newPassword === item.password) {
      setError("新密码不能与当前密码相同。");
      return;
    }
    try {
      await onSubmit(newPassword);
    } catch (submitError) {
      setError(describeError(submitError));
    }
  }

  const strength = newPassword ? evaluatePasswordStrength(newPassword) : null;
  const inputClass =
    "w-full rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-3 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 disabled:opacity-60 sm:text-sm";

  return (
    <ModalShell
      title="一键换密"
      subtitle={`为「${item.name || "未命名条目"}」设置新密码；当前密码会自动保留到历史密码（最多 5 条），并整库重新加密保存。`}
      onClose={onCancel}
      closeDisabled={submitting}
    >
      <form className="mt-5 space-y-4" onSubmit={handleSubmit} autoComplete="off" noValidate>
        <div>
          <label htmlFor="rotate-password" className="mb-1.5 block text-xs font-medium text-slate-400">
            新密码
          </label>
          <div className="flex items-center gap-2">
            <input
              id="rotate-password"
              type={showPassword ? "text" : "password"}
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              placeholder="输入新密码或一键生成 20 位强密码"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={submitting}
              className={`${inputClass} font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              disabled={submitting}
              aria-label={showPassword ? "隐藏新密码明文" : "显示新密码明文"}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
            >
              <EyeIcon visible={showPassword} />
            </button>
          </div>
          {strength ? <PasswordStrengthMeter evaluation={strength} /> : null}
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={submitting}
              className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
            >
              生成 20 位强密码
            </button>
            <span className="text-[11px] text-slate-600">旧密码会自动进入历史密码，可在卡片中查看或复制</span>
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
          >
            {error}
          </div>
        ) : null}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            className="rounded-xl border border-white/10 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            disabled={submitting}
            className="rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {submitting ? "正在重新加密保存…" : "确认更换密码"}
          </button>
        </div>
      </form>
    </ModalShell>
  );
}

export function VaultWorkbench({
  mode,
  runtime,
  storage,
  token,
  masterPassword,
  items,
  envelope,
  onSessionChange,
  onMasterPasswordChange,
  onLock,
}: VaultWorkbenchProps) {
  const [query, setQuery] = useState("");
  const [activeFolder, setActiveFolder] = useState<FolderFilter>("all");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [sortMode, setSortMode] = useState<VaultItemSortMode>("updatedAt");
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [clipboardCountdown, setClipboardCountdown] = useState<number | null>(null);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [itemModal, setItemModal] = useState<ItemModalState | null>(null);
  const [itemModalError, setItemModalError] = useState<string | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  const [rotateItem, setRotateItem] = useState<VaultItem | null>(null);
  const [pendingCvault, setPendingCvault] = useState<PendingCvault | null>(null);
  const [lastExportAt, setLastExportAt] = useState<string | null>(null);
  const [backupReferenceTime, setBackupReferenceTime] = useState(0);
  const [backupStatusLoaded, setBackupStatusLoaded] = useState(false);
  const [backupBannerDismissed, setBackupBannerDismissed] = useState(false);

  const csvInputRef = useRef<HTMLInputElement | null>(null);
  const cvaultInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const copiedValueRef = useRef<string | null>(null);
  const copiedKeyTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const isBusy = busyAction !== null;

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const clearRevealedForItem = useCallback((itemId: string) => {
    const prefix = `${itemId}:`;
    setRevealed((previous) => {
      const next: Record<string, boolean> = {};
      for (const [key, value] of Object.entries(previous)) {
        if (!key.startsWith(prefix)) next[key] = value;
      }
      return next;
    });
  }, []);

  const toggleReveal = useCallback((key: string) => {
    setRevealed((previous) => ({ ...previous, [key]: !previous[key] }));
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

  // Load the last .cvault export timestamp (non-sensitive metadata only).
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => readLastExportAt())
      .then((stored) => {
        if (cancelled) return;
        setLastExportAt(stored);
        setBackupReferenceTime(Date.now());
        setBackupStatusLoaded(true);
      })
      .catch(() => {
        if (!cancelled) {
          setBackupReferenceTime(Date.now());
          setBackupStatusLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keyboard shortcut: "/" focuses the live search box when no modal is open.
  useEffect(() => {
    const handleGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (itemModal || passwordDialogOpen || pendingCvault || rotateItem) return;
      const target = event.target as HTMLElement | null;
      if (target) {
        const tagName = target.tagName.toLowerCase();
        if (tagName === "input" || tagName === "textarea" || tagName === "select" || target.isContentEditable) return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [itemModal, passwordDialogOpen, pendingCvault, rotateItem]);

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

  const favoriteCount = useMemo(() => items.filter((item) => item.favorite).length, [items]);

  const filteredItems = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matched = items.filter((item) => {
      if (favoritesOnly && !item.favorite) return false;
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
    return sortVaultItems(matched, sortMode);
  }, [items, activeFolder, query, favoritesOnly, sortMode]);

  const groupedItems = useMemo(() => {
    return VAULT_FOLDERS.map((folder) => ({
      folder,
      entries: filteredItems.filter((item) => item.folder === folder),
    })).filter((group) => group.entries.length > 0 || activeFolder === group.folder);
  }, [filteredItems, activeFolder]);

  const lastExportTime = lastExportAt ? Date.parse(lastExportAt) : Number.NaN;
  const backupReminderDue =
    backupStatusLoaded &&
    !backupBannerDismissed &&
    (!Number.isFinite(lastExportTime) || backupReferenceTime - lastExportTime > BACKUP_REMINDER_AGE_MS);

  /**
   * Encrypt the whole next item list with the current (or new) master password,
   * generating a fresh random salt + IV every time, then persist it to the
   * cross-platform encrypted adapter (Electron / Capacitor / IndexedDB) or the
   * private server with optimistic locking.
   */
  async function saveVaultItems(
    nextItems: VaultItem[],
    options?: { newMasterPassword?: string },
  ): Promise<{ items: VaultItem[]; envelope: EncryptedEnvelope }> {
    const password = options?.newMasterPassword ?? masterPassword;
    const draft = await encryptVault(nextItems, password, envelope.revision + 1);
    if (mode === "local") {
      if (!storage) throw new Error("本地保险库存储适配器不可用，请重新解锁。");
      await storage.save(draft);
      return { items: nextItems, envelope: draft };
    }
    const saved = await saveVault(token, envelope.revision, draft);
    return {
      items: nextItems,
      envelope: { ...draft, revision: saved.revision, updatedAt: saved.updatedAt },
    };
  }

  function recordPersistError(persistError: unknown): string {
    if (persistError instanceof VaultApiError && persistError.status === 409) {
      setConflict(true);
    }
    return describeError(persistError);
  }

  async function handleCsvSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || isBusy) return;

    setError(null);
    setConflict(false);
    if (file.size > MAX_CSV_BYTES) {
      setError("CSV 文件超过 5MB 上限，请拆分后再导入。");
      return;
    }

    setBusyAction("csv");
    try {
      const buffer = await file.arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      const imported = parseBitwardenCsv(text);
      if (imported.length === 0) {
        throw new TypeError("CSV 中没有可导入的条目。");
      }
      const merged = [...items, ...imported];
      const result = await saveVaultItems(merged);
      onSessionChange(result.items, result.envelope);
      showToast(`已导入 ${imported.length} 条记录，并完成整库加密保存。`);
    } catch (importError) {
      setError(recordPersistError(importError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRefreshLatest() {
    if (isBusy || mode !== "server") return;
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
      setRevealed({});
      setConflict(false);
      showToast("已拉取最新密文并在本地重新解密。");
    } catch (refreshError) {
      setError(describeError(refreshError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleItemSubmit(input: VaultItemInput) {
    const currentModal = itemModal;
    if (!currentModal || isBusy) return;
    setItemModalError(null);
    setError(null);
    setBusyAction("save");
    const editingId = currentModal.mode === "edit" ? currentModal.item.id : null;
    try {
      const nextItems = editingId
        ? updateVaultItem(items, editingId, input)
        : [...items, createVaultItem(input)];
      const result = await saveVaultItems(nextItems);
      onSessionChange(result.items, result.envelope);
      if (editingId) {
        clearRevealedForItem(editingId);
        setDeleteConfirmId((current) => (current === editingId ? null : current));
      }
      setItemModal(null);
      showToast(
        editingId
          ? "条目已更新并重新加密保存。"
          : currentModal.mode === "create" && currentModal.quick
            ? "速记密码已创建并加密保存。"
            : "新条目已创建并加密保存。",
      );
    } catch (submitError) {
      setItemModalError(recordPersistError(submitError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmDelete(itemId: string) {
    if (isBusy) return;
    setError(null);
    setBusyAction("delete");
    try {
      const nextItems = deleteVaultItem(items, itemId);
      const result = await saveVaultItems(nextItems);
      onSessionChange(result.items, result.envelope);
      clearRevealedForItem(itemId);
      setDeleteConfirmId(null);
      showToast("条目已删除并重新加密保存。");
    } catch (deleteError) {
      setError(recordPersistError(deleteError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleFavorite(itemId: string) {
    if (isBusy) return;
    setError(null);
    setBusyAction("save");
    try {
      const nextItems = toggleVaultItemFavorite(items, itemId);
      const result = await saveVaultItems(nextItems);
      onSessionChange(result.items, result.envelope);
      const changed = result.items.find((item) => item.id === itemId);
      showToast(changed?.favorite ? "已加星标并置顶。" : "已取消星标。");
    } catch (favoriteError) {
      setError(recordPersistError(favoriteError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCloneItem(item: VaultItem) {
    if (isBusy) return;
    setError(null);
    setBusyAction("save");
    try {
      const copy = cloneVaultItem(item);
      const result = await saveVaultItems([...items, copy]);
      onSessionChange(result.items, result.envelope);
      showToast("已克隆条目并重新加密保存。");
    } catch (cloneError) {
      setError(recordPersistError(cloneError));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRotatePassword(itemId: string, newPassword: string): Promise<void> {
    setError(null);
    setBusyAction("rotate");
    try {
      const nextItems = updateVaultItem(items, itemId, { password: newPassword });
      const result = await saveVaultItems(nextItems);
      onSessionChange(result.items, result.envelope);
      clearRevealedForItem(itemId);
      setRotateItem(null);
      showToast("密码已更换并重新加密保存，旧密码已保留在历史密码中。");
    } catch (rotateError) {
      recordPersistError(rotateError);
      throw rotateError;
    } finally {
      setBusyAction(null);
    }
  }

  function handleOpenWithAccount(item: VaultItem, linkUrl: string) {
    window.open(linkUrl, "_blank", "noopener,noreferrer");
    if (item.username) {
      void handleCopy(item.username, `${item.id}:username`, "用户名");
    } else {
      showToast("已在新窗口打开网址。");
    }
  }

  async function handleChangeMasterPassword(newPassword: string): Promise<void> {
    setError(null);
    setBusyAction("password");
    try {
      const result = await saveVaultItems(items, { newMasterPassword: newPassword });
      onMasterPasswordChange(newPassword, result.envelope);
      setRevealed({});
      setPasswordDialogOpen(false);
      showToast("主密码已更新，全部条目已用新主密码重新加密保存。");
    } catch (changeError) {
      recordPersistError(changeError);
      throw changeError;
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCvaultFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (!file || isBusy) return;
    setError(null);
    if (file.size > MAX_CVAULT_BYTES) {
      setError(".cvault 文件超过 10MB 上限，无法导入。");
      return;
    }
    try {
      const text = await file.text();
      const parsed = parseCvault(text);
      setPendingCvault({ fileName: file.name || "加密备份.cvault", envelope: parsed });
    } catch (parseError) {
      setError(parseError instanceof Error && parseError.message ? parseError.message : "无法读取 .cvault 文件。");
    }
  }

  async function handleWorkbenchCvaultImport(
    importedItems: VaultItem[],
    strategy: CvaultStrategy,
  ): Promise<void> {
    setError(null);
    setBusyAction("cvault");
    try {
      const nextItems = strategy === "merge" ? mergeVaultItems(items, importedItems) : importedItems;
      const result = await saveVaultItems(nextItems);
      onSessionChange(result.items, result.envelope);
      setRevealed({});
      setPendingCvault(null);
      setConflict(false);
      showToast(
        strategy === "merge"
          ? `已按条目 id 合并导入 ${importedItems.length} 条记录并重新加密保存。`
          : `已用 .cvault 全量替换当前库（${importedItems.length} 条）并重新加密保存。`,
      );
    } catch (importError) {
      recordPersistError(importError);
      throw importError;
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportCvault() {
    if (isBusy) return;
    setError(null);
    setBusyAction("export");
    try {
      const result = await exportCvaultBackup(envelope);
      if (result.canceled) {
        showToast("已取消导出。");
        return;
      }
      const exportedAt = new Date().toISOString();
      writeLastExportAt(exportedAt);
      setLastExportAt(exportedAt);
      setBackupReferenceTime(Date.parse(exportedAt));
      showToast(
        result.method === "native-share"
          ? `已生成 ${result.fileName} 并通过系统分享导出。`
          : "已导出 .cvault 离线加密备份（仅含密文与版本/时间戳，不含明文条目）。",
      );
    } catch (exportError) {
      setError(describeError(exportError));
    } finally {
      setBusyAction(null);
    }
  }

  function resetFilters() {
    setQuery("");
    setActiveFolder("all");
    setFavoritesOnly(false);
  }

  const totalItems = items.length;
  const visibleItems = filteredItems.length;
  const effectiveFolder: VaultFolder = activeFolder === "all" ? VAULT_FOLDERS[0] : activeFolder;

  return (
    <div className="flex min-h-screen flex-1 flex-col">
      <header className="sticky top-0 z-20 border-b border-white/10 bg-[#070b14]/85 pt-[env(safe-area-inset-top)] backdrop-blur-xl">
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
                已解锁 · {RUNTIME_LABELS[runtime]} · 版本 {envelope.revision}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => onLock()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-rose-400/25 bg-rose-500/10 px-3 py-2.5 text-xs font-medium text-rose-200 transition hover:bg-rose-500/20 sm:px-3.5 sm:text-sm"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
              <rect x="5" y="11" width="14" height="9" rx="2" stroke="currentColor" strokeWidth="1.8" />
              <path d="M8 11V8a4 4 0 118 0v3" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
            </svg>
            锁定
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 space-y-5 px-4 py-5 sm:px-6 sm:py-6">
        {/* Wildcard accept keeps Android WebView's system picker from hiding custom extensions like .cvault or provider-specific CSV MIME types; both importers validate content strictly. */}
        <input
          ref={csvInputRef}
          type="file"
          accept="*/*"
          className="hidden"
          onChange={handleCsvSelected}
          aria-label="选择 Bitwarden CSV 文件"
        />
        <input
          ref={cvaultInputRef}
          type="file"
          accept="*/*"
          className="hidden"
          onChange={handleCvaultFileSelected}
          aria-label="选择 .cvault 加密备份文件"
        />

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setItemModalError(null);
              setDeleteConfirmId(null);
              setRotateItem(null);
              setItemModal({ mode: "create", quick: true });
            }}
            disabled={isBusy}
            className={quickToolbarButtonClass}
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
              <path
                d="M13 3L5 13.5h6L10 21l9-11.5h-6.2L13 3z"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            速记密码
          </button>
          <button
            type="button"
            onClick={() => {
              setItemModalError(null);
              setDeleteConfirmId(null);
              setRotateItem(null);
              setItemModal({ mode: "create" });
            }}
            disabled={isBusy}
            className={primaryToolbarButtonClass}
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
              <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
            </svg>
            新建条目
          </button>
          <button
            type="button"
            onClick={() => csvInputRef.current?.click()}
            disabled={isBusy}
            className={toolbarButtonClass}
          >
            {busyAction === "csv" ? "导入中…" : "导入 CSV"}
          </button>
          <button
            type="button"
            onClick={() => cvaultInputRef.current?.click()}
            disabled={isBusy}
            className={toolbarButtonClass}
          >
            {busyAction === "cvault" ? "导入中…" : "导入 .cvault"}
          </button>
          <button
            type="button"
            onClick={() => void handleExportCvault()}
            disabled={isBusy}
            className={toolbarButtonClass}
          >
            {busyAction === "export" ? "导出中…" : "导出 .cvault"}
          </button>
          <button
            type="button"
            onClick={() => setPasswordDialogOpen(true)}
            disabled={isBusy}
            className={toolbarButtonClass}
          >
            修改主密码
          </button>
        </div>

        {backupReminderDue ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3.5 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">
                {lastExportAt ? "距离上次导出 .cvault 备份已超过 7 天" : "尚未导出过 .cvault 离线备份"}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-amber-200/80">
                {lastExportAt
                  ? `上次导出：${formatUpdatedAt(lastExportAt)}。建议更新一份离线密文备份。`
                  : "建议立即导出 .cvault 密文备份并保存到安全位置，以防设备丢失或浏览器数据被清理。"}
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportCvault()}
                disabled={isBusy}
                className="rounded-xl border border-amber-300/40 bg-amber-300/15 px-3.5 py-2 text-xs font-medium text-amber-100 transition hover:bg-amber-300/25 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
              >
                {busyAction === "export" ? "导出中…" : "立即导出 .cvault"}
              </button>
              <button
                type="button"
                onClick={() => setBackupBannerDismissed(true)}
                className="rounded-xl border border-white/10 px-3 py-2 text-xs text-amber-100/80 transition hover:bg-white/5"
              >
                稍后提醒
              </button>
            </div>
          </div>
        ) : null}

        {conflict ? (
          <div className="flex flex-col gap-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3.5 text-sm text-amber-100 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium">云端密文已被其他设备更新，本次操作未覆盖云端数据。</p>
              <p className="mt-0.5 text-xs text-amber-200/80">请先拉取最新密文并在本地重新解密，再重新执行本次修改。</p>
            </div>
            {mode === "server" ? (
              <button
                type="button"
                onClick={handleRefreshLatest}
                disabled={isBusy}
                className="shrink-0 self-start rounded-xl border border-amber-300/40 bg-amber-300/15 px-3.5 py-2 text-xs font-medium text-amber-100 transition hover:bg-amber-300/25 disabled:cursor-not-allowed disabled:opacity-50 sm:self-auto sm:text-sm"
              >
                {busyAction === "refresh" ? "拉取中…" : "拉取最新版本"}
              </button>
            ) : null}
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

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative w-full md:max-w-xl">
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
              ref={searchInputRef}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query) {
                  event.preventDefault();
                  setQuery("");
                }
              }}
              placeholder="实时模糊检索：名称、网址、账号、隐藏字段、备注…"
              aria-label="检索密码条目"
              className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-10 pr-20 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 sm:text-sm"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-slate-400 transition hover:border-white/20 hover:text-slate-200"
              >
                清空 ✕
              </button>
            ) : (
              <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-slate-500 sm:block">
                /
              </kbd>
            )}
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

        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div
            className="-mx-1 flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 pb-1"
            role="tablist"
            aria-label="分类筛选"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeFolder === "all"}
              onClick={() => setActiveFolder("all")}
              className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-medium transition sm:px-3.5 sm:text-sm ${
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
                className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-medium transition sm:px-3.5 sm:text-sm ${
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

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setFavoritesOnly((value) => !value)}
              aria-pressed={favoritesOnly}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-medium transition sm:text-sm ${
                favoritesOnly
                  ? "border-amber-400/50 bg-amber-400/15 text-amber-200"
                  : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-amber-400/30 hover:text-amber-200"
              }`}
            >
              <StarIcon filled={favoritesOnly} />
              仅看收藏 ({favoriteCount})
            </button>
            <label htmlFor="vault-sort" className="ml-1 text-xs text-slate-500">
              排序
            </label>
            <select
              id="vault-sort"
              value={sortMode}
              onChange={(event) => setSortMode(event.target.value as VaultItemSortMode)}
              className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-200 outline-none transition focus:border-emerald-400/50 sm:text-sm"
            >
              <option value="updatedAt" className="bg-slate-900">
                最近更新
              </option>
              <option value="name" className="bg-slate-900">
                按名称
              </option>
            </select>
          </div>
        </div>

        {totalItems === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-12 text-center sm:py-16">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-400/25 bg-emerald-400/10 text-emerald-300">
              <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7" aria-hidden="true">
                <path
                  d="M12 5v14M5 12h14"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <h2 className="mt-4 text-lg font-semibold text-slate-100">保险库还是空的</h2>
            <p className="mt-1.5 max-w-md text-sm leading-relaxed text-slate-400">
              可以直接新建第一条密码、用速记模式快速记录，或导入 Bitwarden 11 列标准 CSV / .cvault 加密备份。所有内容会在本地整库加密后保存。
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setItemModalError(null);
                  setItemModal({ mode: "create" });
                }}
                disabled={isBusy}
                className="rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:opacity-50"
              >
                新建第一条密码
              </button>
              <button
                type="button"
                onClick={() => {
                  setItemModalError(null);
                  setItemModal({ mode: "create", quick: true });
                }}
                disabled={isBusy}
                className={quickToolbarButtonClass}
              >
                速记密码
              </button>
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                disabled={isBusy}
                className={toolbarButtonClass}
              >
                {busyAction === "csv" ? "正在加密保存…" : "导入 CSV"}
              </button>
            </div>
          </div>
        ) : visibleItems === 0 ? (
          <div className="rounded-3xl border border-dashed border-white/15 bg-white/[0.02] px-6 py-14 text-center">
            <p className="text-sm text-slate-300">
              {favoritesOnly ? "当前筛选下没有收藏的条目" : "没有匹配的条目"}
            </p>
            <p className="mt-1 text-xs text-slate-500">试试更换关键词，或调整分类 / 收藏筛选。</p>
            <button
              type="button"
              onClick={resetFilters}
              className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-2 text-xs text-slate-300 transition hover:border-white/20 hover:text-slate-100"
            >
              清空筛选条件
            </button>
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
                    const passwordKey = `${item.id}:password`;
                    const passwordVisible = Boolean(revealed[passwordKey]);
                    return (
                      <article
                        key={item.id}
                        className={`flex flex-col gap-3 rounded-2xl border p-4 shadow-sm transition sm:p-5 ${
                          item.favorite
                            ? "border-amber-400/25 bg-amber-400/[0.04] hover:border-amber-400/40"
                            : "border-white/10 bg-white/[0.03] hover:border-emerald-400/25 hover:bg-white/[0.045]"
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            onClick={() => void handleToggleFavorite(item.id)}
                            disabled={isBusy}
                            aria-pressed={Boolean(item.favorite)}
                            aria-label={
                              item.favorite
                                ? `取消 ${item.name || "条目"} 的星标`
                                : `为 ${item.name || "条目"} 加星标置顶`
                            }
                            title={item.favorite ? "取消星标" : "星标置顶"}
                            className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition disabled:cursor-not-allowed disabled:opacity-40 ${
                              item.favorite
                                ? "border-amber-400/50 bg-amber-400/15 text-amber-300"
                                : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-amber-400/40 hover:text-amber-200"
                            }`}
                          >
                            <StarIcon filled={Boolean(item.favorite)} />
                          </button>
                          <div className="min-w-0">
                            <h3 className="break-words text-base font-semibold leading-snug text-slate-50">
                              {item.name || "未命名条目"}
                            </h3>
                            {updatedLabel ? (
                              <time dateTime={item.updatedAt} className="mt-0.5 block text-[11px] text-slate-500">
                                更新于 {updatedLabel}
                              </time>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {linkUrl ? (
                            <button
                              type="button"
                              onClick={() => handleOpenWithAccount(item, linkUrl)}
                              disabled={isBusy}
                              className={cardActionPrimaryClass}
                            >
                              {item.username ? "复制账号并打开" : "打开网址"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => void handleCloneItem(item)}
                            disabled={isBusy}
                            className={cardActionClass}
                          >
                            克隆
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteConfirmId(null);
                              setRotateItem(item);
                            }}
                            disabled={isBusy}
                            className={cardActionClass}
                          >
                            换密
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setItemModalError(null);
                              setDeleteConfirmId(null);
                              setRotateItem(null);
                              setItemModal({ mode: "edit", item });
                            }}
                            disabled={isBusy}
                            className={cardActionClass}
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteConfirmId((current) => (current === item.id ? null : item.id))
                            }
                            disabled={isBusy}
                            className={cardActionDangerClass}
                          >
                            删除
                          </button>
                        </div>

                        {deleteConfirmId === item.id ? (
                          <div className="flex flex-col gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-100 sm:flex-row sm:items-center sm:justify-between">
                            <span className="leading-relaxed">
                              确认删除「{item.name || "未命名条目"}」？删除后会立即重新加密保存。
                            </span>
                            <div className="flex shrink-0 gap-2">
                              <button
                                type="button"
                                onClick={() => setDeleteConfirmId(null)}
                                disabled={isBusy}
                                className="rounded-lg border border-white/15 px-3 py-1.5 text-slate-200 transition hover:bg-white/5 disabled:opacity-50"
                              >
                                取消
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleConfirmDelete(item.id)}
                                disabled={isBusy}
                                className="rounded-lg bg-rose-500 px-3 py-1.5 font-medium text-white transition hover:bg-rose-400 disabled:opacity-50"
                              >
                                {busyAction === "delete" ? "删除中…" : "确认删除"}
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <dl className="space-y-2 text-sm">
                          <div className="flex items-center gap-2">
                            <dt className="w-14 shrink-0 text-xs text-slate-500 sm:w-16">用户名</dt>
                            <dd className="flex min-w-0 flex-1 items-center gap-1.5">
                              <span
                                className="min-w-0 flex-1 truncate font-mono text-[13px] text-slate-200"
                                title={item.username || undefined}
                              >
                                {item.username || <span className="text-slate-600">—</span>}
                              </span>
                              <CopyButton
                                copied={copiedKey === `${item.id}:username`}
                                label={`复制 ${item.name || "条目"} 的用户名`}
                                onClick={() => void handleCopy(item.username, `${item.id}:username`, "用户名")}
                                disabled={!item.username}
                              />
                            </dd>
                          </div>

                          <div className="flex items-center gap-2">
                            <dt className="w-14 shrink-0 text-xs text-slate-500 sm:w-16">密码</dt>
                            <dd className="flex min-w-0 flex-1 items-center gap-1.5">
                              {item.password ? (
                                <span
                                  className={`min-w-0 flex-1 font-mono text-[13px] text-slate-200 ${
                                    passwordVisible ? "break-all" : "truncate tracking-[0.2em] text-slate-300"
                                  }`}
                                >
                                  {passwordVisible ? item.password : "••••••••••••"}
                                </span>
                              ) : (
                                <span className="min-w-0 flex-1 font-mono text-[13px] text-slate-600">—</span>
                              )}
                              <RevealButton
                                visible={passwordVisible}
                                label={
                                  passwordVisible
                                    ? `隐藏 ${item.name || "条目"} 的密码明文`
                                    : `显示 ${item.name || "条目"} 的密码明文`
                                }
                                onClick={() => toggleReveal(passwordKey)}
                                disabled={!item.password}
                              />
                              <CopyButton
                                copied={copiedKey === `${item.id}:password`}
                                label={`复制 ${item.name || "条目"} 的密码`}
                                onClick={() => void handleCopy(item.password, `${item.id}:password`, "密码")}
                                disabled={!item.password}
                              />
                            </dd>
                          </div>

                          {item.uri ? (
                            <div className="flex items-center gap-2">
                              <dt className="w-14 shrink-0 text-xs text-slate-500 sm:w-16">网址</dt>
                              <dd className="flex min-w-0 flex-1 items-center gap-1.5">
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
                                  copied={copiedKey === `${item.id}:uri`}
                                  label={`复制 ${item.name || "条目"} 的网址`}
                                  onClick={() => void handleCopy(item.uri, `${item.id}:uri`, "网址")}
                                />
                              </dd>
                            </div>
                          ) : null}

                          {item.hiddenFields.map((field, fieldIndex) => {
                            const fieldCopyKey = `${item.id}:hidden:${fieldIndex}`;
                            const fieldRevealKey = `${item.id}:field:${fieldIndex}`;
                            const fieldVisible = Boolean(revealed[fieldRevealKey]);
                            return (
                              <div key={fieldCopyKey} className="flex items-center gap-2">
                                <dt className="w-14 shrink-0 truncate text-xs text-slate-500 sm:w-16" title={field.name}>
                                  {field.name || "隐藏字段"}
                                </dt>
                                <dd className="flex min-w-0 flex-1 items-center gap-1.5">
                                  {field.value ? (
                                    <span
                                      className={`min-w-0 flex-1 font-mono text-[13px] text-slate-200 ${
                                        fieldVisible ? "break-all" : "truncate tracking-[0.2em] text-slate-300"
                                      }`}
                                    >
                                      {fieldVisible ? field.value : "••••••••••••"}
                                    </span>
                                  ) : (
                                    <span className="min-w-0 flex-1 font-mono text-[13px] text-slate-600">—</span>
                                  )}
                                  <RevealButton
                                    visible={fieldVisible}
                                    label={
                                      fieldVisible
                                        ? `隐藏 ${item.name || "条目"} 的隐藏字段 ${field.name || fieldIndex + 1} 明文`
                                        : `显示 ${item.name || "条目"} 的隐藏字段 ${field.name || fieldIndex + 1} 明文`
                                    }
                                    onClick={() => toggleReveal(fieldRevealKey)}
                                    disabled={!field.value}
                                  />
                                  <CopyButton
                                    copied={copiedKey === fieldCopyKey}
                                    label={`复制 ${item.name || "条目"} 的隐藏字段 ${field.name || fieldIndex + 1}`}
                                    onClick={() =>
                                      void handleCopy(
                                        field.value,
                                        fieldCopyKey,
                                        `隐藏字段 ${field.name || fieldIndex + 1}`,
                                      )
                                    }
                                    disabled={!field.value}
                                  />
                                </dd>
                              </div>
                            );
                          })}
                        </dl>

                        {item.passwordHistory && item.passwordHistory.length > 0 ? (
                          <details className="group rounded-xl border border-white/10 bg-black/20 px-3.5 py-2.5">
                            <summary className="cursor-pointer select-none text-xs font-medium text-slate-400 transition hover:text-slate-200">
                              历史密码（{item.passwordHistory.length}）
                            </summary>
                            <ul className="mt-2 space-y-2">
                              {item.passwordHistory.map((entry, historyIndex) => {
                                const historyKey = `${item.id}:history:${historyIndex}`;
                                const historyVisible = Boolean(revealed[historyKey]);
                                return (
                                  <li key={historyKey} className="flex items-center gap-1.5">
                                    <span className="w-28 shrink-0 text-[11px] text-slate-500">
                                      {formatUpdatedAt(entry.changedAt)}
                                    </span>
                                    <span
                                      className={`min-w-0 flex-1 font-mono text-[13px] text-slate-200 ${
                                        historyVisible ? "break-all" : "truncate tracking-[0.2em] text-slate-300"
                                      }`}
                                    >
                                      {historyVisible ? entry.password : "••••••••••••"}
                                    </span>
                                    <RevealButton
                                      visible={historyVisible}
                                      label={
                                        historyVisible
                                          ? `隐藏 ${item.name || "条目"} 的第 ${historyIndex + 1} 条历史密码`
                                          : `显示 ${item.name || "条目"} 的第 ${historyIndex + 1} 条历史密码`
                                      }
                                      onClick={() => toggleReveal(historyKey)}
                                    />
                                    <CopyButton
                                      copied={copiedKey === historyKey}
                                      label={`复制 ${item.name || "条目"} 的第 ${historyIndex + 1} 条历史密码`}
                                      onClick={() =>
                                        void handleCopy(entry.password, historyKey, `第 ${historyIndex + 1} 条历史密码`)
                                      }
                                    />
                                  </li>
                                );
                              })}
                            </ul>
                          </details>
                        ) : null}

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

      <footer className="border-t border-white/5 px-4 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-center text-[11px] leading-relaxed text-slate-600">
        主密码仅保存在当前页面内存中 · 5 分钟无操作自动锁定 · 剪贴板内容 30 秒后自动清空 · 按 / 快速搜索 ·{" "}
        {mode === "local" ? "密文仅存于本机离线库" : "密文存于私有服务端"}
      </footer>

      {toast ? (
        <div
          role="status"
          className="fixed bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-1/2 z-30 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-xl border border-emerald-400/30 bg-slate-900/95 px-4 py-2.5 text-center text-sm text-emerald-100 shadow-xl shadow-black/40 backdrop-blur"
        >
          {toast}
        </div>
      ) : null}

      {itemModal ? (
        itemModal.mode === "create" && itemModal.quick ? (
          <QuickCaptureModal
            defaultFolder={effectiveFolder}
            submitting={busyAction === "save"}
            serverError={itemModalError}
            onCancel={() => {
              if (!isBusy) {
                setItemModal(null);
                setItemModalError(null);
              }
            }}
            onSubmit={(input) => void handleItemSubmit(input)}
          />
        ) : (
          <VaultItemModal
            mode={itemModal.mode}
            initialItem={itemModal.mode === "edit" ? itemModal.item : undefined}
            submitting={busyAction === "save"}
            serverError={itemModalError}
            onCancel={() => {
              if (!isBusy) {
                setItemModal(null);
                setItemModalError(null);
              }
            }}
            onSubmit={(input) => void handleItemSubmit(input)}
          />
        )
      ) : null}

      {passwordDialogOpen ? (
        <ChangePasswordDialog
          submitting={busyAction === "password"}
          onCancel={() => {
            if (!isBusy) setPasswordDialogOpen(false);
          }}
          onSubmit={handleChangeMasterPassword}
        />
      ) : null}

      {rotateItem ? (
        <RotatePasswordDialog
          item={rotateItem}
          submitting={busyAction === "rotate"}
          onCancel={() => {
            if (!isBusy) setRotateItem(null);
          }}
          onSubmit={(newPassword) => handleRotatePassword(rotateItem.id, newPassword)}
        />
      ) : null}

      {pendingCvault ? (
        <CvaultImportDialog
          pending={pendingCvault}
          purpose="workbench"
          notice="校验通过后可按条目 id 合并或全量替换，并用当前主密码与全新随机 salt / IV 重新加密保存。"
          onCancel={() => {
            if (!isBusy) setPendingCvault(null);
          }}
          onWorkbenchImport={handleWorkbenchCvaultImport}
        />
      ) : null}
    </div>
  );
}
