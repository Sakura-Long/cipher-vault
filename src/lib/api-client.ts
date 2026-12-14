import type { EncryptedEnvelope } from "@/types/vault";

export class VaultApiError extends Error {
  readonly status: number;
  readonly currentRevision?: number;

  constructor(message: string, status: number, currentRevision?: number) {
    super(message);
    this.name = "VaultApiError";
    this.status = status;
    this.currentRevision = currentRevision;
  }
}

export type VaultFetchResult = { exists: false } | EncryptedEnvelope;

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const data: unknown = await response.json();
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      return data as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function errorMessage(data: Record<string, unknown> | null, fallback: string): string {
  return typeof data?.error === "string" && data.error ? data.error : fallback;
}

async function request(input: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(input, { ...init, cache: "no-store" });
  } catch {
    throw new VaultApiError("无法连接服务器，请检查网络或稍后重试。", 0);
  }
}

export async function authenticateGateway(token: string): Promise<void> {
  const response = await request("/api/auth", {
    method: "POST",
    headers: { "X-Access-Token": token },
  });
  if (response.ok) return;

  const data = await readJson(response);
  if (response.status === 401) {
    throw new VaultApiError("网关口令错误。", 401);
  }
  if (response.status === 429) {
    throw new VaultApiError("尝试次数过多，请稍后再试。", 429);
  }
  throw new VaultApiError(errorMessage(data, "网关校验失败，请稍后重试。"), response.status);
}

export async function fetchVault(token: string): Promise<VaultFetchResult> {
  const response = await request("/api/vault", {
    headers: { "X-Access-Token": token },
  });
  const data = await readJson(response);
  if (!response.ok || !data) {
    throw new VaultApiError(errorMessage(data, "拉取加密保险库失败。"), response.status);
  }
  if (data.exists === false) return { exists: false };
  return data as unknown as EncryptedEnvelope;
}

export interface SaveVaultResult {
  revision: number;
  updatedAt: string;
}

export async function saveVault(
  token: string,
  baseRevision: number,
  envelope: EncryptedEnvelope,
): Promise<SaveVaultResult> {
  const response = await request("/api/vault", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Access-Token": token,
    },
    body: JSON.stringify({ baseRevision, envelope }),
  });
  const data = await readJson(response);
  if (!response.ok || !data) {
    const currentRevision =
      typeof data?.currentRevision === "number" ? data.currentRevision : undefined;
    throw new VaultApiError(
      errorMessage(data, response.status === 409 ? "版本冲突，请先拉取最新密文。" : "保存失败，请稍后重试。"),
      response.status,
      currentRevision,
    );
  }
  if (typeof data.revision !== "number" || typeof data.updatedAt !== "string") {
    throw new VaultApiError("服务器返回了无法识别的保存结果。", 500);
  }
  return { revision: data.revision, updatedAt: data.updatedAt };
}
