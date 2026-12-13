export type PlaceTier = "continent" | "country" | "city" | "village";

export interface GeoPlace {
  id: string;
  name: string;
  tier: PlaceTier;
  lat: number;
  lon: number;
  region?: string;
  displayName?: string;
}

export const EARTH_RADIUS = 1.48;
export const MIN_ZOOM_DIST = 1.6;
export const MAX_ZOOM_DIST = 8.2;
export const DEFAULT_ZOOM_DIST = 4.65;

export function latLonToVec3Tuple(
  latDeg: number,
  lonDeg: number,
  radius = EARTH_RADIUS
): [number, number, number] {
  const phi = (90 - latDeg) * (Math.PI / 180);
  const theta = (lonDeg + 180) * (Math.PI / 180);
  return [
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta),
  ];
}

export function vec3ToLatLon(x: number, y: number, z: number): { lat: number; lon: number } {
  const len = Math.hypot(x, y, z) || 1;
  const nx = x / len;
  const ny = Math.max(-1, Math.min(1, y / len));
  const nz = z / len;

  const phi = Math.acos(ny);
  const lat = 90 - phi * (180 / Math.PI);

  let theta = Math.atan2(nz, -nx);
  if (theta < 0) theta += Math.PI * 2;
  let lon = theta * (180 / Math.PI) - 180;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;

  return {
    lat: Number(lat.toFixed(5)),
    lon: Number(lon.toFixed(5)),
  };
}

export function getZoomLayerLabel(dist: number): string {
  if (dist <= 2.18) return "TOWNS & VILLAGES";
  if (dist <= 2.95) return "CITIES";
  if (dist <= 4.35) return "COUNTRIES";
  return "CONTINENTS";
}

export function getAltitudeKm(dist: number): number {
  const altRatio = Math.max(0.001, (dist - EARTH_RADIUS) / (DEFAULT_ZOOM_DIST - EARTH_RADIUS));
  return Math.max(12, Math.round(altRatio * 12742));
}

export function zoomDistToLeafletZoom(dist: number): number {
  const clamped = Math.max(MIN_ZOOM_DIST, Math.min(MAX_ZOOM_DIST, dist));
  const t = 1 - (clamped - MIN_ZOOM_DIST) / (MAX_ZOOM_DIST - MIN_ZOOM_DIST);
  return Math.max(2, Math.min(15, Math.round(2 + t * 12)));
}

export function leafletZoomToZoomDist(zoom: number): number {
  const z = Math.max(2, Math.min(16, zoom));
  const t = (z - 2) / 12;
  return Math.max(MIN_ZOOM_DIST, Math.min(MAX_ZOOM_DIST, MAX_ZOOM_DIST - t * (MAX_ZOOM_DIST - MIN_ZOOM_DIST)));
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
