import { jsonResponse, verifyAccess } from "@/lib/access-guard";

export async function POST(request: Request): Promise<Response> {
  const guard = verifyAccess(request);
  if (!guard.ok) {
    return jsonResponse(guard.body, guard.status, guard.headers);
  }
  return jsonResponse({ ok: true }, 200);
}
