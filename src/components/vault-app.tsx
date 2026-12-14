"use client";

import { useCallback, useState } from "react";
import { UnlockScreen } from "@/components/unlock-screen";
import { VaultWorkbench } from "@/components/vault-workbench";
import { VaultApiError, authenticateGateway, fetchVault, saveVault } from "@/lib/api-client";
import { VaultDecryptionError, decryptVault, encryptVault } from "@/lib/crypto";
import type { EncryptedEnvelope, VaultItem } from "@/types/vault";

type Screen = "unlock" | "setup" | "open";

interface OpenSession {
  token: string;
  masterPassword: string;
  items: VaultItem[];
  envelope: EncryptedEnvelope;
}

const MIN_MASTER_PASSWORD_LENGTH = 8;

function describeError(error: unknown): string {
  if (error instanceof VaultDecryptionError) {
    return "解密失败：主密码错误或密文已被篡改。";
  }
  if (error instanceof VaultApiError) return error.message;
  if (error instanceof TypeError && error.message) return error.message;
  return "操作失败，请稍后重试。";
}

function isMissingVault(value: unknown): value is { exists: false } {
  return (
    typeof value === "object" && value !== null && "exists" in value && (value as { exists?: unknown }).exists === false
  );
}

export function VaultApp() {
  const [screen, setScreen] = useState<Screen>("unlock");
  const [session, setSession] = useState<OpenSession | null>(null);
  const [tokenInput, setTokenInput] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [confirmPasswordInput, setConfirmPasswordInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const clearInputs = useCallback(() => {
    setTokenInput("");
    setPasswordInput("");
    setConfirmPasswordInput("");
  }, []);

  const handleLock = useCallback((reason?: string) => {
    setSession(null);
    setScreen("unlock");
    clearInputs();
    setError(null);
    setBusy(false);
    setNotice(reason ?? null);
  }, [clearInputs]);

  const handleSessionChange = useCallback((items: VaultItem[], envelope: EncryptedEnvelope) => {
    setSession((previous) => (previous ? { ...previous, items, envelope } : previous));
  }, []);

  async function handleUnlock() {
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
        setScreen("setup");
        return;
      }

      const items = await decryptVault(fetched as EncryptedEnvelope, passwordInput);
      setSession({
        token: tokenInput,
        masterPassword: passwordInput,
        items,
        envelope: fetched as EncryptedEnvelope,
      });
      clearInputs();
      setScreen("open");
    } catch (unlockError) {
      setError(describeError(unlockError));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSetup() {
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
        token: tokenInput,
        masterPassword: passwordInput,
        items: [],
        envelope,
      });
      clearInputs();
      setScreen("open");
    } catch (setupError) {
      if (setupError instanceof VaultApiError && setupError.status === 409) {
        setConfirmPasswordInput("");
        setScreen("unlock");
        setError("保险库已被其他客户端初始化，请重新点击解锁以拉取最新密文。");
      } else {
        setError(describeError(setupError));
      }
    } finally {
      setBusy(false);
    }
  }

  function handleBackToUnlock() {
    if (busy) return;
    setConfirmPasswordInput("");
    setError(null);
    setScreen("unlock");
  }

  if (screen === "open" && session) {
    return (
      <VaultWorkbench
        token={session.token}
        masterPassword={session.masterPassword}
        items={session.items}
        envelope={session.envelope}
        onSessionChange={handleSessionChange}
        onLock={handleLock}
      />
    );
  }

  return (
    <UnlockScreen
      mode={screen === "setup" ? "setup" : "unlock"}
      token={tokenInput}
      password={passwordInput}
      confirmPassword={confirmPasswordInput}
      onTokenChange={setTokenInput}
      onPasswordChange={setPasswordInput}
      onConfirmPasswordChange={setConfirmPasswordInput}
      onSubmit={() => void handleUnlock()}
      onConfirmSetup={() => void handleConfirmSetup()}
      onBackToUnlock={handleBackToUnlock}
      busy={busy}
      error={error}
      notice={notice}
    />
  );
}
