import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { db, schema } from "@/db";

const DAY_MS = 24 * 60 * 60 * 1000;

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// The same token works as the web session cookie and as the MCP bearer token.
export async function createToken(userId: number, days = 60) {
  const token = `tg_${randomBytes(24).toString("base64url")}`;
  await db.insert(schema.tokens).values({
    tokenHash: sha256(token),
    userId,
    expiresAt: new Date(Date.now() + days * DAY_MS),
  });
  return token;
}

export async function userIdForToken(token: string) {
  const [row] = await db
    .select({ userId: schema.tokens.userId })
    .from(schema.tokens)
    .where(and(eq(schema.tokens.tokenHash, sha256(token)), gt(schema.tokens.expiresAt, new Date())));
  return row?.userId ?? null;
}

export async function deleteToken(token: string) {
  await db.delete(schema.tokens).where(eq(schema.tokens.tokenHash, sha256(token)));
}
