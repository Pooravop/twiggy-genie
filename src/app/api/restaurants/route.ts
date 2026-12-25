import { z } from "zod";
import { currentUser } from "@/auth/request";
import { searchRestaurants } from "@/commerce/catalogue";
import { deliverToFromParams } from "@/commerce/deliver-to";

const Filters = z.object({
  query: z.string().max(100).optional(),
  restaurant: z.string().max(60).optional(),
  cuisine: z.string().max(40).optional(),
  veg_only: z.stringbool().optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice_level: z.coerce.number().int().min(1).max(5).optional(),
  max_spice_level: z.coerce.number().int().min(1).max(5).optional(),
});

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const user = await currentUser(req);
  const to = deliverToFromParams(user, params);
  if (!to) return Response.json({ error: "log in, or pass a city" }, { status: 400 });

  const { city: _city, locality: _locality, ...rest } = Object.fromEntries(params);
  const parsed = Filters.safeParse(rest);
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  return Response.json(await searchRestaurants(to, parsed.data, user ?? undefined));
}
