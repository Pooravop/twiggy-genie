import { CommerceError } from "@/commerce/errors";

// Rule breaks (closed, cart changed, bad confirmation) come back as 409 with the code,
// so the web app can show the message. Anything else is a real bug and should throw.
export async function commerceResponse(run: () => Promise<unknown>) {
  try {
    return Response.json(await run());
  } catch (err) {
    if (err instanceof CommerceError) {
      const status = err.code === "ORDER_NOT_FOUND" ? 404 : 409;
      return Response.json({ error: err.message, code: err.code }, { status });
    }
    throw err;
  }
}

export function orderIdFrom(raw: string) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}
