import { userIdForToken } from "./tokens";
import { getUser } from "./users";

export const SESSION_COOKIE = "twiggy_session";

// Bearer header (MCP clients, scripts) or the session cookie (web app)
export function tokenFromRequest(req: Request) {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();

  const cookie = req.headers.get("cookie") ?? "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export async function currentUser(req: Request) {
  const token = tokenFromRequest(req);
  if (!token) return null;
  const userId = await userIdForToken(token);
  return userId ? getUser(userId) : null;
}

export function sessionCookie(token: string, maxAgeDays = 30) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeDays * 86400}${secure}`;
}

export function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function unauthorized() {
  return Response.json({ error: "not logged in" }, { status: 401 });
}
