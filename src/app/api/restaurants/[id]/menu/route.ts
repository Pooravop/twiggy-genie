import { currentUser } from "@/auth/request";
import { getMenu } from "@/commerce/catalogue";
import { deliverToFromParams } from "@/commerce/deliver-to";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await currentUser(req);
  const to = deliverToFromParams(user, new URL(req.url).searchParams);
  if (!to) return Response.json({ error: "log in, or pass a city" }, { status: 400 });

  const menu = await getMenu(id, to, user ?? undefined);
  if (!menu) return Response.json({ error: `no restaurant with id ${id}` }, { status: 404 });
  return Response.json(menu);
}
