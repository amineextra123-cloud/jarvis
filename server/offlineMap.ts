import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";
import jpeg from "jpeg-js";
import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import { DATA_DIR } from "./storage.ts";

export type MapTileStyle = "satellite" | "labels" | "roads" | "tactical" | "street" | "terrain";

export interface OfflinePlaceRecord {
  id: string;
  name: string;
  displayName?: string;
  lat: number;
  lon: number;
  region: string;
  tier: "continent" | "country" | "city" | "village";
}

export const APP_ROOT = path.resolve(String(process.env.JARVIS_APP_ROOT || "").trim() || process.cwd());
export const MAP_CACHE_ROOT = path.join(DATA_DIR, "map-cache");
export const BUNDLED_MAP_CACHE_ROOT = path.join(APP_ROOT, "bundled-map-cache");
export const LEGACY_WORKSPACE_MAP_CACHE = path.resolve(process.cwd(), ".jarvis-data", "map-cache");
const GEOCODE_CACHE_PATH = path.join(MAP_CACHE_ROOT, "geocode-cache.json");
const TILE_SIZE = 256;

const offlineMapRequire = createRequire(import.meta.url);
function loadCountries50m(): Topology<{
  countries: GeometryCollection;
  land: GeometryCollection;
}> {
  const candidates = [
    path.join(APP_ROOT, "server", "data", "countries-50m.json"),
    path.join(process.cwd(), "server", "data", "countries-50m.json"),
    path.resolve(import.meta.dirname, "data", "countries-50m.json"),
  ];
  for (const fp of candidates) {
    if (fs.existsSync(fp)) {
      return JSON.parse(fs.readFileSync(fp, "utf8")) as Topology<{
        countries: GeometryCollection;
        land: GeometryCollection;
      }>;
    }
  }
  return offlineMapRequire("world-atlas/countries-50m.json") as Topology<{
    countries: GeometryCollection;
    land: GeometryCollection;
  }>;
}
const countries50m = loadCountries50m();

function getReadTileRoots(): string[] {
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const r of [MAP_CACHE_ROOT, BUNDLED_MAP_CACHE_ROOT, LEGACY_WORKSPACE_MAP_CACHE]) {
    const res = path.resolve(r);
    if (!seen.has(res)) {
      seen.add(res);
      roots.push(res);
    }
  }
  return roots;
}

const VALID_STYLES = new Set<MapTileStyle>([
  "satellite",
  "labels",
  "roads",
  "tactical",
  "street",
  "terrain",
]);

const KNOWN_ERROR_TILE_MD5 = new Set<string>([
  // CartoDB "API KEY REQUIRED carto.com/basemaps/apikey" watermarked PNG
  "15cb93f3963a637a2e7b76ce967835fc",
]);

export function sanitizeMapStyle(raw: string): MapTileStyle {
  const s = String(raw || "").trim().toLowerCase() as MapTileStyle;
  return VALID_STYLES.has(s) ? s : "satellite";
}

export function detectTileMimeType(buf: Buffer): string {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (buf.length >= 4 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) {
    return "image/webp";
  }
  return "image/png";
}

function isSynthesizedTileBuffer(buf: Buffer): boolean {
  return buf.includes(Buffer.from("jarvis-synth"));
}

export function isValidUpstreamTileBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 100) return false;
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isJpg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isWebp =
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50;
  if (!isPng && !isJpg && !isWebp) return false;

  if (
    buf.includes(Buffer.from("API KEY REQUIRED")) ||
    buf.includes(Buffer.from("carto.com/basemaps"))
  ) {
    return false;
  }

  const md5 = crypto.createHash("md5").update(buf).digest("hex");
  if (KNOWN_ERROR_TILE_MD5.has(md5)) {
    return false;
  }
  return true;
}

// --- Pure Node PNG Encoder with CRC32 + self-describing tEXt chunk ---
const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

export function encodeRgbaToPng(rgba: Uint8Array, width: number, height: number, marker = "jarvis-synth"): Buffer {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowStart + 1);
  }
  const compressed = zlib.deflateSync(raw, { level: 6 });

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const textData = Buffer.from(`Software\0${marker}`, "ascii");

  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("tEXt", textData),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- Web Mercator Projection Helpers ---
