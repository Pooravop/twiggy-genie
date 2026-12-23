import { z } from "zod";
import { verifyPassword } from "@/auth/password";
import { sessionCookie } from "@/auth/request";
import { createToken } from "@/auth/tokens";
import { getUserByEmail, publicProfile } from "@/auth/users";

const Body = z.object({
  email: z.string().transform((e) => e.trim().toLowerCase()),
  password: z.string(),
});

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "email and password are required" }, { status: 400 });

  const user = await getUserByEmail(parsed.data.email);
  const ok = user?.passwordHash && (await verifyPassword(parsed.data.password, user.passwordHash));
  // same message either way, so the form doesn't reveal which emails exist
  if (!user || !ok) return Response.json({ error: "wrong email or password" }, { status: 401 });

  const token = await createToken(user.id, 30);
  return Response.json({ user: publicProfile(user) }, { headers: { "set-cookie": sessionCookie(token) } });
}
