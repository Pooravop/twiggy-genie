import { currentUser } from "@/auth/request";
import { getMenu } from "@/commerce/catalogue";
import { deliverToFromParams } from "@/commerce/deliver-to";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const to = deliverToFromParams(await currentUser(req), new URL(req.url).searchParams);
  if (!to) return Response.json({ error: "log in, or pass a city" }, { status: 400 });

  const menu = await getMenu(id, to);
  if (!menu) return Response.json({ error: `no restaurant with id ${id}` }, { status: 404 });
  return Response.json(menu);
}
