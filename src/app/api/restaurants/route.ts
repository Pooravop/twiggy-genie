import { z } from "zod";
import { searchRestaurants } from "@/commerce/catalogue";
import { CITY_NAMES, findLocality } from "@/lib/cities";

const Query = z.object({
  city: z.enum(CITY_NAMES as [string, ...string[]]),
  locality: z.string().optional(),
  query: z.string().max(100).optional(),
  cuisine: z.string().max(40).optional(),
  veg_only: z.stringbool().optional(),
  max_price: z.coerce.number().int().positive().optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  min_spice_level: z.coerce.number().int().min(1).max(5).optional(),
});

export async function GET(req: Request) {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = Query.safeParse(params);
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  const { city, locality, ...filters } = parsed.data;
  const loc = findLocality(city, locality)!;
  const results = await searchRestaurants({ city, lat: loc.lat, lng: loc.lng }, filters);
  return Response.json({ results });
}
