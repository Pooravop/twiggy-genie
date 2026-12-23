// Fixed average rider speed in city traffic. Straight line distance, no road
// routing, so this is an estimate on purpose.
export const RIDER_SPEED_KMPH = 20;

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6371;
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function travelMinutes(distanceKm: number) {
  return Math.ceil((distanceKm / RIDER_SPEED_KMPH) * 60);
}

// ETA for food that takes prepMinutes to cook at a restaurant distanceKm away
export function deliveryEtaMinutes(prepMinutes: number, distanceKm: number) {
  return prepMinutes + travelMinutes(distanceKm);
}
