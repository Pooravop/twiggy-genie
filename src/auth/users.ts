import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/db";
import { CITY_NAMES, findLocality } from "@/lib/cities";
import { DIETS, normalizeAllergens } from "@/lib/profile";

export type User = typeof schema.users.$inferSelect;

export const ProfileInput = z.object({
  name: z.string().trim().min(1).max(60),
  diet: z.enum(DIETS),
  allergens: z.array(z.string().max(30)).max(20).default([]),
  city: z.enum(CITY_NAMES as [string, ...string[]]),
  locality: z.string().optional(),
  address_line: z.string().trim().max(120).optional(),
  budget: z.number().int().min(50).max(20000).default(500),
});
export type ProfileInput = z.infer<typeof ProfileInput>;

function profileColumns(p: ProfileInput) {
  const loc = findLocality(p.city, p.locality)!;
  const address = [p.address_line, loc.name, p.city].filter(Boolean).join(", ");
  return {
    name: p.name,
    diet: p.diet,
    allergens: normalizeAllergens(p.allergens),
    city: p.city,
    address,
    lat: loc.lat,
    lng: loc.lng,
    defaultBudget: p.budget,
  };
}

export async function createUser(p: ProfileInput, login?: { email: string; passwordHash: string }) {
  const [user] = await db
    .insert(schema.users)
    .values({ ...profileColumns(p), email: login?.email ?? null, passwordHash: login?.passwordHash ?? null })
    .returning();
  return user;
}

export async function updateProfile(userId: number, p: ProfileInput) {
  const [user] = await db
    .update(schema.users)
    .set(profileColumns(p))
    .where(eq(schema.users.id, userId))
    .returning();
  return user;
}

export async function getUser(id: number) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.id, id));
  return user ?? null;
}

export async function getUserByEmail(email: string) {
  const [user] = await db.select().from(schema.users).where(eq(schema.users.email, email));
  return user ?? null;
}

export function publicProfile(u: User) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    diet: u.diet,
    allergens: u.allergens,
    city: u.city,
    address: u.address,
    default_budget: u.defaultBudget,
  };
}