export function latLonToTileXY(lat: number, lon: number, zoom: number): { x: number; y: number } {
  const z = Math.max(0, Math.min(18, Math.floor(zoom)));
  const n = 1 << z;
  const clampedLat = Math.max(-85.0511, Math.min(85.0511, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const x = Math.max(0, Math.min(n - 1, Math.floor(((lon + 180) / 360) * n)));
  const y = Math.max(
    0,
    Math.min(n - 1, Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n))
  );
  return { x, y };
}

function tileXToLon(x: number, n: number): number {
  return (x / n) * 360 - 180;
}

function tileYToLat(y: number, n: number): number {
  const r = Math.PI - (2 * Math.PI * y) / n;
  return (180 / Math.PI) * Math.atan(Math.sinh(r));
}

function latToMercatorYFrac(lat: number, z: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const rad = (clamped * Math.PI) / 180;
  const n = 1 << z;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
}

function lonToMercatorXFrac(lon: number, z: number): number {
  return ((lon + 180) / 360) * (1 << z);
}

// --- Natural Earth Vector Index for Fast Offline Tile Rasterization ---
interface IndexedRing {
  coords: Array<[number, number]>;
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

interface IndexedPolygon {
  outer: IndexedRing;
  holes: IndexedRing[];
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

interface VectorIndex {
  polygons: IndexedPolygon[];
  coastSegments: Array<[number, number, number, number]>;
  borderSegments: Array<[number, number, number, number]>;
}

let cachedVectorIndex: VectorIndex | null = null;

function unwrapLonRing(raw: number[][]): IndexedRing | null {
  if (!raw || raw.length < 3) return null;
  const coords: Array<[number, number]> = [];
  let prevLon = raw[0][0];
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let sumAbsLat = 0;

  for (let i = 0; i < raw.length; i++) {
    let lon = raw[i][0];
    const lat = raw[i][1];
    if (i > 0) {
      while (lon - prevLon > 180) lon -= 360;
      while (lon - prevLon < -180) lon += 360;
    }
    prevLon = lon;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    sumAbsLat += Math.abs(lat);
    coords.push([lon, lat]);
  }
  if (Math.abs(coords[coords.length - 1][0] - coords[0][0]) > 180 && sumAbsLat / coords.length > 89.2) {
    return null;
  }
  return { coords, minLon, maxLon, minLat, maxLat };
}

function pointInRing(lon: number, lat: number, ring: IndexedRing): boolean {
  if (lat < ring.minLat || lat > ring.maxLat) return false;
  // Support +/-360 wrapping if ring crosses antimeridian
  const testLons =
    ring.maxLon > 180 ? [lon, lon + 360] : ring.minLon < -180 ? [lon, lon - 360] : [lon];

  for (const tl of testLons) {
    if (tl < ring.minLon || tl > ring.maxLon) continue;
    let inside = false;
    const pts = ring.coords;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0];
      const yi = pts[i][1];
      const xj = pts[j][0];
      const yj = pts[j][1];
      const intersect = yi > lat !== yj > lat && tl < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-12) + xi;
      if (intersect) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

function getVectorIndex(): VectorIndex {
  if (cachedVectorIndex) return cachedVectorIndex;
  const landGeo = feature(countries50m, countries50m.objects.land);
  const countryBorders = mesh(countries50m, countries50m.objects.countries, (a, b) => a !== b);
  const coastlines = mesh(countries50m, countries50m.objects.land);

  const polygons: IndexedPolygon[] = [];
  const pushPoly = (ringsRaw: number[][][]) => {
    const outer = unwrapLonRing(ringsRaw[0]);
    if (!outer) return;
    const holes: IndexedRing[] = [];
    for (let i = 1; i < ringsRaw.length; i++) {
      const hr = unwrapLonRing(ringsRaw[i]);
      if (hr) holes.push(hr);
    }
    polygons.push({
      outer,
      holes,
      minLon: outer.minLon,
      maxLon: outer.maxLon,
      minLat: outer.minLat,
      maxLat: outer.maxLat,
    });
  };

  if (landGeo.type === "FeatureCollection") {
    for (const f of landGeo.features) {
      const g = f.geometry;
      if (!g) continue;
      if (g.type === "Polygon") {
        pushPoly(g.coordinates);
      } else if (g.type === "MultiPolygon") {
        for (const poly of g.coordinates) pushPoly(poly);
      }
    }
  }

  const extractSegments = (lines: number[][][]): Array<[number, number, number, number]> => {
    const segs: Array<[number, number, number, number]> = [];
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        const [lon0, lat0] = line[i - 1];
        const [lon1, lat1] = line[i];
        if (Math.abs(lon1 - lon0) > 180) continue;
        segs.push([lon0, lat0, lon1, lat1]);
      }
    }
    return segs;
  };

  cachedVectorIndex = {
    polygons,
    coastSegments: extractSegments(coastlines.coordinates),
    borderSegments: extractSegments(countryBorders.coordinates),
  };
  return cachedVectorIndex;
}

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function fbm2(x: number, y: number, octaves = 3): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    const xi = Math.floor(x * freq);
    const yi = Math.floor(y * freq);
    const xf = x * freq - xi;
    const yf = y * freq - yi;
    const u = xf * xf * (3 - 2 * xf);
    const v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi);
    const b = hash2(xi + 1, yi);
    const c = hash2(xi, yi + 1);
    const d = hash2(xi + 1, yi + 1);
    value += (a + (b - a) * u + (c + (d - c) * u - (a + (b - a) * u)) * v) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return value;
}

function drawTileLine(
  rgba: Uint8Array,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number,
  alpha: number
) {
  let ix0 = Math.round(x0);
  let iy0 = Math.round(y0);
  const ix1 = Math.round(x1);
  const iy1 = Math.round(y1);
  const dx = Math.abs(ix1 - ix0);
  const dy = Math.abs(iy1 - iy0);
  const sx = ix0 < ix1 ? 1 : -1;
  const sy = iy0 < iy1 ? 1 : -1;
  let err = dx - dy;

  for (let steps = 0; steps < 600; steps++) {
    if (ix0 >= 0 && ix0 < TILE_SIZE && iy0 >= 0 && iy0 < TILE_SIZE) {
      const idx = (iy0 * TILE_SIZE + ix0) * 4;
      rgba[idx] = Math.round(rgba[idx] * (1 - alpha) + r * alpha);
      rgba[idx + 1] = Math.round(rgba[idx + 1] * (1 - alpha) + g * alpha);
      rgba[idx + 2] = Math.round(rgba[idx + 2] * (1 - alpha) + b * alpha);
      rgba[idx + 3] = Math.max(rgba[idx + 3], Math.round(Math.min(1, alpha) * 255));
    }
    if (ix0 === ix1 && iy0 === iy1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      ix0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      iy0 += sy;
    }
  }
}

