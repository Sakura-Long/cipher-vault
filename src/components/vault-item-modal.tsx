"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { generateStrongPassword } from "@/lib/vault-ops";
import {
  VAULT_FOLDERS,
  type HiddenField,
  type VaultFolder,
  type VaultItem,
  type VaultItemInput,
} from "@/types/vault";

interface HiddenRow {
  key: string;
  name: string;
  value: string;
  revealed: boolean;
}

interface VaultItemModalProps {
  mode: "create" | "edit";
  initialItem?: VaultItem;
  submitting: boolean;
  serverError: string | null;
  onCancel: () => void;
  onSubmit: (input: VaultItemInput) => void;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-2.5 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 disabled:opacity-60 sm:text-sm";

const PASSWORD_LENGTHS = [12, 16, 20, 24, 32] as const;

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
      {visible ? (
        <path d="M4 4l16 16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}

export function VaultItemModal({
  mode,
  initialItem,
  submitting,
  serverError,
  onCancel,
  onSubmit,
}: VaultItemModalProps) {
  const [folder, setFolder] = useState<VaultFolder>(initialItem?.folder ?? VAULT_FOLDERS[0]);
  const [name, setName] = useState(initialItem?.name ?? "");
  const [uri, setUri] = useState(initialItem?.uri ?? "");
  const [username, setUsername] = useState(initialItem?.username ?? "");
  const [password, setPassword] = useState(initialItem?.password ?? "");
  const [notes, setNotes] = useState(initialItem?.notes ?? "");
  const [showPassword, setShowPassword] = useState(false);
  const [generatorLength, setGeneratorLength] = useState<number>(16);
  const [hiddenRows, setHiddenRows] = useState<HiddenRow[]>(() =>
    (initialItem?.hiddenFields ?? []).map((field, index) => ({
      key: `existing-${index}`,
      name: field.name,
      value: field.value,
      revealed: false,
    })),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const newRowCounter = useRef(0);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  function addHiddenRow() {
    newRowCounter.current += 1;
    const key = `new-${newRowCounter.current}`;
    setHiddenRows((rows) => [...rows, { key, name: "", value: "", revealed: false }]);
  }

  function updateHiddenRow(key: string, patch: Partial<HiddenRow>) {
    setHiddenRows((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function removeHiddenRow(key: string) {
    setHiddenRows((rows) => rows.filter((row) => row.key !== key));
  }

  function handleGeneratePassword() {
    try {
      setPassword(generateStrongPassword(generatorLength));
      setShowPassword(true);
      setLocalError(null);
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : "生成强密码失败。");
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setLocalError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setLocalError("请填写条目名称。");
      return;
    }

    const cleanedFields: HiddenField[] = [];
    for (const row of hiddenRows) {
      const fieldName = row.name.trim();
      if (!fieldName && row.value === "") continue;
      if (!fieldName) {
        setLocalError("每个隐藏字段都需要填写名称（或移除该行）。");
        return;
      }
      cleanedFields.push({ name: fieldName, value: row.value });
    }

    onSubmit({
      folder,
      name: trimmedName,
      uri: uri.trim(),
      username: username.trim(),
      password,
      hiddenFields: cleanedFields,
      notes,
    });
  }

  const displayError = localError ?? serverError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="vault-item-modal-title"
        className="flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-3xl border border-white/10 bg-slate-900 shadow-2xl shadow-black/60 sm:max-w-2xl sm:rounded-3xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4 sm:px-6">
          <div>
            <h2 id="vault-item-modal-title" className="text-base font-semibold text-slate-50">
              {mode === "edit" ? "编辑密码条目" : "新建密码条目"}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">保存时会用当前主密码与全新随机 salt / IV 整库重新加密。</p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            aria-label="关闭弹窗"
            className="rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit} autoComplete="off">
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-5 sm:px-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="item-folder" className="mb-1.5 block text-xs font-medium text-slate-400">
                  分类
                </label>
                <select
                  id="item-folder"
                  value={folder}
                  onChange={(event) => setFolder(event.target.value as VaultFolder)}
                  disabled={submitting}
                  className={inputClass}
                >
                  {VAULT_FOLDERS.map((option) => (
                    <option key={option} value={option} className="bg-slate-900">
                      {option}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="item-name" className="mb-1.5 block text-xs font-medium text-slate-400">
                  名称 <span className="text-rose-300">*</span>
                </label>
                <input
                  id="item-name"
                  type="text"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如：GitHub 主账号"
                  disabled={submitting}
                  maxLength={200}
                  className={inputClass}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="item-uri" className="mb-1.5 block text-xs font-medium text-slate-400">
                  网址
                </label>
                <input
                  id="item-uri"
                  type="text"
                  value={uri}
                  onChange={(event) => setUri(event.target.value)}
                  placeholder="https://example.com"
                  disabled={submitting}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
              </div>

              <div>
                <label htmlFor="item-username" className="mb-1.5 block text-xs font-medium text-slate-400">
                  用户名 / 账号
                </label>
                <input
                  id="item-username"
                  type="text"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  placeholder="支持前导零，如 001234"
                  disabled={submitting}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
              </div>
            </div>

            <div>
              <label htmlFor="item-password" className="mb-1.5 block text-xs font-medium text-slate-400">
                密码
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="item-password"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="输入或生成强密码"
                  disabled={submitting}
                  autoComplete="off"
                  spellCheck={false}
                  className={`${inputClass} font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  disabled={submitting}
                  aria-label={showPassword ? "隐藏密码明文" : "显示密码明文"}
                  title={showPassword ? "隐藏密码" : "显示密码"}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
                >
                  <EyeIcon visible={showPassword} />
                </button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <label htmlFor="item-password-length" className="text-xs text-slate-500">
                  强密码长度
                </label>
                <select
                  id="item-password-length"
                  value={generatorLength}
                  onChange={(event) => setGeneratorLength(Number(event.target.value))}
                  disabled={submitting}
                  className="rounded-lg border border-white/10 bg-slate-950/60 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-emerald-400/50"
                >
                  {PASSWORD_LENGTHS.map((length) => (
                    <option key={length} value={length} className="bg-slate-900">
                      {length} 位
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleGeneratePassword}
                  disabled={submitting}
                  className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
                >
                  生成强密码
                </button>
                <span className="text-[11px] text-slate-600">使用 crypto.getRandomValues 生成，含大小写/数字/符号</span>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-400">隐藏自定义字段</span>
                <button
                  type="button"
                  onClick={addHiddenRow}
                  disabled={submitting}
                  className="rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-xs text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
                >
                  + 添加字段
                </button>
              </div>

              {hiddenRows.length === 0 ? (
                <p className="rounded-xl border border-dashed border-white/10 bg-black/20 px-3.5 py-3 text-xs text-slate-500">
                  暂无隐藏字段。可添加如 PIN、安全问题、API Key 等自定义字段，值会随整库一起加密。
                </p>
              ) : (
                <div className="space-y-2.5">
                  {hiddenRows.map((row, rowIndex) => (
                    <div
                      key={row.key}
                      className="grid grid-cols-1 gap-2 rounded-xl border border-white/10 bg-black/20 p-2.5 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] sm:items-center"
                    >
                      <input
                        type="text"
                        value={row.name}
                        onChange={(event) => updateHiddenRow(row.key, { name: event.target.value })}
                        placeholder={`字段名 ${rowIndex + 1}`}
                        aria-label={`隐藏字段 ${rowIndex + 1} 名称`}
                        disabled={submitting}
                        maxLength={100}
                        className={`${inputClass} py-2`}
                      />
                      <div className="flex items-center gap-1.5">
                        <input
                          type={row.revealed ? "text" : "password"}
                          value={row.value}
                          onChange={(event) => updateHiddenRow(row.key, { value: event.target.value })}
                          placeholder="字段值（保留首尾空格）"
                          aria-label={`隐藏字段 ${rowIndex + 1} 值`}
                          disabled={submitting}
                          autoComplete="off"
                          spellCheck={false}
                          className={`${inputClass} py-2 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => updateHiddenRow(row.key, { revealed: !row.revealed })}
                          disabled={submitting}
                          aria-label={row.revealed ? `隐藏字段 ${rowIndex + 1} 明文` : `显示字段 ${rowIndex + 1} 明文`}
                          title={row.revealed ? "隐藏字段值" : "显示字段值"}
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03] text-slate-300 transition hover:border-emerald-400/40 hover:text-emerald-200 disabled:opacity-50"
                        >
                          <EyeIcon visible={row.revealed} />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeHiddenRow(row.key)}
                        disabled={submitting}
                        className="h-10 rounded-xl border border-rose-400/20 px-3 text-xs text-rose-200 transition hover:bg-rose-500/10 disabled:opacity-50"
                      >
                        移除
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label htmlFor="item-notes" className="mb-1.5 block text-xs font-medium text-slate-400">
                备注
              </label>
              <textarea
                id="item-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={3}
                placeholder="支持多行文本与特殊字符"
                disabled={submitting}
                className={`${inputClass} resize-y leading-relaxed`}
              />
            </div>

            {displayError ? (
              <div
                role="alert"
                className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
              >
                {displayError}
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-white/10 bg-slate-900/95 px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-3.5">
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
              {submitting ? "正在加密保存…" : mode === "edit" ? "保存修改" : "创建条目"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
