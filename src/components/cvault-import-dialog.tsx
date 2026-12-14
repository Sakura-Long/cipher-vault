"use client";

import { useEffect, useState, type FormEvent } from "react";
import { VaultDecryptionError, decryptVault } from "@/lib/crypto";
import type { EncryptedEnvelope, VaultItem } from "@/types/vault";

export interface PendingCvault {
  fileName: string;
  envelope: EncryptedEnvelope;
}

interface CvaultImportDialogProps {
  pending: PendingCvault;
  purpose: "unlock" | "workbench";
  notice?: string | null;
  onCancel: () => void;
  onUnlockImport?: (items: VaultItem[], importPassword: string, envelope: EncryptedEnvelope) => Promise<void>;
  onWorkbenchImport?: (items: VaultItem[], strategy: "merge" | "replace") => Promise<void>;
}

function describeImportError(error: unknown): string {
  if (error instanceof VaultDecryptionError) {
    return "私人密码错误，或该 .cvault 密文已被篡改；已拒绝导入，当前保险库未做任何修改。";
  }
  if (error instanceof Error && error.message) return error.message;
  return "导入失败，请稍后重试。";
}

function Spinner() {
  return (
    <span
      className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-950/30 border-t-slate-950"
      aria-hidden="true"
    />
  );
}

export function CvaultImportDialog({
  pending,
  purpose,
  notice,
  onCancel,
  onUnlockImport,
  onWorkbenchImport,
}: CvaultImportDialogProps) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [decryptedItems, setDecryptedItems] = useState<VaultItem[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [busy, onCancel]);

  async function handleVerify(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (!password) {
      setError("请输入该 .cvault 的私人密码。");
      return;
    }

    setBusy(true);
    try {
      const items = await decryptVault(pending.envelope, password);
      if (purpose === "unlock") {
        if (!onUnlockImport) throw new Error("导入流程不可用。");
        await onUnlockImport(items, password, pending.envelope);
      } else {
        setDecryptedItems(items);
        setPassword("");
        setShowPassword(false);
      }
    } catch (verifyError) {
      setError(describeImportError(verifyError));
    } finally {
      setBusy(false);
    }
  }

  async function handleChooseStrategy(strategy: "merge" | "replace") {
    if (busy || !decryptedItems || !onWorkbenchImport) return;
    setError(null);
    setBusy(true);
    try {
      await onWorkbenchImport(decryptedItems, strategy);
    } catch (importError) {
      setError(describeImportError(importError));
    } finally {
      setBusy(false);
    }
  }

  const updatedLabel = (() => {
    const date = new Date(pending.envelope.updatedAt);
    return Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit" });
  })();

  const selectingStrategy = purpose === "workbench" && decryptedItems !== null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cvault-import-title"
        className="max-h-[94dvh] w-full overflow-y-auto rounded-t-3xl border border-white/10 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl shadow-black/60 sm:max-w-md sm:rounded-3xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="cvault-import-title" className="text-base font-semibold text-slate-50">
              {selectingStrategy ? "选择 .cvault 导入方式" : "校验 .cvault 私人密码"}
            </h2>
            <p className="mt-1 break-all text-xs text-slate-500">
              {pending.fileName} · 密文版本 {pending.envelope.revision}
              {updatedLabel ? ` · ${updatedLabel}` : ""}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            aria-label="关闭导入弹窗"
            className="rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        {notice ? (
          <div
            role="status"
            className="mt-4 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs leading-relaxed text-amber-100"
          >
            {notice}
          </div>
        ) : null}

        {error ? (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
          >
            {error}
          </div>
        ) : null}

        {!selectingStrategy ? (
          <form className="mt-5 space-y-4" onSubmit={handleVerify} autoComplete="off">
            <div className="rounded-xl border border-white/10 bg-black/25 px-4 py-3 text-xs leading-relaxed text-slate-400">
              导入前必须输入生成该 <code className="rounded bg-white/10 px-1 py-0.5 font-mono">.cvault</code>{" "}
              时的私人密码（主密码），在本地完成 AES-GCM 解密校验。密码错误或密文被篡改将拒绝导入，不会修改当前保险库。
            </div>

            <div>
              <label htmlFor="cvault-import-password" className="mb-1.5 block text-xs font-medium text-slate-400">
                该 .cvault 的私人密码
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="cvault-import-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="必填 · 输入备份对应的主密码"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  disabled={busy}
                  className="w-full rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-3 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 disabled:opacity-60 sm:text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  disabled={busy}
                  className="h-12 shrink-0 rounded-xl border border-white/10 bg-white/[0.03] px-3 text-xs text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
                >
                  {showPassword ? "隐藏" : "显示"}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onCancel}
                disabled={busy}
                className="rounded-xl border border-white/10 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-5 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {busy ? <Spinner /> : null}
                {busy ? "正在校验解密…" : "校验并解密"}
              </button>
            </div>
          </form>
        ) : (
          <div className="mt-5 space-y-3">
            <div className="rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm text-emerald-100">
              私人密码校验通过，共解密出 <strong>{decryptedItems.length}</strong> 条记录。请选择导入方式，条目将用当前主密码与全新随机 salt / IV 重新加密保存：
            </div>

            <button
              type="button"
              onClick={() => void handleChooseStrategy("merge")}
              disabled={busy}
              className="w-full rounded-2xl border border-emerald-400/30 bg-emerald-400/10 px-4 py-3.5 text-left transition hover:bg-emerald-400/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="block text-sm font-semibold text-emerald-100">按条目 id 合并（推荐）</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-emerald-200/80">
                相同 id 取 updatedAt 较新者；保留当前库独有条目，追加备份中的新条目。
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleChooseStrategy("replace")}
              disabled={busy}
              className="w-full rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3.5 text-left transition hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="block text-sm font-semibold text-rose-100">全量替换当前库</span>
              <span className="mt-0.5 block text-xs leading-relaxed text-rose-200/80">
                用备份中的 {decryptedItems.length} 条记录替换当前库全部内容，当前库独有条目将丢失。
              </span>
            </button>

            {busy ? (
              <p className="text-center text-xs text-slate-400">正在用当前主密码重新加密保存…</p>
            ) : null}

            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onCancel}
                disabled={busy}
                className="rounded-xl border border-white/10 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
              >
                取消
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