export function synthesizeOfflineMapTilePng(style: MapTileStyle, z: number, x: number, y: number): Buffer {
  const safeZ = Math.max(0, Math.min(18, Math.floor(z)));
  const n = 1 << safeZ;
  const normX = ((Math.floor(x) % n) + n) % n;
  const clampY = Math.max(0, Math.min(n - 1, Math.floor(y)));

  const lonMin = tileXToLon(normX, n);
  const lonMax = tileXToLon(normX + 1, n);
  const latMax = tileYToLat(clampY, n);
  const latMin = tileYToLat(clampY + 1, n);

  const vec = getVectorIndex();

  if (style === "labels" || style === "roads") {
    const overlay = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
    const toPxOverlay = (lon: number, lat: number): [number, number] => [
      (lonToMercatorXFrac(lon, safeZ) - normX) * TILE_SIZE,
      (latToMercatorYFrac(lat, safeZ) - clampY) * TILE_SIZE,
    ];
    const padO = Math.max(1.5, (lonMax - lonMin) * 0.15);
    const drawOverlaySegs = (segs: Array<[number, number, number, number]>, r: number, g: number, b: number, a: number) => {
      for (const [lo0, la0, lo1, la1] of segs) {
        if (Math.max(lo0, lo1) < lonMin - padO || Math.min(lo0, lo1) > lonMax + padO) continue;
        if (Math.max(la0, la1) < latMin - padO || Math.min(la0, la1) > latMax + padO) continue;
        const [x0, y0] = toPxOverlay(lo0, la0);
        const [x1, y1] = toPxOverlay(lo1, la1);
        drawTileLine(overlay, x0, y0, x1, y1, r, g, b, a);
      }
    };
    if (style === "labels") {
      drawOverlaySegs(vec.borderSegments, 255, 255, 255, 0.45);
      drawOverlaySegs(vec.coastSegments, 186, 230, 253, 0.35);
    } else if (safeZ >= 10) {
      drawOverlaySegs(vec.coastSegments, 224, 242, 254, 0.25);
    }
    return encodeRgbaToPng(overlay, TILE_SIZE, TILE_SIZE, "jarvis-synth");
  }

  const tilePolys = vec.polygons.filter((p) => {
    if (p.maxLat < latMin || p.minLat > latMax) return false;
    if (p.maxLon >= lonMin && p.minLon <= lonMax) return true;
    if (p.maxLon > 180 && p.maxLon - 360 >= lonMin && p.minLon - 360 <= lonMax) return true;
    if (p.minLon < -180 && p.maxLon + 360 >= lonMin && p.minLon + 360 <= lonMax) return true;
    return false;
  });

  // Sample land mask on a 64x64 grid then bilinearly smooth & add full 256x256 biome detail for crisp speed
  const GRID = 64;
  const STEP = TILE_SIZE / GRID;
  const landGrid = new Float32Array((GRID + 1) * (GRID + 1));

  for (let gy = 0; gy <= GRID; gy++) {
    const py = gy * STEP;
    const ty = clampY + py / TILE_SIZE;
    const lat = tileYToLat(ty, n);
    for (let gx = 0; gx <= GRID; gx++) {
      const px = gx * STEP;
      const lon = tileXToLon(normX + px / TILE_SIZE, n);
      let isLand = false;
      for (const poly of tilePolys) {
        if (pointInRing(lon, lat, poly.outer)) {
          let inHole = false;
          for (const hole of poly.holes) {
            if (pointInRing(lon, lat, hole)) {
              inHole = true;
              break;
            }
          }
          if (!inHole) {
            isLand = true;
            break;
          }
        }
      }
      landGrid[gy * (GRID + 1) + gx] = isLand ? 1 : 0;
    }
  }

  const rgba = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
  // Precompute tile-level scale for seamless world-space FBM detail across zooms
  const fineFreqScale = Math.min(26, 0.25 * Math.pow(1.42, safeZ));

  for (let py = 0; py < TILE_SIZE; py++) {
    const ty = clampY + py / TILE_SIZE;
    const lat = tileYToLat(ty, n);
    const absLat = Math.abs(lat);
    const gyF = py / STEP;
    const gy0 = Math.min(GRID - 1, Math.floor(gyF));
    const fy = gyF - gy0;

    for (let px = 0; px < TILE_SIZE; px++) {
      const lon = tileXToLon(normX + px / TILE_SIZE, n);
      const gxF = px / STEP;
      const gx0 = Math.min(GRID - 1, Math.floor(gxF));
      const fx = gxF - gx0;

      const l00 = landGrid[gy0 * (GRID + 1) + gx0];
      const l10 = landGrid[gy0 * (GRID + 1) + gx0 + 1];
      const l01 = landGrid[(gy0 + 1) * (GRID + 1) + gx0];
      const l11 = landGrid[(gy0 + 1) * (GRID + 1) + gx0 + 1];
      const landMix = (l00 * (1 - fx) + l10 * fx) * (1 - fy) + (l01 * (1 - fx) + l11 * fx) * fy;
      const isLand = landMix >= 0.45;
      const shelf = 1 - Math.abs(landMix - 0.5) * 1.4;

      const nMacro = fbm2((lon + 180) * 0.055, (lat + 90) * 0.055, 3);
      const nFine = fbm2((lon + 180) * fineFreqScale * 0.45, (lat + 90) * fineFreqScale * 0.45, 2);
      const nMicro = safeZ >= 6 ? fbm2((lon + 180) * fineFreqScale * 2.2, (lat + 90) * fineFreqScale * 2.2, 2) : 0.5;

      let r = 0;
      let g = 0;
      let b = 0;

      if (style === "tactical") {
        if (!isLand) {
          r = 6 + shelf * 5;
          g = 8 + shelf * 7;
          b = 11 + shelf * 9;
        } else {
          const ridge = Math.max(0, nFine - 0.45) * 28;
          r = 22 + nMacro * 12 + ridge * 0.6;
          g = 25 + nMacro * 14 + ridge * 0.7;
          b = 30 + nMacro * 16 + ridge * 0.8;
        }
      } else if (style === "street") {
        if (!isLand) {
          r = 22 + nFine * 8;
          g = 46 + nFine * 12;
          b = 76 + nFine * 14;
        } else {
          r = 212 + (nFine - 0.5) * 16;
          g = 215 + (nFine - 0.5) * 14;
          b = 204 + (nFine - 0.5) * 14;
        }
      } else if (style === "terrain") {
        if (!isLand) {
          r = 16 + shelf * 14;
          g = 48 + shelf * 28;
          b = 84 + shelf * 32;
        } else {
          const elev = nMacro * 0.55 + nFine * 0.35 + (nMicro - 0.5) * 0.2;
          r = 78 + elev * 95;
          g = 118 + elev * 52;
          b = 72 + elev * 55;
          if (elev > 0.68) {
            r += 48;
            g += 46;
            b += 46;
          }
        }
      } else {
        // SATELLITE IMAGERY BASE (continuous biome/bathymetry/highland relief)
        if (!isLand) {
          const shallow = Math.pow(Math.max(0, 1 - Math.abs(landMix) * 0.8) * shelf, 1.15);
          const bathy = (nMacro - 0.5) * 14 + (nFine - 0.5) * 8 + (nMicro - 0.5) * 5;
          r = 9 + shallow * 22 + bathy * 0.25;
          g = 30 + shallow * 52 + bathy * 0.45;
          b = 64 + shallow * 56 + bathy * 0.68;
          if (absLat > 77 + nMacro * 5) {
            const ice = Math.min(1, (absLat - 77) / 6);
            r = r * (1 - ice) + 218 * ice;
            g = g * (1 - ice) + 228 * ice;
            b = b * (1 - ice) + 238 * ice;
          }
        } else {
          const subtropical = Math.exp(-Math.pow((absLat - 23) / 11, 2));
          const polar = Math.max(0, Math.min(1, (absLat - 65 + (nMacro - 0.5) * 8) / 10));
          const arid = Math.max(0, Math.min(1, subtropical * (0.4 + nMacro * 0.8)));
          const ridge = Math.max(0, (nFine * 0.62 + nMacro * 0.38 - 0.5) * 2.15);
          const micro = (nMicro - 0.5) * 22;

          r = 40 + nFine * 28 + ridge * 34 + micro * 0.8;
          g = 80 + nMacro * 24 + nFine * 20 + ridge * 18 + micro;
          b = 44 + nFine * 14 + ridge * 18 + micro * 0.7;

          const tropic = Math.exp(-Math.pow(lat / 14, 2)) * (1 - arid);
          r = r * (1 - tropic) + (26 + nFine * 18 + micro * 0.5) * tropic;
          g = g * (1 - tropic) + (74 + nMacro * 24 + micro * 0.8) * tropic;
          b = b * (1 - tropic) + (32 + nFine * 12 + micro * 0.4) * tropic;

          r = r * (1 - arid) + (166 + nFine * 26 + micro * 0.7) * arid;
          g = g * (1 - arid) + (140 + nFine * 18 + micro * 0.6) * arid;
          b = b * (1 - arid) + (96 + nFine * 14 + micro * 0.5) * arid;

          if (ridge > 0.3) {
            const alpine = Math.min(1, (ridge - 0.3) * 1.4);
            r = r * (1 - alpine) + (180 + nFine * 30) * alpine;
            g = g * (1 - alpine) + (178 + nFine * 30) * alpine;
            b = b * (1 - alpine) + (178 + nFine * 30) * alpine;
          }
          if (polar > 0) {
            r = r * (1 - polar) + (224 + nFine * 16) * polar;
            g = g * (1 - polar) + (232 + nFine * 14) * polar;
            b = b * (1 - polar) + (240 + nFine * 12) * polar;
          }
        }
      }

      const idx = (py * TILE_SIZE + px) * 4;
      rgba[idx] = Math.max(0, Math.min(255, Math.round(r)));
      rgba[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rgba[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
      rgba[idx + 3] = 255;
    }
  }

  // Draw crisp coastlines & international borders onto the tile
  const toPx = (lon: number, lat: number): [number, number] => [
    (lonToMercatorXFrac(lon, safeZ) - normX) * TILE_SIZE,
    (latToMercatorYFrac(lat, safeZ) - clampY) * TILE_SIZE,
  ];

  const pad = Math.max(1.5, (lonMax - lonMin) * 0.15);
  const drawSegList = (segs: Array<[number, number, number, number]>, r: number, g: number, b: number, a: number) => {
    for (const [lo0, la0, lo1, la1] of segs) {
      if (Math.max(lo0, lo1) < lonMin - pad || Math.min(lo0, lo1) > lonMax + pad) continue;
      if (Math.max(la0, la1) < latMin - pad || Math.min(la0, la1) > latMax + pad) continue;
      const [x0, y0] = toPx(lo0, la0);
      const [x1, y1] = toPx(lo1, la1);
      drawTileLine(rgba, x0, y0, x1, y1, r, g, b, a);
    }
  };

  if (style === "tactical") {
    drawSegList(vec.borderSegments, 148, 163, 184, 0.35);
    drawSegList(vec.coastSegments, 226, 232, 240, 0.55);
  } else if (style === "street") {
    drawSegList(vec.borderSegments, 120, 120, 130, 0.55);
    drawSegList(vec.coastSegments, 71, 85, 105, 0.72);
  } else {
    drawSegList(vec.borderSegments, 255, 255, 255, 0.32);
    drawSegList(vec.coastSegments, 210, 238, 255, 0.42);
  }

  // Subtle zoomed road/grid overlay in street/tactical high zooms so local offline detail looks sharp
  if (safeZ >= 10 && (style === "street" || style === "tactical")) {
    const gridPx = style === "street" ? 32 : 64;
    const col = style === "street" ? [255, 246, 214, 0.45] : [180, 215, 235, 0.12];
    for (let g = gridPx; g < TILE_SIZE; g += gridPx) {
      drawTileLine(rgba, g, 0, g, TILE_SIZE - 1, col[0], col[1], col[2], col[3]);
      drawTileLine(rgba, 0, g, TILE_SIZE - 1, g, col[0], col[1], col[2], col[3]);
    }
  }

  return encodeRgbaToPng(rgba, TILE_SIZE, TILE_SIZE, "jarvis-synth");
}

export function getUpstreamTileUrl(style: MapTileStyle, z: number, x: number, y: number): string {
  switch (style) {
    case "labels":
      return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;
    case "roads":
      return `https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/${z}/${y}/${x}`;
    case "tactical":
      return `https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`;
    case "street":
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
    case "terrain":
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/${z}/${y}/${x}`;
    case "satellite":
    default:
      return `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  }
}

export async function getOrRenderMapTile(opts: {
  style: MapTileStyle;
  z: number;
  x: number;
  y: number;
  allowOnlineFetch: boolean;
  upgradeSynthesizedOnline?: boolean;
}): Promise<{ buffer: Buffer; mimeType: string; source: "disk_cache" | "upstream_cached" | "offline_synth" }> {
  const style = sanitizeMapStyle(opts.style);
  const z = Math.max(0, Math.min(18, Math.floor(opts.z)));
  const n = 1 << z;
  const x = ((Math.floor(opts.x) % n) + n) % n;
  const y = Math.max(0, Math.min(n - 1, Math.floor(opts.y)));

  const relTilePath = path.join(style, String(z), String(x), `${y}.png`);
  const writableTilePath = path.join(MAP_CACHE_ROOT, relTilePath);
  let existingDiskBuf: Buffer | null = null;

  for (const rootDir of getReadTileRoots()) {
    const candidatePath = path.join(rootDir, relTilePath);
    if (!fs.existsSync(candidatePath)) continue;
    try {
      const buf = fs.readFileSync(candidatePath);
      const isSynth = isSynthesizedTileBuffer(buf);
      if (!isSynth && !isValidUpstreamTileBuffer(buf)) {
        if (rootDir === MAP_CACHE_ROOT || rootDir === LEGACY_WORKSPACE_MAP_CACHE) {
          try {
            fs.unlinkSync(candidatePath);
          } catch {
            // ignore
          }
        }
      } else if (buf.length > 64) {
        if (!opts.upgradeSynthesizedOnline || !isSynth) {
          return { buffer: buf, mimeType: detectTileMimeType(buf), source: "disk_cache" };
        }
        if (!existingDiskBuf) existingDiskBuf = buf;
      }
    } catch {
      // keep checking fallback roots
    }
  }

  if (opts.allowOnlineFetch) {
    try {
      const url = getUpstreamTileUrl(style, z, x, y);
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) JARVIS-MARK-LVI/1.0",
          Accept: "image/png,image/jpeg,image/webp,*/*",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) {
        const arr = await resp.arrayBuffer();
        const buf = Buffer.from(arr);
        if (isValidUpstreamTileBuffer(buf)) {
          try {
            fs.mkdirSync(path.dirname(writableTilePath), { recursive: true });
            fs.writeFileSync(writableTilePath, buf);
          } catch {
            // Ignore read-only write errors
          }
          return { buffer: buf, mimeType: detectTileMimeType(buf), source: "upstream_cached" };
        }
      }
    } catch {
      // Upstream unreachable — fall back cleanly to offline Natural Earth synthesizer
    }
  }

  if (existingDiskBuf) {
    return { buffer: existingDiskBuf, mimeType: detectTileMimeType(existingDiskBuf), source: "disk_cache" };
  }

  const synth = synthesizeOfflineMapTilePng(style, z, x, y);
  try {
    fs.mkdirSync(path.dirname(writableTilePath), { recursive: true });
    fs.writeFileSync(writableTilePath, synth);
  } catch {
    // Ignore read-only packaging mount write errors
  }
  return { buffer: synth, mimeType: "image/png", source: "offline_synth" };
}

