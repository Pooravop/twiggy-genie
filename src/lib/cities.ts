// A few preset localities per city. Picking one at signup gives us lat/lng
// for the ETA without needing a geocoding API.

export type Locality = { name: string; lat: number; lng: number };

export const CITIES: Record<string, Locality[]> = {
  Bengaluru: [
    { name: "City centre", lat: 12.968, lng: 77.5871 },
    { name: "Indiranagar", lat: 12.9719, lng: 77.6412 },
    { name: "Koramangala", lat: 12.9352, lng: 77.6245 },
  ],
  Mumbai: [
    { name: "City centre", lat: 19.059, lng: 72.8782 },
    { name: "Bandra West", lat: 19.0596, lng: 72.8295 },
    { name: "Andheri East", lat: 19.1136, lng: 72.8697 },
  ],
  Delhi: [
    { name: "City centre", lat: 28.6225, lng: 77.2146 },
    { name: "Connaught Place", lat: 28.6315, lng: 77.2167 },
    { name: "Hauz Khas", lat: 28.5494, lng: 77.2001 },
  ],
  Hyderabad: [
    { name: "City centre", lat: 17.3892, lng: 78.4804 },
    { name: "Banjara Hills", lat: 17.4156, lng: 78.4347 },
    { name: "Secunderabad", lat: 17.4399, lng: 78.4983 },
  ],
  Chennai: [
    { name: "City centre", lat: 13.0689, lng: 80.2747 },
    { name: "T Nagar", lat: 13.0418, lng: 80.2341 },
    { name: "Adyar", lat: 13.0012, lng: 80.2565 },
  ],
  Pune: [
    { name: "City centre", lat: 18.5116, lng: 73.8745 },
    { name: "Koregaon Park", lat: 18.5362, lng: 73.894 },
    { name: "Kothrud", lat: 18.5074, lng: 73.8077 },
  ],
};

export const CITY_NAMES = Object.keys(CITIES);

export function findLocality(city: string, name?: string) {
  const list = CITIES[city];
  if (!list) return null;
  return list.find((l) => l.name === name) ?? list[0];
}
