import { getMenu } from "@/commerce/catalogue";
import { findLocality } from "@/lib/cities";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const url = new URL(req.url);
  const city = url.searchParams.get("city") ?? "";
  const loc = findLocality(city, url.searchParams.get("locality") ?? undefined);
  if (!loc) return Response.json({ error: "city is required" }, { status: 400 });

  const menu = await getMenu(id, { city, lat: loc.lat, lng: loc.lng });
  if (!menu) return Response.json({ error: `no restaurant with id ${id}` }, { status: 404 });
  return Response.json(menu);
}