export async function precacheSatelliteArea(opts: {
  lat: number;
  lon: number;
  style?: MapTileStyle;
  minZoom?: number;
  maxZoom?: number;
  radiusTiles?: number;
  includeGlobalBase?: boolean;
  includeLabels?: boolean;
  allowOnlineFetch: boolean;
}): Promise<{
  totalTiles: number;
  upstreamCached: number;
  diskHits: number;
  offlineSynthesized: number;
}> {
  const style = sanitizeMapStyle(opts.style || "satellite");
  const minZoom = Math.max(0, Math.min(16, opts.minZoom ?? 3));
  const maxZoom = Math.max(minZoom, Math.min(15, opts.maxZoom ?? 12));
  const radius = Math.max(0, Math.min(4, opts.radiusTiles ?? 2));
  const includeLabels = opts.includeLabels ?? style !== "street";

  const coords: Array<{ z: number; x: number; y: number }> = [];
  const seen = new Set<string>();
  const addCoord = (z: number, x: number, y: number) => {
    const n = 1 << z;
    const nx = ((x % n) + n) % n;
    if (y < 0 || y >= n) return;
    const key = `${z}/${nx}/${y}`;
    if (!seen.has(key)) {
      seen.add(key);
      coords.push({ z, x: nx, y });
    }
  };

  if (opts.includeGlobalBase) {
    for (let z = 0; z <= 2; z++) {
      const n = 1 << z;
      for (let x = 0; x < n; x++) {
        for (let y = 0; y < n; y++) {
          addCoord(z, x, y);
        }
      }
    }
  }

  for (let z = minZoom; z <= maxZoom; z++) {
    const center = latLonToTileXY(opts.lat, opts.lon, z);
    const r = z <= 4 ? Math.min(radius, 1) : radius;
    for (let dx = -r; dx <= r; dx++) {
      for (let dy = -r; dy <= r; dy++) {
        addCoord(z, center.x + dx, center.y + dy);
      }
    }
  }

  const tasks: Array<{ style: MapTileStyle; z: number; x: number; y: number }> = [];
  for (const c of coords) {
    tasks.push({ style, ...c });
    if (includeLabels && style !== "labels" && style !== "roads") {
      tasks.push({ style: "labels", ...c });
      if (c.z >= 9) {
        tasks.push({ style: "roads", ...c });
      }
    }
  }

  let upstreamCached = 0;
  let diskHits = 0;
  let offlineSynthesized = 0;

  const CONCURRENCY = opts.allowOnlineFetch ? 8 : 2;
  let cursor = 0;
  const worker = async () => {
    while (cursor < tasks.length) {
      const item = tasks[cursor++];
      const res = await getOrRenderMapTile({
        style: item.style,
        z: item.z,
        x: item.x,
        y: item.y,
        allowOnlineFetch: opts.allowOnlineFetch,
        upgradeSynthesizedOnline: opts.allowOnlineFetch,
      });
      if (res.source === "upstream_cached") upstreamCached += 1;
      else if (res.source === "disk_cache") diskHits += 1;
      else offlineSynthesized += 1;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, Math.max(1, tasks.length)) }, () => worker()));

  return {
    totalTiles: tasks.length,
    upstreamCached,
    diskHits,
    offlineSynthesized,
  };
}

