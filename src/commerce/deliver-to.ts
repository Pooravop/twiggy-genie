import type { User } from "@/auth/users";
import { findLocality } from "@/lib/cities";
import type { DeliverTo } from "./catalogue";

export function deliverToUser(user: User): DeliverTo {
  return { city: user.city, lat: user.lat, lng: user.lng };
}

// Logged in users always get their own address. Anyone else can browse by
// passing ?city= (and optionally ?locality=).
export function deliverToFromParams(user: User | null, params: URLSearchParams): DeliverTo | null {
  if (user) return deliverToUser(user);
  const city = params.get("city") ?? "";
  const loc = findLocality(city, params.get("locality") ?? undefined);
  return loc ? { city, lat: loc.lat, lng: loc.lng } : null;
}
