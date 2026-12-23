import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import * as schema from "./schema";

// Production uses Postgres (Neon) through DATABASE_URL. Without it we fall back
// to PGlite, an embedded Postgres, so local dev and tests need no setup.
// PGLITE_DIR=memory:// gives a throwaway in-memory db for tests.

function createDb() {
  const url = process.env.DATABASE_URL;
  if (url) {
    // prepare: false because Neon's pooler runs pgbouncer in transaction mode
    const client = postgres(url, { prepare: false, max: 5 });
    return { kind: "postgres" as const, db: drizzlePostgres(client, { schema }) };
  }
  if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. PGlite can't write to disk on Vercel.");
  }
  const client = new PGlite(process.env.PGLITE_DIR ?? ".pglite");
  return { kind: "pglite" as const, db: drizzlePglite(client, { schema }) };
}

type Conn = ReturnType<typeof createDb>;

// keep one connection across next dev hot reloads
const g = globalThis as unknown as { twiggyDb?: Conn };
const conn = g.twiggyDb ?? createDb();
g.twiggyDb = conn;

// Both drivers share the same query builder, so the rest of the app only
// sees one type.
export const db = conn.db as unknown as ReturnType<typeof drizzlePostgres<typeof schema>>;

export async function runMigrations() {
  const migrationsFolder = "drizzle";
  if (conn.kind === "postgres") await migratePostgres(conn.db, { migrationsFolder });
  else await migratePglite(conn.db, { migrationsFolder });
}

export { schema };
