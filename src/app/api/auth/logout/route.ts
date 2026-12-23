import { clearSessionCookie, tokenFromRequest } from "@/auth/request";
import { deleteToken } from "@/auth/tokens";

export async function POST(req: Request) {
  const token = tokenFromRequest(req);
  if (token) await deleteToken(token);
  return Response.json({ ok: true }, { headers: { "set-cookie": clearSessionCookie() } });
}
