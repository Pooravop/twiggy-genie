import { z } from "zod";
import { currentUser, unauthorized } from "@/auth/request";
import { addToCart, getCart } from "@/commerce/cart";
import { CommerceError } from "@/commerce/errors";

export async function GET(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();
  return Response.json(await getCart(user));
}

const Body = z.object({
  dish_id: z.string(),
  quantity: z.number().int().min(0).max(20),
  mode: z.enum(["add", "set"]).optional(),
  replace_cart: z.boolean().optional(),
});

export async function POST(req: Request) {
  const user = await currentUser(req);
  if (!user) return unauthorized();

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  try {
    return Response.json(await addToCart(user, parsed.data));
  } catch (err) {
    if (err instanceof CommerceError) {
      return Response.json({ error: err.message, code: err.code }, { status: 409 });
    }
    throw err;
  }
}
