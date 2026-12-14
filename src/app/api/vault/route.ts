import { Prisma } from "@/generated/prisma/client";
import { jsonResponse, verifyAccess } from "@/lib/access-guard";
import { isValidEnvelope } from "@/lib/envelope-validation";
import { getDb } from "@/lib/prisma";
import type { EncryptedEnvelope } from "@/types/vault";

const VAULT_ROW_ID = 1;
const MAX_REQUEST_BYTES = 8 * 1024 * 1024;

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

function readBaseRevision(body: unknown): number | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = (body as Record<string, unknown>).baseRevision;
  if (!Number.isSafeInteger(value) || (value as number) < 0) return null;
  return value as number;
}

export async function GET(request: Request): Promise<Response> {
  const guard = verifyAccess(request);
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status, guard.headers);
  }

  try {
    const db = await getDb();
    const row = await db.vaultStorage.findUnique({ where: { id: VAULT_ROW_ID } });
    if (!row) {
      return jsonResponse({ exists: false });
    }

    let envelope: unknown;
    try {
      envelope = JSON.parse(row.envelopeJson);
    } catch {
      return jsonResponse({ ok: false, error: "服务器密文数据已损坏。" }, 500);
    }
    if (!isValidEnvelope(envelope)) {
      return jsonResponse({ ok: false, error: "服务器密文数据格式无效。" }, 500);
    }

    // The database row is authoritative for revision and updatedAt.
    const current: EncryptedEnvelope = {
      ...envelope,
      revision: row.revision,
      updatedAt: row.updatedAt.toISOString(),
    };
    return jsonResponse(current);
  } catch (error) {
    console.error("[api/vault] GET failed:", error);
    return jsonResponse({ ok: false, error: "读取保险库失败，请稍后重试。" }, 500);
  }
}

export async function PUT(request: Request): Promise<Response> {
  const guard = verifyAccess(request);
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status, guard.headers);
  }

  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return jsonResponse({ ok: false, error: "提交的密文包过大。" }, 413);
  }

  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch {
    return jsonResponse({ ok: false, error: "无法读取请求体。" }, 400);
  }
  if (Buffer.byteLength(rawBody, "utf8") > MAX_REQUEST_BYTES) {
    return jsonResponse({ ok: false, error: "提交的密文包过大。" }, 413);
  }

  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return jsonResponse({ ok: false, error: "请求体不是有效的 JSON。" }, 400);
  }

  const baseRevision = readBaseRevision(parsedBody);
  if (baseRevision === null) {
    return jsonResponse({ ok: false, error: "baseRevision 必须是非负整数。" }, 400);
  }
  const submittedEnvelope = (parsedBody as Record<string, unknown>).envelope;
  if (!isValidEnvelope(submittedEnvelope)) {
    return jsonResponse({ ok: false, error: "密文包结构或密码学参数不符合规范。" }, 400);
  }

  try {
    const db = await getDb();
    const result = await db.$transaction(async (tx) => {
      const current = await tx.vaultStorage.findUnique({ where: { id: VAULT_ROW_ID } });
      const currentRevision = current?.revision ?? 0;
      if (baseRevision !== currentRevision) {
        return { conflict: true as const, currentRevision };
      }

      const nextRevision = currentRevision + 1;
      const updatedAt = new Date();
      const nextEnvelope: EncryptedEnvelope = {
        ...submittedEnvelope,
        revision: nextRevision,
        updatedAt: updatedAt.toISOString(),
      };
      const envelopeJson = JSON.stringify(nextEnvelope);

      if (current) {
        await tx.vaultStorage.update({
          where: { id: VAULT_ROW_ID },
          data: { envelopeJson, revision: nextRevision, updatedAt },
        });
      } else {
        await tx.vaultStorage.create({
          data: { id: VAULT_ROW_ID, envelopeJson, revision: nextRevision, updatedAt },
        });
      }
      return { conflict: false as const, revision: nextRevision, updatedAt: updatedAt.toISOString() };
    });

    if (result.conflict) {
      return jsonResponse(
        {
          ok: false,
          error: "版本冲突：云端密文已被其他客户端更新，请先拉取最新版本后再保存。",
          currentRevision: result.currentRevision,
        },
        409,
      );
    }

    return jsonResponse({ revision: result.revision, updatedAt: result.updatedAt });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      return jsonResponse(
        { ok: false, error: "版本冲突：保险库已被初始化，请先拉取最新版本。" },
        409,
      );
    }
    console.error("[api/vault] PUT failed:", error);
    return jsonResponse({ ok: false, error: "保存密文包失败，请稍后重试。" }, 500);
  }
}
