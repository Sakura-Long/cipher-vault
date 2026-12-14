"use client";

import type { FormEvent } from "react";

interface UnlockScreenProps {
  mode: "unlock" | "setup";
  token: string;
  password: string;
  confirmPassword: string;
  onTokenChange: (value: string) => void;
  onPasswordChange: (value: string) => void;
  onConfirmPasswordChange: (value: string) => void;
  onSubmit: () => void;
  onConfirmSetup: () => void;
  onBackToUnlock: () => void;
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

function Spinner() {
  return (
    <span
      className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-slate-950/30 border-t-slate-950"
      aria-hidden="true"
    />
  );
}

const inputClass =
  "w-full rounded-xl border border-white/10 bg-slate-950/60 px-4 py-3 text-sm text-slate-100 placeholder:text-slate-600 outline-none transition focus:border-emerald-400/60 focus:ring-2 focus:ring-emerald-400/20 disabled:opacity-60";

export function UnlockScreen({
  mode,
  token,
  password,
  confirmPassword,
  onTokenChange,
  onPasswordChange,
  onConfirmPasswordChange,
  onSubmit,
  onConfirmSetup,
  onBackToUnlock,
  busy,
  error,
  notice,
}: UnlockScreenProps) {
  const isSetup = mode === "setup";

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (isSetup) onConfirmSetup();
    else onSubmit();
  }

  return (
    <main className="relative flex min-h-screen flex-1 items-center justify-center overflow-hidden px-4 py-10">
      <div
        className="pointer-events-none absolute -top-40 left-1/2 h-96 w-[36rem] -translate-x-1/2 rounded-full bg-emerald-500/15 blur-3xl"
        aria-hidden="true"
      />
      <div
        className="pointer-events-none absolute bottom-0 right-0 h-72 w-72 rounded-full bg-teal-500/10 blur-3xl"
        aria-hidden="true"
      />

      <section className="relative z-10 w-full max-w-md rounded-3xl border border-white/10 bg-slate-900/70 p-7 shadow-2xl shadow-black/50 backdrop-blur-xl sm:p-9">
        <div className="text-center">
          <ShieldMark />
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-slate-50">CipherVault</h1>
          <p className="mt-1.5 text-sm text-slate-400">
            {isSetup ? "首次初始化 · 设定你的主密码" : "零知识加密密码库 · 仅在本地解密"}
          </p>
        </div>

        {notice ? (
          <div
            role="status"
            className="mt-6 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-200"
          >
            {notice}
          </div>
        ) : null}

        {isSetup ? (
          <div className="mt-6 rounded-xl border border-emerald-400/25 bg-emerald-400/10 px-4 py-3 text-sm leading-relaxed text-emerald-100">
            服务端还没有保险库。请再次输入刚才的主密码完成确认；确认后将创建一个空保险库（网关口令需与服务端
            <code className="mx-1 rounded bg-black/30 px-1.5 py-0.5 font-mono text-xs">ACCESS_GATE_TOKEN</code>
            一致）。
          </div>
        ) : null}

        <form className="mt-6 space-y-4" onSubmit={handleFormSubmit} autoComplete="off" noValidate>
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
              disabled={busy}
            />
          </div>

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
              disabled={busy}
            />
          </div>

          {isSetup ? (
            <div>
              <label
                htmlFor="confirm-password"
                className="mb-1.5 block text-xs font-medium tracking-wide text-slate-400"
              >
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
                disabled={busy}
              />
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
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-400 to-teal-400 px-4 py-3 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:brightness-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {busy ? <Spinner /> : null}
            {busy
              ? isSetup
                ? "正在加密并创建保险库…"
                : "正在校验并解密…"
              : isSetup
                ? "创建并进入保险库"
                : "解锁保险库"}
          </button>

          {isSetup ? (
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

        <ul className="mt-6 space-y-1.5 border-t border-white/10 pt-5 text-xs leading-relaxed text-slate-500">
          <li>· 主密码仅在浏览器内存中驻留，刷新页面或超时即销毁。</li>
          <li>· PBKDF2-HMAC-SHA256 60 万次派生 + AES-256-GCM 整库加密。</li>
          <li>· 服务端只保存密文包，永远不会接触明文或主密码。</li>
        </ul>
      </section>
    </main>
  );
}