type MapCacheStatsResult = {
  cacheDir: string;
  bundledCacheDir: string;
  cachedTiles: number;
  bundledTiles: number;
  satelliteTiles: number;
  labelTiles: number;
  totalBytes: number;
  bundledBytes: number;
  globalBaseReady: boolean;
  worldPackReady: boolean;
};

let cachedStatsSnapshot: { ts: number; data: MapCacheStatsResult } | null = null;

export function getMapCacheStats(forceRefresh = false): MapCacheStatsResult {
  if (!forceRefresh && cachedStatsSnapshot && Date.now() - cachedStatsSnapshot.ts < 15_000) {
    return cachedStatsSnapshot.data;
  }
  const seenTiles = new Set<string>();
  let cachedTiles = 0;
  let bundledTiles = 0;
  let satelliteTiles = 0;
  let labelTiles = 0;
  let totalBytes = 0;
  let bundledBytes = 0;

  const walk = (baseDir: string, dir: string, rootStyle: string, isBundled: boolean) => {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        const nextStyle = rootStyle || ent.name;
        walk(baseDir, full, nextStyle, isBundled);
      } else if (ent.isFile() && ent.name.endsWith(".png")) {
        let sz = 0;
        try {
          sz = fs.statSync(full).size;
        } catch {
          sz = 0;
        }
        if (isBundled) {
          bundledTiles += 1;
          bundledBytes += sz;
        }
        const rel = path.relative(baseDir, full).replace(/\\/g, "/");
        if (!seenTiles.has(rel)) {
          seenTiles.add(rel);
          cachedTiles += 1;
          if (rootStyle === "satellite") satelliteTiles += 1;
          else if (rootStyle === "labels" || rootStyle === "roads") labelTiles += 1;
          totalBytes += sz;
        }
      }
    }
  };

  for (const rootDir of getReadTileRoots()) {
    walk(rootDir, rootDir, "", path.resolve(rootDir) === path.resolve(BUNDLED_MAP_CACHE_ROOT));
  }

  const hasTileAnywhere = (rel: string) =>
    getReadTileRoots().some((rootDir) => fs.existsSync(path.join(rootDir, rel)));

  const globalBaseReady = hasTileAnywhere(path.join("satellite", "2", "1", "1.png"));
  const worldPackReady =
    hasTileAnywhere(path.join("satellite", "5", "16", "12.png")) &&
    hasTileAnywhere(path.join("labels", "5", "16", "12.png"));

  const data: MapCacheStatsResult = {
    cacheDir: MAP_CACHE_ROOT,
    bundledCacheDir: BUNDLED_MAP_CACHE_ROOT,
    cachedTiles,
    bundledTiles,
    satelliteTiles,
    labelTiles,
    totalBytes,
    bundledBytes,
    globalBaseReady,
    worldPackReady,
  };
  cachedStatsSnapshot = { ts: Date.now(), data };
  return data;
}

