"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { evaluatePasswordStrength, generateStrongPassword } from "@/lib/vault-ops";
import {
  VAULT_FOLDERS,
  type HiddenField,
  type PasswordGeneratorOptions,
  type PasswordStrengthEvaluation,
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

interface QuickCaptureModalProps {
  defaultFolder: VaultFolder;
  submitting: boolean;
  serverError: string | null;
  onCancel: () => void;
  onSubmit: (input: VaultItemInput) => void;
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-2.5 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/50 focus:ring-2 focus:ring-emerald-400/15 disabled:opacity-60 sm:text-sm";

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

const STRENGTH_BAR_COLORS = ["bg-rose-500", "bg-orange-500", "bg-amber-400", "bg-emerald-400", "bg-teal-300"];
const STRENGTH_TEXT_COLORS = [
  "text-rose-300",
  "text-orange-300",
  "text-amber-200",
  "text-emerald-300",
  "text-teal-200",
];

export function PasswordStrengthMeter({ evaluation }: { evaluation: PasswordStrengthEvaluation }) {
  return (
    <div className="mt-2 space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="text-slate-500">密码强度</span>
        <span className={STRENGTH_TEXT_COLORS[evaluation.score]}>
          {evaluation.label} · 约 {evaluation.entropyBits} bits
        </span>
      </div>
      <div className="grid grid-cols-5 gap-1" aria-hidden="true">
        {[0, 1, 2, 3, 4].map((level) => (
          <span
            key={level}
            className={`h-1.5 rounded-full ${
              level <= evaluation.score ? STRENGTH_BAR_COLORS[evaluation.score] : "bg-white/10"
            }`}
          />
        ))}
      </div>
      {evaluation.feedback.length > 0 && evaluation.score < 4 ? (
        <p className="text-[11px] leading-relaxed text-slate-500">{evaluation.feedback[0]}</p>
      ) : null}
    </div>
  );
}

function ToggleChip({
  label,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      disabled={disabled}
      className={`rounded-lg border px-2.5 py-1.5 text-xs transition disabled:opacity-50 ${
        checked
          ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-200"
          : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:text-slate-200"
      }`}
    >
      {label}
    </button>
  );
}

function GeneratorPanel({
  length,
  options,
  submitting,
  onLengthChange,
  onToggle,
  onGenerate,
}: {
  length: number;
  options: Required<Pick<PasswordGeneratorOptions, "lowercase" | "uppercase" | "numbers" | "symbols" | "excludeAmbiguous">>;
  submitting: boolean;
  onLengthChange: (length: number) => void;
  onToggle: (
    key: "lowercase" | "uppercase" | "numbers" | "symbols" | "excludeAmbiguous",
    next: boolean,
  ) => void;
  onGenerate: () => void;
}) {
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-white/10 bg-black/20 p-3">
      <div className="flex items-center justify-between gap-3 text-xs">
        <label htmlFor="item-password-length" className="text-slate-400">
          生成长度
        </label>
        <span className="font-mono text-emerald-200">{length} 位</span>
      </div>
      <input
        id="item-password-length"
        type="range"
        min={8}
        max={64}
        step={1}
        value={length}
        onChange={(event) => onLengthChange(Number(event.target.value))}
        disabled={submitting}
        className="w-full accent-emerald-400"
      />
      <div className="flex flex-wrap gap-1.5">
        <ToggleChip label="小写 a-z" checked={options.lowercase} onChange={(next) => onToggle("lowercase", next)} disabled={submitting} />
        <ToggleChip label="大写 A-Z" checked={options.uppercase} onChange={(next) => onToggle("uppercase", next)} disabled={submitting} />
        <ToggleChip label="数字 0-9" checked={options.numbers} onChange={(next) => onToggle("numbers", next)} disabled={submitting} />
        <ToggleChip label="符号 !@#" checked={options.symbols} onChange={(next) => onToggle("symbols", next)} disabled={submitting} />
        <ToggleChip
          label="排除易混淆 0O1lI"
          checked={options.excludeAmbiguous}
          onChange={(next) => onToggle("excludeAmbiguous", next)}
          disabled={submitting}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onGenerate}
          disabled={submitting}
          className="rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
        >
          生成强密码
        </button>
        <span className="text-[11px] text-slate-600">crypto.getRandomValues 生成，生成后自动明文显示</span>
      </div>
    </div>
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
  const [generatorLength, setGeneratorLength] = useState(16);
  const [generatorOptions, setGeneratorOptions] = useState({
    lowercase: true,
    uppercase: true,
    numbers: true,
    symbols: true,
    excludeAmbiguous: false,
  });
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

  function handleGeneratorToggle(
    key: "lowercase" | "uppercase" | "numbers" | "symbols" | "excludeAmbiguous",
    next: boolean,
  ) {
    setGeneratorOptions((previous) => ({ ...previous, [key]: next }));
  }

  function handleGeneratePassword() {
    try {
      setPassword(
        generateStrongPassword({
          length: generatorLength,
          ...generatorOptions,
        }),
      );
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
        setLocalError("每个隐藏字段都需要填写名称（或删除该行）。");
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
  const strength = password ? evaluatePasswordStrength(password) : null;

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
              {strength ? <PasswordStrengthMeter evaluation={strength} /> : null}
              <GeneratorPanel
                length={generatorLength}
                options={generatorOptions}
                submitting={submitting}
                onLengthChange={setGeneratorLength}
                onToggle={handleGeneratorToggle}
                onGenerate={handleGeneratePassword}
              />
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

/** Compact "速记密码" mode: capture site + account + password in seconds. */
export function QuickCaptureModal({
  defaultFolder,
  submitting,
  serverError,
  onCancel,
  onSubmit,
}: QuickCaptureModalProps) {
  const [folder, setFolder] = useState<VaultFolder>(defaultFolder);
  const [name, setName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    nameInputRef.current?.focus();
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) onCancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onCancel, submitting]);

  function handleGenerate() {
    try {
      setPassword(generateStrongPassword({ length: 16 }));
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
      setLocalError("请填写名称（例如网站或应用名）。");
      return;
    }
    onSubmit({
      folder,
      name: trimmedName,
      uri: "",
      username: username.trim(),
      password,
      hiddenFields: [],
      notes: "",
      favorite: false,
    });
  }

  const displayError = localError ?? serverError;
  const strength = password ? evaluatePasswordStrength(password) : null;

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
        aria-labelledby="quick-capture-title"
        className="max-h-[94dvh] w-full overflow-y-auto rounded-t-3xl border border-white/10 bg-slate-900 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl shadow-black/60 sm:max-w-md sm:rounded-3xl sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="quick-capture-title" className="text-base font-semibold text-slate-50">
              速记密码
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-500">
              只填最关键的三项，立即整库加密保存；稍后可在完整编辑里补充网址、备注和隐藏字段。
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={submitting}
            aria-label="关闭速记弹窗"
            className="rounded-lg border border-white/10 px-2.5 py-1.5 text-sm text-slate-400 transition hover:bg-white/5 hover:text-slate-200 disabled:opacity-50"
          >
            ✕
          </button>
        </div>

        <form className="mt-4 space-y-3.5" onSubmit={handleSubmit} autoComplete="off">
          <div>
            <label htmlFor="quick-name" className="mb-1.5 block text-xs font-medium text-slate-400">
              名称 <span className="text-rose-300">*</span>
            </label>
            <input
              ref={nameInputRef}
              id="quick-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：公司邮箱 / 新注册网站"
              disabled={submitting}
              maxLength={200}
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div>
              <label htmlFor="quick-username" className="mb-1.5 block text-xs font-medium text-slate-400">
                账号 / 用户名
              </label>
              <input
                id="quick-username"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="可选"
                disabled={submitting}
                autoComplete="off"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div>
              <label htmlFor="quick-folder" className="mb-1.5 block text-xs font-medium text-slate-400">
                分类
              </label>
              <select
                id="quick-folder"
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
          </div>

          <div>
            <label htmlFor="quick-password" className="mb-1.5 block text-xs font-medium text-slate-400">
              密码
            </label>
            <div className="flex items-center gap-2">
              <input
                id="quick-password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="输入或一键生成"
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
              <button
                type="button"
                onClick={handleGenerate}
                disabled={submitting}
                className="h-11 shrink-0 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 text-xs font-medium text-emerald-200 transition hover:bg-emerald-400/20 disabled:opacity-50"
              >
                生成
              </button>
            </div>
            {strength ? <PasswordStrengthMeter evaluation={strength} /> : null}
          </div>

          {displayError ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
            >
              {displayError}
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
              {submitting ? "正在加密保存…" : "保存速记"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
