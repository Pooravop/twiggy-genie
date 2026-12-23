import { z } from "zod";
import { hashPassword } from "@/auth/password";
import { sessionCookie } from "@/auth/request";
import { createToken } from "@/auth/tokens";
import { createUser, getUserByEmail, ProfileInput, publicProfile } from "@/auth/users";

const Body = ProfileInput.extend({
  email: z.email().transform((e) => e.toLowerCase()),
  password: z.string().min(8).max(100),
});

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  const { email, password, ...profile } = parsed.data;

  if (await getUserByEmail(email)) {
    return Response.json({ error: "an account with this email already exists" }, { status: 409 });
  }

  const user = await createUser(profile, { email, passwordHash: await hashPassword(password) });
  const token = await createToken(user.id, 30);
  return Response.json(
    { user: publicProfile(user) },
    { status: 201, headers: { "set-cookie": sessionCookie(token) } },
  );
}