// --- Persistent Offline Geocode Cache ---
interface GeocodeCacheFile {
  searches: Record<string, OfflinePlaceRecord[]>;
  reverses: Record<string, OfflinePlaceRecord>;
}

function readGeocodeCache(): GeocodeCacheFile {
  try {
    if (fs.existsSync(GEOCODE_CACHE_PATH)) {
      const raw = JSON.parse(fs.readFileSync(GEOCODE_CACHE_PATH, "utf8")) as Partial<GeocodeCacheFile>;
      return {
        searches: raw.searches && typeof raw.searches === "object" ? raw.searches : {},
        reverses: raw.reverses && typeof raw.reverses === "object" ? raw.reverses : {},
      };
    }
  } catch {
    // ignore corrupt cache
  }
  return { searches: {}, reverses: {} };
}

function writeGeocodeCache(cache: GeocodeCacheFile) {
  try {
    fs.mkdirSync(path.dirname(GEOCODE_CACHE_PATH), { recursive: true });
    fs.writeFileSync(GEOCODE_CACHE_PATH, JSON.stringify(cache, null, 2));
  } catch {
    // ignore read-only fs errors
  }
}

export function getCachedGeocodeSearch(query: string): OfflinePlaceRecord[] | null {
  const key = query.trim().toLowerCase();
  if (!key) return null;
  const cache = readGeocodeCache();
  return cache.searches[key] || null;
}

