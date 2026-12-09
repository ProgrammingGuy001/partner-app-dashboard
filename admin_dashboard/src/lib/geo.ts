/** Straight-line metres between two points (haversine). */
export function distanceM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * rad) / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(((lon2 - lon1) * rad) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

// The backend accepts 10–5000 m (app/schemas/job.py). A pincode smaller than 1 km is
// still given 1 km, since its centre is only an estimate.
export const PINCODE_MIN_RADIUS = 1000;
export const PINCODE_MAX_RADIUS = 5000;

/** Radius from a pincode's centre that reaches its corners, rounded up to 100 m and clamped. */
export function pincodeRadius(south: number, north: number, west: number, east: number): number {
  const half = distanceM(south, west, north, east) / 2;
  return Math.min(PINCODE_MAX_RADIUS, Math.max(PINCODE_MIN_RADIUS, Math.ceil(half / 100) * 100));
}

/** Centre and covering radius of an Indian pincode, from OpenStreetMap's Nominatim. */
export async function lookupPincode(pincode: string): Promise<{ lat: number; lng: number; radius: number } | null> {
  if (!/^\d{6}$/.test(pincode)) return null;
  const res = await fetch(
    `https://nominatim.openstreetmap.org/search?postalcode=${pincode}&country=India&format=json&limit=1`,
  );
  const [hit] = (await res.json()) as { lat: string; lon: string; boundingbox?: string[] }[];
  if (!hit) return null;
  const [south, north, west, east] = (hit.boundingbox ?? []).map(Number);
  const radius = [south, north, west, east].every(Number.isFinite)
    ? pincodeRadius(south, north, west, east)
    : PINCODE_MAX_RADIUS;
  return { lat: Number(hit.lat), lng: Number(hit.lon), radius };
}
