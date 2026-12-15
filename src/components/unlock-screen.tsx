"use client";

import { useRef, type ChangeEvent, type FormEvent } from "react";
import type { VaultMode } from "@/types/vault";

export type LocalVaultStatus = "checking" | "exists" | "empty" | "error";

interface UnlockScreenProps {
  mode: VaultMode;
  variant: "unlock" | "setup";
  localStatus: LocalVaultStatus;
  localError: string | null;
  onRetryLocalCheck: () => void;
  onModeChange: (mode: VaultMode) => void;
  token: string;
  password: string;
  confirmPassword: string;
  onTokenChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onConfirmPasswordChange: (value: string) => void;
  onSubmit: () => void;
  onConfirmSetup: () => void;
  onBackToUnlock: () => void;
  onCvaultFileSelected: (file: File) => void;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

function ShieldMark() {
  return (
    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 shadow-lg shadow-emerald-500/20">
      <svg viewBox="0 0 24 24" fill="none" className="h-8 w-8 text-slate-950" aria-hidden="true">
        <path
          d="M12 3l7 3v5.2c0 4.4-2.9 8.2-7 9.8-4.1-1.6-7-5.4-7-9.8V6l7-3z"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
        />
        <path
          d="M9.2 12.2l2 2 3.6-4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function Spinner({ dark = false }: { dark?: boolean }) {
  return (
    <span
      className={`inline-block h-4 w-4 animate-spin rounded-full border-2 ${
        dark ? "border-slate-950/30 border-t-slate-950" : "border-emerald-300/30 border-t-emerald-300"
      }`}
      aria-hidden="true"
    />
  );
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3 text-base text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/60 focus:ring-2 focus:ring-emerald-400/20 disabled:opacity-60 sm:text-sm";

export function UnlockScreen({
  mode,
  variant,
  localStatus,
  localError,
  onRetryLocalCheck,
  onModeChange,
  token,
  password,
  confirmPassword,
  onTokenChange,
  onPasswordChange,
  onConfirmPasswordChange,
  onSubmit,
  onConfirmSetup,
  onBackToUnlock,
  onCvaultFileSelected,
  busy,
  error,
  notice,
}: UnlockScreenProps) {
  const isSetup = variant === "setup";
  const isLocal = mode === "local";
  const localChecking = isLocal && localStatus === "checking";
  const localFailed = isLocal && localStatus === "error";
  const formDisabled = busy || localChecking || localFailed;
  const cvaultInputRef = useRef<HTMLInputElement | null>(null);

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (formDisabled) return;
    if (isSetup) onConfirmSetup();
    else onSubmit();
  }

  function handleCvaultChange(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = "";
    if (file) onCvaultFileSelected(file);
  }

  const subtitle = isLocal
    ? isSetup
      ? "首次使用 · 设定本地离线库主密码"
      : "本地离线库 · 零知识加密，仅在本机解密"
    : isSetup
      ? "首次初始化 · 设定服务端主密码"
      : "私有服务端 · 零知识加密密码库";

  const submitLabel = isLocal
    ? isSetup
      ? "创建本地离线保险库"
      : "解锁本地保险库"
    : isSetup
      ? "创建并进入保险库"
      : "解锁保险库";

  const busyLabel = isLocal
    ? isSetup
      ? "正在本地加密并保存…"
      : "正在解密本地保险库…"
    : isSetup
      ? "正在加密并创建保险库…"
      : "正在校验并解密…";

  return (
    <main className="relative flex min-h-screen flex-1 items-center justify-center overflow-hidden px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-[max(2rem,env(safe-area-inset-top))] sm:py-10">
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-emerald-500/15 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-teal-500/10 blur-3xl"
        aria-hidden="true"
      />

      <section className="relative z-10 w-full max-w-md rounded-3xl border border-white/10 bg-slate-900/70 p-5 shadow-2xl shadow-black/50 backdrop-blur-xl sm:p-9">
        <div className="text-center">
          <ShieldMark />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-slate-50">CipherVault</h1>
          <p className="mt-1.5 text-sm text-slate-400">{subtitle}</p>
        </div>

        <div
          role="tablist"
          aria-label="保险库存储模式"
          className="mt-5 grid grid-cols-2 gap-1 rounded-2xl border border-white/10 bg-black/25 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={isLocal}
            disabled={busy}
            onClick={() => onModeChange("local")}
            className={`rounded-xl px-3 py-2.5 text-sm font-medium transition disabled:opacity-60 ${
              isLocal
                ? "bg-emerald-400/15 text-emerald-100 shadow-sm ring-1 ring-emerald-400/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            本地离线库
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={!isLocal}
            disabled={busy}
            onClick={() => onModeChange("server")}
            className={`rounded-xl px-3 py-2.5 text-sm font-medium transition disabled:opacity-60 ${
              !isLocal
                ? "bg-emerald-400/15 text-emerald-100 shadow-sm ring-1 ring-emerald-400/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            私有服务端
          </button>
        </div>
        <p className="mt-2 text-center text-[11px] leading-relaxed text-slate-500">
          {isLocal
            ? "默认模式 · 免网关口令，密文仅保存在本机存储（浏览器 IndexedDB / 桌面与 Android 私有文件），断网也能用"
            : "需输入网关口令，密文保存到你的私有服务器（SQLite 仅存单一密文包）"}
        </p>

        {notice ? (
          <div
            role="status"
            className="mt-5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200"
          >
            {notice}
          </div>
        ) : null}

        {isSetup ? (
          <div className="mt-5 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm leading-relaxed text-emerald-100">
            {isLocal ? (
              <>
                本机还没有本地离线库。请设定至少 8 位主密码并再次输入确认；创建后密文只保存在本机存储（浏览器
                IndexedDB / 桌面与 Android 应用私有文件），无需网关口令。
              </>
            ) : (
              <>
                服务端还没有保险库。请再次输入刚才的主密码完成确认；确认后将创建一个空保险库（网关口令需与服务端
                <code className="mx-1 rounded bg-black/30 px-1.5 py-0.5 font-mono text-xs">ACCESS_GATE_TOKEN</code>
                一致）。
              </>
            )}
          </div>
        ) : null}

        <form className="mt-5 space-y-4" onSubmit={handleFormSubmit} autoComplete="off" noValidate>
          {!isLocal ? (
            <div>
              <label htmlFor="gate-token" className="mb-1.5 block text-xs font-medium tracking-wide text-slate-400">
                网关口令
              </label>
              <input
                id="gate-token"
                name="gate-token"
                type="password"
                className={inputClass}
                placeholder="请输入 X-Access-Token 网关口令"
                value={token}
                onChange={(event) => onTokenChange(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={formDisabled}
              />
            </div>
          ) : null}

          <div>
            <label htmlFor="master-password" className="mb-1.5 block text-xs font-medium tracking-wide text-slate-400">
              主密码
            </label>
            <input
              id="master-password"
              name="master-password"
              type="password"
              className={inputClass}
              placeholder={isSetup ? "设定至少 8 位主密码" : "请输入主密码以本地解密"}
              value={password}
              onChange={(event) => onPasswordChange(event.target.value)}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              disabled={formDisabled}
            />
          </div>

          {isSetup ? (
            <div>
              <label htmlFor="confirm-password" className="mb-1.5 block text-xs font-medium tracking-wide text-slate-400">
                确认主密码
              </label>
              <input
                id="confirm-password"
                name="confirm-password"
                type="password"
                className={inputClass}
                placeholder="请再次输入主密码"
                value={confirmPassword}
                onChange={(event) => onConfirmPasswordChange(event.target.value)}
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                disabled={formDisabled}
              />
            </div>
          ) : null}

          {localChecking ? (
            <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-slate-300">
              <Spinner />
              正在检测本机离线库…
            </div>
          ) : null}

          {localFailed ? (
            <div
              role="alert"
              className="flex flex-col gap-2.5 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm leading-relaxed text-amber-100 sm:flex-row sm:items-center sm:justify-between"
            >
              <span>{localError ?? "无法读取本机离线库（IndexedDB 不可用）。"}</span>
              <button
                type="button"
                onClick={onRetryLocalCheck}
                className="shrink-0 self-start rounded-lg border border-amber-300/40 bg-amber-300/15 px-3 py-1.5 text-xs font-medium text-amber-100 transition hover:bg-amber-300/25 sm:self-auto"
              >
                重新检测
              </button>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm leading-relaxed text-rose-200"
            >
              {error}
            </div>
          ) : null}

          <button
            type="submit"
            disabled={formDisabled}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-4 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? <Spinner dark /> : null}
            {busy ? busyLabel : submitLabel}
          </button>

          {!isLocal && isSetup ? (
            <button
              type="button"
              onClick={onBackToUnlock}
              disabled={busy}
              className="w-full rounded-xl border border-white/10 px-4 py-2.5 text-sm text-slate-300 transition hover:bg-white/5 disabled:opacity-50"
            >
              返回重新输入
            </button>
          ) : null}
        </form>

        <div className="mt-5 border-t border-white/10 pt-5">
          {/* Wildcard accept so Android WebView's file picker shows .cvault files (unknown MIME extension would otherwise be hidden); content is strictly validated by parseCvault. */}
          <input
            ref={cvaultInputRef}
            type="file"
            accept="*/*"
            className="hidden"
            onChange={handleCvaultChange}
            aria-label="选择 .cvault 加密备份文件"
          />
          <button
            type="button"
            onClick={() => cvaultInputRef.current?.click()}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/[0.03] px-4 py-3 text-sm font-medium text-slate-200 transition hover:border-emerald-400/40 hover:bg-emerald-400/10 hover:text-emerald-100 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg viewBox="0 0 24 24" fill="none" className="h-4 w-4" aria-hidden="true">
              <path
                d="M12 15V4m0 0L8 8m4-4l4 4M5 14v4a2 2 0 002 2h10a2 2 0 002-2v-4"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            从 .cvault 加密备份导入 / 载入
          </button>
          <p className="mt-2 text-center text-[11px] leading-relaxed text-slate-500">
            锁屏可直接载入加密备份；必须先输入该 .cvault 的私人密码校验解密，无需网关口令。
          </p>
        </div>

        <ul className="mt-5 space-y-1.5 border-t border-white/10 pt-4 text-[11px] leading-relaxed text-slate-500 sm:text-xs">
          <li>· 主密码仅在浏览器内存中驻留，刷新页面或超时即销毁，绝不上传或持久化。</li>
          <li>· PBKDF2-HMAC-SHA256 60 万次派生 + AES-256-GCM 整库加密，每次保存换新 salt / IV。</li>
          <li>· Service Worker 仅缓存静态资源，绝不拦截或缓存 /api/ 接口密文。</li>
          <li>· 手机端首次需在 HTTPS 或 localhost 安全上下文打开并「添加到主屏幕」，之后可断网离线使用。</li>
        </ul>
      </section>
    </main>
  );
}
