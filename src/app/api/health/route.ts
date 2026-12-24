import { sql } from "drizzle-orm";
import { db } from "@/db";

export const dynamic = "force-dynamic";

// Also touches the db, so this fails loudly if Neon is down or misconfigured.
export async function GET() {
  const started = Date.now();
  try {
    await db.execute(sql`select 1`);
    return Response.json({ ok: true, db_ms: Date.now() - started, time: new Date().toISOString() });
  } catch (err) {
    console.error("health check failed", err);
    return Response.json({ ok: false, error: "database unreachable" }, { status: 503 });
  }
}
