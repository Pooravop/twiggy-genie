import { z } from "zod";
import { createToken } from "@/auth/tokens";
import { createUser } from "@/auth/users";
import { normalizeCity, normalizeDiet } from "@/lib/profile";

// Contract endpoint for the organiser's automated tests. Creates a fresh user
// with the given profile and returns a bearer token for /mcp.
// Lenient on spelling ("Non-Veg", "bangalore", "peanuts") so a test doesn't
// fail on a typo, strict on anything we can't map.
const Body = z.object({
  diet: z.string(),
  allergens: z.array(z.string()).max(20).default([]),
  city: z.string(),
  budget: z.coerce.number().int().positive().max(100000).default(500),
});

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  const diet = normalizeDiet(parsed.data.diet);
  const city = normalizeCity(parsed.data.city);
  if (!diet) {
    return Response.json({ error: "diet must be one of veg, jain, eggetarian, nonveg" }, { status: 400 });
  }
  if (!city) {
    return Response.json(
      { error: "city must be one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune" },
      { status: 400 },
    );
  }

  const user = await createUser({
    name: "Eval user",
    diet,
    allergens: parsed.data.allergens,
    city,
    budget: parsed.data.budget,
  });
  // long expiry so a token made during judging still works until 31 Jan
  const token = await createToken(user.id, 60);
  return Response.json({ token });
}
