import { z } from "zod";
import { currentUser, unauthorized } from "@/auth/request";
import { ProfileInput, publicProfile, updateProfile } from "@/auth/users";

export async function GET(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  return Response.json({ user: publicProfile(user) });
}

export async function PUT(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();

  const parsed = ProfileInput.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  const updated = await updateProfile(user.id, parsed.data);
  return Response.json({ user: publicProfile(updated) });
}
