import type { GeoFix, PlaceInfo } from '../storage/db';

/**
 * Watches GPS while the capture screen is active. Never blocks capture: if
 * permission is denied or no fix arrives, `latest` stays null.
 */
export class GeoWatcher {
  private watchId: number | null = null;
  latest: GeoFix | null = null;

  start(): void {
    if (this.watchId !== null || !('geolocation' in navigator)) return;
    this.latest = null;
    try {
      this.watchId = navigator.geolocation.watchPosition(
        (p) => {
          this.latest = {
            lat: p.coords.latitude,
            lon: p.coords.longitude,
            accuracy: p.coords.accuracy,
            altitude: p.coords.altitude,
            at: p.timestamp,
          };
        },
        (err) => console.info('geolocation unavailable', err.message),
        { enableHighAccuracy: true, maximumAge: 30_000 },
      );
    } catch (err) {
      console.info('geolocation unavailable', err);
    }
  }

  stop(): void {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
  }
}

/** Subset of BigDataCloud's reverse-geocode-client response we use. */
export interface ReverseGeocodeResponse {
  locality?: string;
  city?: string;
  principalSubdivision?: string;
  countryName?: string;
}

/** "Neighborhood, City", falling back to "City, Region" (or country). */
export function placeLabel(r: ReverseGeocodeResponse): string | null {
  const clean = (s?: string) => s?.trim() || undefined;
  const locality = clean(r.locality);
  const city = clean(r.city);
  const region = clean(r.principalSubdivision) ?? clean(r.countryName);
  if (locality && city && locality !== city) return `${locality}, ${city}`;
  const main = city ?? locality;
  if (main && region && main !== region) return `${main}, ${region}`;
  return main ?? region ?? null;
}

/**
 * Keyless client-side reverse geocode (BigDataCloud). Sends only the
 * coordinates. Returns null offline or on any failure.
 */
export async function reverseGeocode(lat: number, lon: number, fetchFn: typeof fetch = fetch): Promise<PlaceInfo | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const url =
    'https://api.bigdatacloud.net/data/reverse-geocode-client' +
    `?latitude=${lat.toFixed(5)}&longitude=${lon.toFixed(5)}&localityLanguage=en`;
  try {
    const res = await fetchFn(url);
    if (!res.ok) return null;
    const label = placeLabel((await res.json()) as ReverseGeocodeResponse);
    return label ? { label, lat, lon, fetchedAt: Date.now() } : null;
  } catch {
    return null;
  }
}
