import { runMigrations } from "@/db";
import { seedCatalogue } from "@/db/seed";
import { findLocality } from "@/lib/cities";

let ready: Promise<unknown> | null = null;

// every test file gets its own in-memory PGlite (PGLITE_DIR=memory://)
export function setupDb() {
  ready ??= runMigrations().then(seedCatalogue);
  return ready;
}

export function cityCentre(city: string) {
  const loc = findLocality(city)!;
  return { city, lat: loc.lat, lng: loc.lng };
}
