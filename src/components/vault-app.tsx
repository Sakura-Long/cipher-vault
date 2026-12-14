"use client";

import { useCallback, useEffect, useState } from "react";
import { CvaultImportDialog, type PendingCvault } from "@/components/cvault-import-dialog";
import { UnlockScreen, type LocalVaultStatus } from "@/components/unlock-screen";
import { VaultWorkbench } from "@/components/vault-workbench";
import { VaultApiError, authenticateGateway, fetchVault, saveVault } from "@/lib/api-client";
import { VaultDecryptionError, decryptVault, encryptVault, parseCvault } from "@/lib/crypto";
import { loadLocalVault, saveLocalVault } from "@/lib/local-vault";
import type { EncryptedEnvelope, VaultItem, VaultMode } from "@/types/vault";

interface OpenSession {
  mode: VaultMode;
  /** Gateway token for server mode; always "" in local mode. */
  token: string;
  masterPassword: string;
  items: VaultItem[];
  envelope: EncryptedEnvelope;
}

const MIN_MASTER_PASSWORD_LENGTH = 8;
const MAX_CVAULT_BYTES = 10 * 1024 * 1024;

function describeError(error: unknown): string {
  if (error instanceof VaultDecryptionError) {
    return "解密失败：主密码错误或密文已被篡改。";
  }
  if (error instanceof VaultApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "操作失败，请稍后重试。";
}

function isMissingVault(value: unknown): value is { exists: false } {
  return (
    typeof value === "object" && value !== null && "exists" in value && (value as { exists?: unknown }).exists === false
  );
}

export function VaultApp() {
  const [mode, setMode] = useState<VaultMode>("local");
  const [session, setSession] = useState<OpenSession | null>(null);
  const [serverSetup, setServerSetup] = useState(false);
  const [tokenInput, setTokenInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [confirmPasswordInput, setConfirmPasswordInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<LocalVaultStatus>("checking");
  const [localError, setLocalError] = useState<string | null>(null);
  const [localCheckNonce, setLocalCheckNonce] = useState(0);
  const [pendingCvault, setPendingCvault] = useState<PendingCvault | null>(null);

  // Detect whether this browser already holds an encrypted local vault in IndexedDB.
  useEffect(() => {
    let cancelled = false;
    loadLocalVault()
      .then((envelope) => {
        if (cancelled) return;
        setLocalStatus(envelope ? "exists" : "empty");
        setLocalError(null);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        setLocalStatus("error");
        setLocalError(describeError(loadError));
      });
    return () => {
      cancelled = true;
    };
  }, [localCheckNonce]);

  const clearInputs = useCallback(() => {
    setTokenInput("");
    setPasswordInput("");
    setConfirmPasswordInput("");
  }, []);

  const handleLock = useCallback(
    (reason?: string) => {
      setSession(null);
      if (mode === "local") setLocalStatus("exists");
      clearInputs();
      setServerSetup(false);
      setError(null);
      setBusy(false);
      setNotice(reason ?? null);
    },
    [clearInputs, mode],
  );

  const handleSessionChange = useCallback((items: VaultItem[], envelope: EncryptedEnvelope) => {
    setSession((previous) => (previous ? { ...previous, items, envelope } : previous));
  }, []);

  const handleMasterPasswordChange = useCallback((masterPassword: string, envelope: EncryptedEnvelope) => {
    setSession((previous) => (previous ? { ...previous, masterPassword, envelope } : previous));
  }, []);

  function handleModeChange(nextMode: VaultMode) {
    if (busy || nextMode === mode) return;
    setMode(nextMode);
    setServerSetup(false);
    setPendingCvault(null);
    setError(null);
    setNotice(null);
    clearInputs();
    if (nextMode === "local") {
      setLocalStatus("checking");
      setLocalError(null);
      setLocalCheckNonce((nonce) => nonce + 1);
    }
  }

  function handleRetryLocalCheck() {
    setLocalStatus("checking");
    setLocalError(null);
    setLocalCheckNonce((nonce) => nonce + 1);
  }

  async function handleLocalUnlock() {
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!passwordInput) {
      setError("请输入主密码。");
      return;
    }

    setBusy(true);
    try {
      const envelope = await loadLocalVault();
      if (!envelope) {
        setLocalStatus("empty");
        return;
      }
      const items = await decryptVault(envelope, passwordInput);
      setLocalStatus("exists");
      setSession({
        mode: "local",
        token: "",
        masterPassword: passwordInput,
        items,
        envelope,
      });
      clearInputs();
    } catch (unlockError) {
      setError(describeError(unlockError));
    } finally {
      setBusy(false);
    }
  }

  async function handleLocalSetup() {
    if (busy) return;
    setError(null);
    setNotice(null);
    if (passwordInput.length < MIN_MASTER_PASSWORD_LENGTH) {
      setError(`主密码至少需要 ${MIN_MASTER_PASSWORD_LENGTH} 位。`);
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setError("两次输入的主密码不一致，请重新确认。");
      return;
    }

    setBusy(true);
    try {
      const existing = await loadLocalVault();
      if (existing) {
        setLocalStatus("exists");
        setConfirmPasswordInput("");
        setError("本机已存在本地离线库，请输入主密码解锁。");
        return;
      }
      const envelope = await encryptVault([], passwordInput, 1);
      await saveLocalVault(envelope);
      setLocalStatus("exists");
      setSession({
        mode: "local",
        token: "",
        masterPassword: passwordInput,
        items: [],
        envelope,
      });
      clearInputs();
    } catch (setupError) {
      setError(describeError(setupError));
    } finally {
      setBusy(false);
    }
  }

  async function handleServerUnlock() {
    if (busy) return;
    setError(null);
    setNotice(null);
    if (!tokenInput) {
      setError("请输入网关口令。");
      return;
    }
    if (!passwordInput) {
      setError("请输入主密码。");
      return;
    }

    setBusy(true);
    try {
      await authenticateGateway(tokenInput);
      const fetched = await fetchVault(tokenInput);
      if (isMissingVault(fetched)) {
        setConfirmPasswordInput("");
        setServerSetup(true);
        return;
      }

      const envelope = fetched as EncryptedEnvelope;
      const items = await decryptVault(envelope, passwordInput);
      setSession({
        mode: "server",
        token: tokenInput,
        masterPassword: passwordInput,
        items,
        envelope,
      });
      clearInputs();
    } catch (unlockError) {
      setError(describeError(unlockError));
    } finally {
      setBusy(false);
    }
  }

  async function handleServerConfirmSetup() {
    if (busy) return;
    setError(null);
    if (passwordInput.length < MIN_MASTER_PASSWORD_LENGTH) {
      setError(`主密码至少需要 ${MIN_MASTER_PASSWORD_LENGTH} 位。`);
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setError("两次输入的主密码不一致，请重新确认。");
      return;
    }

    setBusy(true);
    try {
      const draft = await encryptVault([], passwordInput, 1);
      const saved = await saveVault(tokenInput, 0, draft);
      const envelope: EncryptedEnvelope = {
        ...draft,
        revision: saved.revision,
        updatedAt: saved.updatedAt,
      };
      setSession({
        mode: "server",
        token: tokenInput,
        masterPassword: passwordInput,
        items: [],
        envelope,
      });
      clearInputs();
    } catch (setupError) {
      if (setupError instanceof VaultApiError && setupError.status === 409) {
        setConfirmPasswordInput("");
        setServerSetup(false);
        setError("保险库已被其他客户端初始化，请重新点击解锁以拉取最新密文。");
      } else {
        setError(describeError(setupError));
      }
    } finally {
      setBusy(false);
    }
  }

  function handlePrimarySubmit() {
    if (busy) return;
    if (mode === "local") {
      if (localStatus === "empty") void handleLocalSetup();
      else if (localStatus === "exists") void handleLocalUnlock();
      return;
    }
    if (serverSetup) void handleServerConfirmSetup();
    else void handleServerUnlock();
  }

  function handleBackToUnlock() {
    if (busy) return;
    setConfirmPasswordInput("");
    setError(null);
    setServerSetup(false);
  }

  async function handleCvaultFileSelected(file: File) {
    setError(null);
    if (file.size > MAX_CVAULT_BYTES) {
      setError(".cvault 文件超过 10MB 上限，无法导入。");
      return;
    }
    try {
      const text = await file.text();
      const envelope = parseCvault(text);
      setPendingCvault({ fileName: file.name || "加密备份.cvault", envelope });
    } catch (parseError) {
      setError(parseError instanceof Error && parseError.message ? parseError.message : "无法读取 .cvault 文件。");
    }
  }

  async function handleUnlockCvaultImport(
    items: VaultItem[],
    importPassword: string,
    sourceEnvelope: EncryptedEnvelope,
  ) {
    // Re-encrypt with a fresh random salt + IV before persisting to IndexedDB.
    const fresh = await encryptVault(items, importPassword, Math.max(1, sourceEnvelope.revision));
    await saveLocalVault(fresh);
    setMode("local");
    setLocalStatus("exists");
    setLocalError(null);
    setServerSetup(false);
    setSession({
      mode: "local",
      token: "",
      masterPassword: importPassword,
      items,
      envelope: fresh,
    });
    clearInputs();
    setError(null);
    setNotice(null);
    setPendingCvault(null);
  }

  if (session) {
    return (
      <VaultWorkbench
        mode={session.mode}
        token={session.token}
        masterPassword={session.masterPassword}
        items={session.items}
        envelope={session.envelope}
        onSessionChange={handleSessionChange}
        onMasterPasswordChange={handleMasterPasswordChange}
        onLock={handleLock}
      />
    );
  }

  const variant: "unlock" | "setup" =
    mode === "local" ? (localStatus === "empty" ? "setup" : "unlock") : serverSetup ? "setup" : "unlock";

  return (
    <>
      <UnlockScreen
        mode={mode}
        variant={variant}
        localStatus={localStatus}
        localError={localError}
        onRetryLocalCheck={handleRetryLocalCheck}
        onModeChange={handleModeChange}
        token={tokenInput}
        password={passwordInput}
        confirmPassword={confirmPasswordInput}
        onTokenChange={setTokenInput}
        onPasswordChange={setPasswordInput}
        onConfirmPasswordChange={setConfirmPasswordInput}
        onSubmit={handlePrimarySubmit}
        onConfirmSetup={handlePrimarySubmit}
        onBackToUnlock={handleBackToUnlock}
        onCvaultFileSelected={(file) => void handleCvaultFileSelected(file)}
        busy={busy}
        error={error}
        notice={notice}
      />
      {pendingCvault ? (
        <CvaultImportDialog
          pending={pendingCvault}
          purpose="unlock"
          notice={
            localStatus === "exists"
              ? "校验通过后将载入该 .cvault 并保存为本机离线库，会替换本机已有的本地密文；该 .cvault 的私人密码将成为本地库主密码。"
              : "校验通过后将载入该 .cvault 并保存为本机离线库；该 .cvault 的私人密码将成为本地库主密码。"
          }
          onCancel={() => setPendingCvault(null)}
          onUnlockImport={handleUnlockCvaultImport}
        />
      ) : null}
    </>
  );
}