export function saveCachedGeocodeSearch(query: string, results: OfflinePlaceRecord[]) {
  const key = query.trim().toLowerCase();
  if (!key || !results.length) return;
  const cache = readGeocodeCache();
  cache.searches[key] = results.slice(0, 8);
  const keys = Object.keys(cache.searches);
  if (keys.length > 200) {
    delete cache.searches[keys[0]];
  }
  writeGeocodeCache(cache);
}

export function getCachedGeocodeReverse(lat: number, lon: number): OfflinePlaceRecord | null {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cache = readGeocodeCache();
  return cache.reverses[key] || null;
}

export function saveCachedGeocodeReverse(lat: number, lon: number, place: OfflinePlaceRecord) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cache = readGeocodeCache();
  cache.reverses[key] = place;
  const keys = Object.keys(cache.reverses);
  if (keys.length > 400) {
    delete cache.reverses[keys[0]];
  }
  writeGeocodeCache(cache);
}

// --- Full Offline World Gazetteer (34,540+ Cities, Towns, Villages & 252 Countries) ---
type RawGazetteerTuple = [string, string, number, number, string, "continent" | "country" | "city" | "village", number];

interface IndexedGazetteerItem {
  name: string;
  nameLower: string;
  asciiLower: string;
  lat: number;
  lon: number;
  region: string;
  regionLower: string;
  tier: "continent" | "country" | "city" | "village";
  pop: number;
}

const FALLBACK_GAZETTEER: RawGazetteerTuple[] = [
  ["Casablanca", "Casablanca", 33.5731, -7.5898, "Morocco", "city", 3144909],
  ["Rabat", "Rabat", 34.0209, -6.8416, "Morocco", "city", 1655753],
  ["Chefchaouen", "Chefchaouen", 35.1688, -5.2636, "Morocco", "village", 42786],
  ["Paris", "Paris", 48.8566, 2.3522, "France", "city", 2138551],
  ["London", "London", 51.5072, -0.1276, "United Kingdom", "city", 8961989],
  ["Tokyo", "Tokyo", 35.6762, 139.6503, "Japan", "city", 8336599],
  ["New York", "New York", 40.7128, -74.006, "United States", "city", 8804190],
  ["Dubai", "Dubai", 25.2048, 55.2708, "United Arab Emirates", "city", 2956587],
  ["Cairo", "Cairo", 30.0444, 31.2357, "Egypt", "city", 9606916],
];

let cachedGazetteer: IndexedGazetteerItem[] | null = null;

export function getWorldGazetteer(): IndexedGazetteerItem[] {
  if (cachedGazetteer) return cachedGazetteer;
  const candidates = [
    path.join(APP_ROOT, "server", "data", "world-gazetteer.json"),
    path.join(process.cwd(), "server", "data", "world-gazetteer.json"),
    path.resolve(import.meta.dirname, "data", "world-gazetteer.json"),
  ];
  let rawRows: RawGazetteerTuple[] = FALLBACK_GAZETTEER;
  for (const fp of candidates) {
    if (fs.existsSync(fp)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as RawGazetteerTuple[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          rawRows = parsed;
          break;
        }
      } catch {
        // try next
      }
    }
  }
  cachedGazetteer = rawRows.map((row) => ({
    name: row[0],
    nameLower: row[0].toLowerCase(),
    asciiLower: (row[1] || row[0]).toLowerCase(),
    lat: row[2],
    lon: row[3],
    region: row[4],
    regionLower: row[4].toLowerCase(),
    tier: row[5] || "city",
    pop: Number(row[6] || 0),
  }));
  return cachedGazetteer;
}

export function searchOfflineGazetteer(query: string, limit = 8): OfflinePlaceRecord[] {
  const ql = query.trim().toLowerCase();
  if (!ql) return [];
  const items = getWorldGazetteer();
  const scored: Array<{ score: number; item: IndexedGazetteerItem }> = [];
  for (const item of items) {
    let score = 0;
    if (item.nameLower === ql || item.asciiLower === ql) {
      score = 1_000_000_000 + item.pop;
    } else if (item.nameLower.startsWith(ql) || item.asciiLower.startsWith(ql)) {
      score = 100_000_000 + item.pop;
    } else if (item.nameLower.includes(ql) || item.asciiLower.includes(ql)) {
      score = 10_000_000 + item.pop;
    } else if (item.regionLower.includes(ql)) {
      score = 100_000 + item.pop;
    } else {
      continue;
    }
    if (item.tier === "country") score += 50_000_000;
    scored.push({ score, item });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ item }, idx) => ({
    id: `gaz-${idx}-${item.asciiLower.replace(/[^a-z0-9]+/g, "-")}`,
    name: item.name,
    displayName: item.tier === "country" ? item.name : `${item.name}, ${item.region}`,
    lat: item.lat,
    lon: item.lon,
    region: item.region,
    tier: item.tier,
  }));
}

export function reverseOfflineGazetteer(lat: number, lon: number): { place: OfflinePlaceRecord; distDeg: number } {
  const items = getWorldGazetteer();
  let best = items[0];
  let bestDist = Infinity;
  for (const item of items) {
    if (item.tier === "country") continue;
    const d = Math.hypot(item.lat - lat, item.lon - lon);
    if (d < bestDist) {
      bestDist = d;
      best = item;
    }
  }
  const label = bestDist < 2.5 ? `Near ${best.name}` : `Coordinates ${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
  return {
    distDeg: bestDist,
    place: {
      id: `rev-${lat.toFixed(3)}-${lon.toFixed(3)}`,
      name: label,
      displayName: `${label} (${best.region})`,
      lat,
      lon,
      region: bestDist < 8 ? best.region : "Earth Sector",
      tier: bestDist < 2.5 ? best.tier : "city",
    },
  };
}

// --- Decode PNG or JPEG map tiles into top-down 32-bit BGRA BMP for native Cairo rendering ---
function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngToRgba(buf: Buffer): { width: number; height: number; data: Uint8Array } | null {
  if (buf.length < 24 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return null;
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  const idatParts: Buffer[] = [];
  let palette: Buffer | null = null;

  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === "IHDR" && len >= 13) {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
    } else if (type === "PLTE") {
      palette = chunkData;
    } else if (type === "IDAT") {
      idatParts.push(chunkData);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (!width || !height || width > 1024 || height > 1024 || bitDepth !== 8 || !idatParts.length) {
    return null;
  }
  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 || colorType === 3 ? 1 : 0;
  if (!channels) return null;

  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const stride = width * channels;
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);
  const rgba = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    if (rowOff + stride >= inflated.length) break;
    const filter = inflated[rowOff];
    for (let x = 0; x < stride; x++) {
      const raw = inflated[rowOff + 1 + x];
      const a = x >= channels ? curRow[x - channels] : 0;
      const b = prevRow[x];
      const c = x >= channels ? prevRow[x - channels] : 0;
      let val = raw;
      if (filter === 1) val = (raw + a) & 0xff;
      else if (filter === 2) val = (raw + b) & 0xff;
      else if (filter === 3) val = (raw + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (raw + paethPredictor(a, b, c)) & 0xff;
      curRow[x] = val;
    }
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (colorType === 6) {
        const s = x * 4;
        rgba[dst] = curRow[s];
        rgba[dst + 1] = curRow[s + 1];
        rgba[dst + 2] = curRow[s + 2];
        rgba[dst + 3] = curRow[s + 3];
      } else if (colorType === 2) {
        const s = x * 3;
        rgba[dst] = curRow[s];
        rgba[dst + 1] = curRow[s + 1];
        rgba[dst + 2] = curRow[s + 2];
        rgba[dst + 3] = 255;
      } else if (colorType === 4) {
        const g = curRow[x * 2];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = curRow[x * 2 + 1];
      } else if (colorType === 3 && palette) {
        const pi = curRow[x] * 3;
        rgba[dst] = palette[pi] ?? 0;
        rgba[dst + 1] = palette[pi + 1] ?? 0;
        rgba[dst + 2] = palette[pi + 2] ?? 0;
        rgba[dst + 3] = 255;
      } else {
        const g = curRow[x];
        rgba[dst] = g;
        rgba[dst + 1] = g;
        rgba[dst + 2] = g;
        rgba[dst + 3] = 255;
      }
    }
    prevRow.set(curRow);
  }
  return { width, height, data: rgba };
}

export function tileBufferToBmp32(buf: Buffer): Buffer | null {
  let width = 0;
  let height = 0;
  let rgba: Uint8Array | null = null;

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    try {
      const dec = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
      width = dec.width;
      height = dec.height;
      rgba = dec.data;
    } catch {
      return null;
    }
  } else {
    const dec = decodePngToRgba(buf);
    if (dec) {
      width = dec.width;
      height = dec.height;
      rgba = dec.data;
    }
  }
  if (!rgba || !width || !height) return null;

  const pixelBytes = width * height * 4;
  const bmp = Buffer.alloc(54 + pixelBytes);
  bmp.write("BM", 0, 2, "ascii");
  bmp.writeUInt32LE(54 + pixelBytes, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(-height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(32, 28);
  bmp.writeUInt32LE(pixelBytes, 34);

  for (let i = 0; i < width * height; i++) {
    const s = i * 4;
    const d = 54 + s;
    const r = rgba[s];
    const g = rgba[s + 1];
    const b = rgba[s + 2];
    const a = rgba[s + 3];
    bmp[d] = ((b * a + 127) / 255) | 0;
    bmp[d + 1] = ((g * a + 127) / 255) | 0;
    bmp[d + 2] = ((r * a + 127) / 255) | 0;
    bmp[d + 3] = a;
  }
  return bmp;
}
