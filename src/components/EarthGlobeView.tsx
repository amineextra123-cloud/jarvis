import { useCallback, useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import countries50m from "world-atlas/countries-50m.json";
import {
  Compass,
  Globe,
  HardDrive,
  Home,
  Layers,
  Loader2,
  Map as MapIcon,
  Minus,
  Plus,
  RotateCw,
  Satellite,
  Search,
  X,
} from "lucide-react";
import {
  DEFAULT_ZOOM_DIST,
  EARTH_RADIUS,
  MAX_ZOOM_DIST,
  MIN_ZOOM_DIST,
  getAltitudeKm,
  getZoomLayerLabel,
  latLonToVec3Tuple,
  parseCoordinatesQuery,
  vec3ToLatLon,
  zoomDistToLeafletZoom,
  type GeoPlace,
} from "../lib/geoMath";
import type { HudTheme } from "../lib/themes";

interface EarthGlobeViewProps {
  theme: HudTheme;
  handRotationOffset?: { yaw: number; pitch: number; zoom: number };
  focusQuery?: string;
  onClose: () => void;
}

type GlobeViewMode = "3d" | "2d";
type TacticalMapStyle = "tactical" | "satellite" | "street" | "terrain";
type CachedTileLayerStyle = TacticalMapStyle | "labels" | "roads";

function UtcClockDisplay() {
  const [utcNow, setUtcNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) setUtcNow(new Date());
    }, 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="text-base font-bold tracking-tight text-white tabular-nums">
      {utcNow.toISOString().slice(11, 16)}{" "}
      <span className="text-[11px] font-normal text-zinc-400">UTC</span>
    </div>
  );
}

interface ProjectedPlace {
  place: GeoPlace;
  x: number;
  y: number;
  fade: number;
}

const GEO_PLACES: GeoPlace[] = [
  // Tier 1: Continents
  { id: "c-af", name: "Africa", tier: "continent", lat: 8.5, lon: 21.0 },
  { id: "c-eu", name: "Europe", tier: "continent", lat: 50.0, lon: 14.0 },
  { id: "c-as", name: "Asia", tier: "continent", lat: 38.0, lon: 88.0 },
  { id: "c-na", name: "North America", tier: "continent", lat: 44.0, lon: -102.0 },
  { id: "c-sa", name: "South America", tier: "continent", lat: -14.0, lon: -58.0 },
  { id: "c-au", name: "Australia", tier: "continent", lat: -24.5, lon: 134.0 },
  { id: "c-an", name: "Antarctica", tier: "continent", lat: -80.0, lon: 0.0 },

  // Tier 2: Countries
  { id: "co-ma", name: "Morocco", tier: "country", lat: 31.8, lon: -6.5, region: "North Africa" },
  { id: "co-dz", name: "Algeria", tier: "country", lat: 28.0, lon: 2.6, region: "North Africa" },
  { id: "co-tn", name: "Tunisia", tier: "country", lat: 34.0, lon: 9.5, region: "North Africa" },
  { id: "co-eg", name: "Egypt", tier: "country", lat: 26.8, lon: 30.8, region: "North Africa" },
  { id: "co-ng", name: "Nigeria", tier: "country", lat: 9.1, lon: 8.7, region: "West Africa" },
  { id: "co-ke", name: "Kenya", tier: "country", lat: 0.2, lon: 37.9, region: "East Africa" },
  { id: "co-et", name: "Ethiopia", tier: "country", lat: 9.1, lon: 40.5, region: "East Africa" },
  { id: "co-za", name: "South Africa", tier: "country", lat: -30.5, lon: 24.5, region: "Southern Africa" },
  { id: "co-es", name: "Spain", tier: "country", lat: 40.3, lon: -3.7, region: "Western Europe" },
  { id: "co-pt", name: "Portugal", tier: "country", lat: 39.6, lon: -8.0, region: "Western Europe" },
  { id: "co-fr", name: "France", tier: "country", lat: 46.6, lon: 2.4, region: "Western Europe" },
  { id: "co-uk", name: "United Kingdom", tier: "country", lat: 54.0, lon: -2.2, region: "Northern Europe" },
  { id: "co-de", name: "Germany", tier: "country", lat: 51.1, lon: 10.4, region: "Central Europe" },
  { id: "co-it", name: "Italy", tier: "country", lat: 42.8, lon: 12.6, region: "Southern Europe" },
  { id: "co-ch", name: "Switzerland", tier: "country", lat: 46.8, lon: 8.2, region: "Central Europe" },
  { id: "co-no", name: "Norway", tier: "country", lat: 61.5, lon: 8.8, region: "Nordics" },
  { id: "co-gr", name: "Greece", tier: "country", lat: 39.1, lon: 22.0, region: "Southern Europe" },
  { id: "co-pl", name: "Poland", tier: "country", lat: 52.0, lon: 19.4, region: "Central Europe" },
  { id: "co-tr", name: "Turkey", tier: "country", lat: 39.0, lon: 35.2, region: "Eurasia" },
  { id: "co-sa", name: "Saudi Arabia", tier: "country", lat: 24.0, lon: 45.0, region: "Middle East" },
  { id: "co-ae", name: "UAE", tier: "country", lat: 24.2, lon: 54.4, region: "Middle East" },
  { id: "co-jo", name: "Jordan", tier: "country", lat: 31.2, lon: 36.5, region: "Middle East" },
  { id: "co-ru", name: "Russia", tier: "country", lat: 61.5, lon: 95.0, region: "Eurasia" },
  { id: "co-in", name: "India", tier: "country", lat: 21.8, lon: 78.9, region: "South Asia" },
  { id: "co-cn", name: "China", tier: "country", lat: 35.8, lon: 104.2, region: "East Asia" },
  { id: "co-jp", name: "Japan", tier: "country", lat: 36.2, lon: 138.2, region: "East Asia" },
  { id: "co-kr", name: "South Korea", tier: "country", lat: 36.5, lon: 127.8, region: "East Asia" },
  { id: "co-th", name: "Thailand", tier: "country", lat: 15.8, lon: 101.0, region: "SE Asia" },
  { id: "co-id", name: "Indonesia", tier: "country", lat: -2.5, lon: 117.0, region: "SE Asia" },
  { id: "co-us", name: "United States", tier: "country", lat: 39.5, lon: -98.3, region: "North America" },
  { id: "co-ca", name: "Canada", tier: "country", lat: 56.1, lon: -106.3, region: "North America" },
  { id: "co-mx", name: "Mexico", tier: "country", lat: 23.6, lon: -102.5, region: "North America" },
  { id: "co-br", name: "Brazil", tier: "country", lat: -10.5, lon: -51.9, region: "South America" },
  { id: "co-ar", name: "Argentina", tier: "country", lat: -36.5, lon: -64.5, region: "South America" },
  { id: "co-pe", name: "Peru", tier: "country", lat: -9.8, lon: -75.0, region: "South America" },
  { id: "co-co", name: "Colombia", tier: "country", lat: 4.5, lon: -74.0, region: "South America" },
  { id: "co-au", name: "Australia", tier: "country", lat: -25.2, lon: 133.7, region: "Oceania" },
  { id: "co-nz", name: "New Zealand", tier: "country", lat: -41.5, lon: 172.8, region: "Oceania" },

  // Tier 3: Cities
  { id: "ci-cas", name: "Casablanca", tier: "city", lat: 33.5731, lon: -7.5898, region: "Morocco" },
  { id: "ci-rab", name: "Rabat", tier: "city", lat: 34.0209, lon: -6.8416, region: "Morocco" },
  { id: "ci-mar", name: "Marrakesh", tier: "city", lat: 31.6295, lon: -7.9811, region: "Morocco" },
  { id: "ci-tan", name: "Tangier", tier: "city", lat: 35.7595, lon: -5.834, region: "Morocco" },
  { id: "ci-fes", name: "Fes", tier: "city", lat: 34.0181, lon: -5.0078, region: "Morocco" },
  { id: "ci-aga", name: "Agadir", tier: "city", lat: 30.4278, lon: -9.5981, region: "Morocco" },
  { id: "ci-mad", name: "Madrid", tier: "city", lat: 40.4168, lon: -3.7038, region: "Spain" },
  { id: "ci-bcn", name: "Barcelona", tier: "city", lat: 41.3874, lon: 2.1686, region: "Spain" },
  { id: "ci-lis", name: "Lisbon", tier: "city", lat: 38.7223, lon: -9.1393, region: "Portugal" },
  { id: "ci-par", name: "Paris", tier: "city", lat: 48.8566, lon: 2.3522, region: "France" },
  { id: "ci-lon", name: "London", tier: "city", lat: 51.5072, lon: -0.1276, region: "United Kingdom" },
  { id: "ci-ams", name: "Amsterdam", tier: "city", lat: 52.3676, lon: 4.9041, region: "Netherlands" },
  { id: "ci-ber", name: "Berlin", tier: "city", lat: 52.52, lon: 13.405, region: "Germany" },
  { id: "ci-rom", name: "Rome", tier: "city", lat: 41.9028, lon: 12.4964, region: "Italy" },
  { id: "ci-ath", name: "Athens", tier: "city", lat: 37.9838, lon: 23.7275, region: "Greece" },
  { id: "ci-ist", name: "Istanbul", tier: "city", lat: 41.0082, lon: 28.9784, region: "Turkey" },
  { id: "ci-cai", name: "Cairo", tier: "city", lat: 30.0444, lon: 31.2357, region: "Egypt" },
  { id: "ci-ryd", name: "Riyadh", tier: "city", lat: 24.7136, lon: 46.6753, region: "Saudi Arabia" },
  { id: "ci-dxb", name: "Dubai", tier: "city", lat: 25.2048, lon: 55.2708, region: "UAE" },
  { id: "ci-nbi", name: "Nairobi", tier: "city", lat: -1.2921, lon: 36.8219, region: "Kenya" },
  { id: "ci-lag", name: "Lagos", tier: "city", lat: 6.5244, lon: 3.3792, region: "Nigeria" },
  { id: "ci-cpt", name: "Cape Town", tier: "city", lat: -33.9249, lon: 18.4241, region: "South Africa" },
  { id: "ci-del", name: "New Delhi", tier: "city", lat: 28.6139, lon: 77.209, region: "India" },
  { id: "ci-bom", name: "Mumbai", tier: "city", lat: 19.076, lon: 72.8777, region: "India" },
  { id: "ci-pek", name: "Beijing", tier: "city", lat: 39.9042, lon: 116.4074, region: "China" },
  { id: "ci-sha", name: "Shanghai", tier: "city", lat: 31.2304, lon: 121.4737, region: "China" },
  { id: "ci-tyo", name: "Tokyo", tier: "city", lat: 35.6762, lon: 139.6503, region: "Japan" },
  { id: "ci-osa", name: "Osaka", tier: "city", lat: 34.6937, lon: 135.5023, region: "Japan" },
  { id: "ci-sel", name: "Seoul", tier: "city", lat: 37.5665, lon: 126.978, region: "South Korea" },
  { id: "ci-sin", name: "Singapore", tier: "city", lat: 1.3521, lon: 103.8198, region: "Singapore" },
  { id: "ci-bkk", name: "Bangkok", tier: "city", lat: 13.7563, lon: 100.5018, region: "Thailand" },
  { id: "ci-syd", name: "Sydney", tier: "city", lat: -33.8688, lon: 151.2093, region: "Australia" },
  { id: "ci-mel", name: "Melbourne", tier: "city", lat: -37.8136, lon: 144.9631, region: "Australia" },
  { id: "ci-nyc", name: "New York", tier: "city", lat: 40.7128, lon: -74.006, region: "United States" },
  { id: "ci-lax", name: "Los Angeles", tier: "city", lat: 34.0522, lon: -118.2437, region: "United States" },
  { id: "ci-chi", name: "Chicago", tier: "city", lat: 41.8781, lon: -87.6298, region: "United States" },
  { id: "ci-mia", name: "Miami", tier: "city", lat: 25.7617, lon: -80.1918, region: "United States" },
  { id: "ci-yyz", name: "Toronto", tier: "city", lat: 43.6532, lon: -79.3832, region: "Canada" },
  { id: "ci-mex", name: "Mexico City", tier: "city", lat: 19.4326, lon: -99.1332, region: "Mexico" },
  { id: "ci-sao", name: "Sao Paulo", tier: "city", lat: -23.5505, lon: -46.6333, region: "Brazil" },
  { id: "ci-rio", name: "Rio de Janeiro", tier: "city", lat: -22.9068, lon: -43.1729, region: "Brazil" },
  { id: "ci-bue", name: "Buenos Aires", tier: "city", lat: -34.6037, lon: -58.3816, region: "Argentina" },
  { id: "ci-lim", name: "Lima", tier: "city", lat: -12.0464, lon: -77.0428, region: "Peru" },

  // Tier 4: Towns & Villages
  { id: "v-chf", name: "Chefchaouen", tier: "village", lat: 35.1688, lon: -5.2636, region: "Rif Mountains, Morocco" },
  { id: "v-orz", name: "Ouarzazate", tier: "village", lat: 30.9189, lon: -6.8934, region: "Draa-Tafilalet, Morocco" },
  { id: "v-ess", name: "Essaouira", tier: "village", lat: 31.5085, lon: -9.7595, region: "Atlantic Coast, Morocco" },
  { id: "v-mrz", name: "Merzouga", tier: "village", lat: 31.0802, lon: -4.0134, region: "Erg Chebbi, Morocco" },
  { id: "v-ifr", name: "Ifrane", tier: "village", lat: 33.5228, lon: -5.111, region: "Middle Atlas, Morocco" },
  { id: "v-asl", name: "Asilah", tier: "village", lat: 35.465, lon: -6.0348, region: "Northern Coast, Morocco" },
  { id: "v-tar", name: "Taroudant", tier: "village", lat: 30.4703, lon: -8.8769, region: "Souss Valley, Morocco" },
  { id: "v-zag", name: "Zagora", tier: "village", lat: 30.3324, lon: -5.8384, region: "Draa Valley, Morocco" },
  { id: "v-tng", name: "Tinghir", tier: "village", lat: 31.5147, lon: -5.5328, region: "Todgha Gorge, Morocco" },
  { id: "v-abh", name: "Ait Benhaddou", tier: "village", lat: 31.047, lon: -7.1319, region: "High Atlas, Morocco" },
  { id: "v-iml", name: "Imlil", tier: "village", lat: 31.1355, lon: -7.9194, region: "Toubkal, Morocco" },
  { id: "v-dkl", name: "Dakhla", tier: "village", lat: 23.7136, lon: -15.9369, region: "Southern Morocco" },
  { id: "v-hal", name: "Hallstatt", tier: "village", lat: 47.5622, lon: 13.6493, region: "Austria" },
  { id: "v-zer", name: "Zermatt", tier: "village", lat: 46.0207, lon: 7.7491, region: "Swiss Alps" },
  { id: "v-gie", name: "Giethoorn", tier: "village", lat: 52.7397, lon: 6.0777, region: "Netherlands" },
  { id: "v-cin", name: "Manarola", tier: "village", lat: 44.1066, lon: 9.7283, region: "Cinque Terre, Italy" },
  { id: "v-pos", name: "Positano", tier: "village", lat: 40.6281, lon: 14.485, region: "Amalfi, Italy" },
  { id: "v-sin", name: "Sintra", tier: "village", lat: 38.7979, lon: -9.3906, region: "Portugal" },
  { id: "v-ron", name: "Ronda", tier: "village", lat: 36.7423, lon: -5.1671, region: "Andalusia, Spain" },
  { id: "v-ann", name: "Annecy", tier: "village", lat: 45.8992, lon: 6.1294, region: "French Alps" },
  { id: "v-chx", name: "Chamonix", tier: "village", lat: 45.9237, lon: 6.8694, region: "Mont Blanc, France" },
  { id: "v-rei", name: "Reine", tier: "village", lat: 67.9325, lon: 13.0886, region: "Lofoten, Norway" },
  { id: "v-oia", name: "Oia", tier: "village", lat: 36.4618, lon: 25.3753, region: "Santorini, Greece" },
  { id: "v-siw", name: "Siwa Oasis", tier: "village", lat: 29.2032, lon: 25.5195, region: "Western Desert, Egypt" },
  { id: "v-alu", name: "AlUla", tier: "village", lat: 26.6085, lon: 37.9232, region: "Saudi Arabia" },
  { id: "v-wru", name: "Wadi Rum", tier: "village", lat: 29.5765, lon: 35.4194, region: "Jordan" },
  { id: "v-shg", name: "Shirakawa-go", tier: "village", lat: 36.256, lon: 136.906, region: "Gifu, Japan" },
  { id: "v-yuf", name: "Yufuin", tier: "village", lat: 33.2654, lon: 131.3563, region: "Kyushu, Japan" },
  { id: "v-wuz", name: "Wuzhen", tier: "village", lat: 30.746, lon: 120.487, region: "Zhejiang, China" },
  { id: "v-hmp", name: "Hampi", tier: "village", lat: 15.335, lon: 76.46, region: "Karnataka, India" },
  { id: "v-bnf", name: "Banff", tier: "village", lat: 51.1784, lon: -115.5708, region: "Rockies, Canada" },
  { id: "v-sed", name: "Sedona", tier: "village", lat: 34.8697, lon: -111.761, region: "Arizona, US" },
  { id: "v-bar", name: "Bariloche", tier: "village", lat: -41.1335, lon: -71.3103, region: "Patagonia, Argentina" },
  { id: "v-qtn", name: "Queenstown", tier: "village", lat: -45.0312, lon: 168.6626, region: "New Zealand" },
];

const METROPOLITAN_CLUSTERS: Array<[number, number, number]> = [
  [31.23, 30.04, 1.0], [31.0, 27.2, 0.7], [32.6, 25.7, 0.6], [35.2, 31.8, 0.85],
  [44.4, 33.3, 0.8], [46.7, 24.7, 0.85], [55.3, 25.2, 0.95], [51.4, 35.7, 0.9],
  [77.2, 28.6, 1.0], [72.8, 19.1, 0.95], [88.3, 22.5, 0.85], [77.6, 13.0, 0.8],
  [67.0, 24.9, 0.85], [74.3, 31.5, 0.85], [2.35, 48.85, 0.95], [-0.12, 51.5, 0.95],
  [12.5, 41.9, 0.85], [-3.7, 40.4, 0.85], [13.4, 52.5, 0.85], [28.9, 41.0, 0.9],
  [37.6, 55.7, 0.95], [-7.6, 33.57, 0.9], [-6.84, 34.02, 0.72], [-7.98, 31.63, 0.7],
  [3.38, 6.52, 0.85], [28.0, -26.2, 0.85], [121.47, 31.23, 1.0], [116.4, 39.9, 1.0],
  [114.1, 22.3, 0.95], [139.7, 35.7, 1.0], [127.0, 37.5, 0.9], [106.8, -6.2, 0.85],
  [-74.0, 40.7, 1.0], [-87.6, 41.8, 0.9], [-118.2, 34.0, 0.95], [-99.1, 19.4, 0.9],
  [-46.6, -23.5, 0.95], [-58.4, -34.6, 0.85], [151.2, -33.8, 0.85],
];

function latLonToVec3(latDeg: number, lonDeg: number, radius: number): THREE.Vector3 {
  const [x, y, z] = latLonToVec3Tuple(latDeg, lonDeg, radius);
  return new THREE.Vector3(x, y, z);
}

function hash2D(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function fbm2D(x: number, y: number, octaves = 3): number {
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
    const a = hash2D(xi, yi);
    const b = hash2D(xi + 1, yi);
    const c = hash2D(xi, yi + 1);
    const d = hash2D(xi + 1, yi + 1);
    const lerpX1 = a + (b - a) * u;
    const lerpX2 = c + (d - c) * u;
    value += (lerpX1 + (lerpX2 - lerpX1) * v) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return value;
}

function lonLatToCanvas(lon: number, lat: number, w: number, h: number): [number, number] {
  return [((lon + 180) / 360) * w, ((90 - lat) / 180) * h];
}

function strokeMultiLineString(
  ctx: CanvasRenderingContext2D,
  lines: number[][][],
  w: number,
  h: number
) {
  ctx.beginPath();
  for (const line of lines) {
    let prevLon: number | null = null;
    for (let i = 0; i < line.length; i++) {
      const [lon, lat] = line[i];
      const [x, y] = lonLatToCanvas(lon, lat, w, h);
      if (i === 0 || (prevLon !== null && Math.abs(lon - prevLon) > 180)) {
        ctx.moveTo(x, y);
      } else {
        ctx.lineTo(x, y);
      }
      prevLon = lon;
    }
  }
  ctx.stroke();
}

function drawPolygonCoords(
  ctx: CanvasRenderingContext2D,
  rings: number[][][],
  w: number,
  h: number
) {
  ctx.beginPath();
  for (const ring of rings) {
    if (ring.length < 3) continue;
    // Unwrap continuous longitudes so antimeridian crossings never split a ring or draw cross-map chords on closePath()
    const unwrapped: Array<[number, number]> = [];
    let prevLon = ring[0][0];
    let minU = prevLon;
    let maxU = prevLon;
    let sumAbsLat = 0;
    for (let i = 0; i < ring.length; i++) {
      let u = ring[i][0];
      const lat = ring[i][1];
      if (i > 0) {
        while (u - prevLon > 180) u -= 360;
        while (u - prevLon < -180) u += 360;
      }
      prevLon = u;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      sumAbsLat += Math.abs(lat);
      unwrapped.push([u, lat]);
    }

    const avgAbsLat = sumAbsLat / unwrapped.length;
    const wrapsGlobe = Math.abs(unwrapped[unwrapped.length - 1][0] - unwrapped[0][0]) > 180;
    // Skip degenerate +/-89.999 deg pole hole rings in Antarctica topology
    if (wrapsGlobe && avgAbsLat > 89.2) continue;

    const offsets = [0];
    if (maxU > 180) offsets.push(-w);
    if (minU < -180) offsets.push(w);

    for (const dx of offsets) {
      for (let i = 0; i < unwrapped.length; i++) {
        const [x, y] = lonLatToCanvas(unwrapped[i][0], unwrapped[i][1], w, h);
        if (i === 0) {
          ctx.moveTo(x + dx, y);
        } else {
          ctx.lineTo(x + dx, y);
        }
      }
      if (wrapsGlobe) {
        const poleY = unwrapped[0][1] < 0 ? h : 0;
        const [endX] = lonLatToCanvas(unwrapped[unwrapped.length - 1][0], unwrapped[unwrapped.length - 1][1], w, h);
        const [startX] = lonLatToCanvas(unwrapped[0][0], unwrapped[0][1], w, h);
        ctx.lineTo(endX + dx, poleY);
        ctx.lineTo(startX + dx, poleY);
      }
      ctx.closePath();
    }
  }
  ctx.fill("evenodd");
}

interface EarthTextureBundle {
  albedoTex: THREE.CanvasTexture;
  roughnessTex: THREE.CanvasTexture;
  bumpTex: THREE.CanvasTexture;
  lightsTex: THREE.CanvasTexture;
  cloudsTex: THREE.CanvasTexture;
}

type WorldAtlasTopology = Topology<{
  countries: GeometryCollection;
  land: GeometryCollection;
}>;

interface EarthCanvasBundle {
  albedoCanvas: HTMLCanvasElement;
  roughCanvas: HTMLCanvasElement;
  bumpCanvas: HTMLCanvasElement;
  lightsCanvas: HTMLCanvasElement;
  cloudsCanvas: HTMLCanvasElement;
}

let cachedEarthCanvases: EarthCanvasBundle | null = null;

function wrapEarthCanvases(c: EarthCanvasBundle): EarthTextureBundle {
  const albedoTex = new THREE.CanvasTexture(c.albedoCanvas);
  albedoTex.colorSpace = THREE.SRGBColorSpace;
  const roughnessTex = new THREE.CanvasTexture(c.roughCanvas);
  roughnessTex.colorSpace = THREE.NoColorSpace;
  const bumpTex = new THREE.CanvasTexture(c.bumpCanvas);
  bumpTex.colorSpace = THREE.NoColorSpace;
  const lightsTex = new THREE.CanvasTexture(c.lightsCanvas);
  lightsTex.colorSpace = THREE.SRGBColorSpace;
  const cloudsTex = new THREE.CanvasTexture(c.cloudsCanvas);
  cloudsTex.colorSpace = THREE.SRGBColorSpace;
  return { albedoTex, roughnessTex, bumpTex, lightsTex, cloudsTex };
}

function buildNaturalEarthTextures(): EarthTextureBundle {
  if (cachedEarthCanvases) {
    return wrapEarthCanvases(cachedEarthCanvases);
  }
  const W = 1280;
  const H = 640;
  const topo = countries50m as unknown as WorldAtlasTopology;
  const landGeo = feature(topo, topo.objects.land);
  const countryBorders = mesh(topo, topo.objects.countries, (a, b) => a !== b);
  const coastlines = mesh(topo, topo.objects.land);

  // 1. High-resolution Natural Earth land mask
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = W;
  maskCanvas.height = H;
  const maskCtx = maskCanvas.getContext("2d")!;
  maskCtx.fillStyle = "#000000";
  maskCtx.fillRect(0, 0, W, H);
  maskCtx.fillStyle = "#ffffff";

  const drawGeometry = (geom: GeoJSON.Geometry) => {
    if (geom.type === "Polygon") {
      drawPolygonCoords(maskCtx, geom.coordinates, W, H);
    } else if (geom.type === "MultiPolygon") {
      for (const poly of geom.coordinates) {
        drawPolygonCoords(maskCtx, poly, W, H);
      }
    } else if (geom.type === "GeometryCollection") {
      for (const child of geom.geometries) drawGeometry(child);
    }
  };
  if (landGeo.type === "FeatureCollection") {
    for (const f of landGeo.features) {
      if (f.geometry) drawGeometry(f.geometry);
    }
  }
  const maskData = maskCtx.getImageData(0, 0, W, H).data;

  // Continental shelf & coastal shallow-water distance gradient
  const shelfCanvas = document.createElement("canvas");
  shelfCanvas.width = W;
  shelfCanvas.height = H;
  const shelfCtx = shelfCanvas.getContext("2d")!;
  shelfCtx.filter = "blur(8px)";
  shelfCtx.drawImage(maskCanvas, 0, 0);
  const shelfData = shelfCtx.getImageData(0, 0, W, H).data;

  const albedoCanvas = document.createElement("canvas");
  albedoCanvas.width = W;
  albedoCanvas.height = H;
  const albedoCtx = albedoCanvas.getContext("2d")!;
  const albedoImg = albedoCtx.createImageData(W, H);
  const aPix = albedoImg.data;

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = W;
  roughCanvas.height = H;
  const roughCtx = roughCanvas.getContext("2d")!;
  const roughImg = roughCtx.createImageData(W, H);
  const rPix = roughImg.data;

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = W;
  bumpCanvas.height = H;
  const bumpCtx = bumpCanvas.getContext("2d")!;
  const bumpImg = bumpCtx.createImageData(W, H);
  const bPix = bumpImg.data;

  for (let py = 0; py < H; py++) {
    const lat = 90 - (py / H) * 180;
    const absLat = Math.abs(lat);
    for (let px = 0; px < W; px++) {
      const lon = (px / W) * 360 - 180;
      const i = (py * W + px) * 4;
      const isLand = maskData[i] > 128;
      const shelf = shelfData[i] / 255;

      const nMacro = fbm2D((lon + 180) * 0.052, (lat + 90) * 0.052, 3);
      const nFine = fbm2D((lon + 180) * 0.22, (lat + 90) * 0.22, 2);

      if (!isLand) {
        const shallow = Math.pow(shelf, 1.35);
        const bathy = (nMacro - 0.5) * 12 + (nFine - 0.5) * 5;
        let r = 7 + shallow * 24 + bathy * 0.25;
        let g = 24 + shallow * 54 + bathy * 0.45;
        let b = 52 + shallow * 58 + bathy * 0.7;

        if (absLat > 76 + nMacro * 6) {
          const iceBlend = Math.min(1, (absLat - 76) / 7);
          r = r * (1 - iceBlend) + 216 * iceBlend;
          g = g * (1 - iceBlend) + 228 * iceBlend;
          b = b * (1 - iceBlend) + 238 * iceBlend;
        }

        aPix[i] = Math.max(0, Math.min(255, r));
        aPix[i + 1] = Math.max(0, Math.min(255, g));
        aPix[i + 2] = Math.max(0, Math.min(255, b));
        aPix[i + 3] = 255;

        const roughVal = absLat > 77 ? 120 : 62;
        rPix[i] = roughVal;
        rPix[i + 1] = roughVal;
        rPix[i + 2] = roughVal;
        rPix[i + 3] = 255;

        const bumpVal = Math.round(shelf * 22);
        bPix[i] = bumpVal;
        bPix[i + 1] = bumpVal;
        bPix[i + 2] = bumpVal;
        bPix[i + 3] = 255;
      } else {
        // Organic climate + elevation shading without artificial hard rectangles
        const interior = Math.max(0, Math.min(1, (shelf - 0.45) * 1.8));
        const subtropicalBelt = Math.exp(-Math.pow((absLat - 23) / 11, 2));
        const polarMask = Math.max(0, Math.min(1, (absLat - 65 + (nMacro - 0.5) * 8) / 10));
        const aridFactor = Math.max(
          0,
          Math.min(1, subtropicalBelt * (0.42 + nMacro * 0.78) * (0.55 + interior * 0.45))
        );
        const ridge = Math.max(0, (nFine * 0.65 + nMacro * 0.35 - 0.52) * 2.1);

        // Temperate forest -> lush tropical -> arid dune -> alpine stone -> polar cap
        let r = 42 + nFine * 26 + ridge * 32;
        let g = 78 + nMacro * 24 + nFine * 18 + ridge * 16;
        let b = 46 + nFine * 14 + ridge * 18;

        // Tropical richness near equator
        const tropic = Math.exp(-Math.pow(lat / 14, 2)) * (1 - aridFactor);
        r = r * (1 - tropic) + (28 + nFine * 16) * tropic;
        g = g * (1 - tropic) + (72 + nMacro * 24) * tropic;
        b = b * (1 - tropic) + (34 + nFine * 12) * tropic;

        // Subtropical deserts / steppes blend smoothly
        r = r * (1 - aridFactor) + (164 + nFine * 24) * aridFactor;
        g = g * (1 - aridFactor) + (138 + nFine * 18) * aridFactor;
        b = b * (1 - aridFactor) + (98 + nFine * 14) * aridFactor;

        // Alpine highlights
        if (ridge > 0.32) {
          const alpine = Math.min(1, (ridge - 0.32) * 1.45);
          r = r * (1 - alpine) + (178 + nFine * 30) * alpine;
          g = g * (1 - alpine) + (176 + nFine * 30) * alpine;
          b = b * (1 - alpine) + (176 + nFine * 30) * alpine;
        }

        // Polar ice sheets (Antarctica, Greenland, Arctic islands)
        if (polarMask > 0) {
          r = r * (1 - polarMask) + (222 + nFine * 18) * polarMask;
          g = g * (1 - polarMask) + (230 + nFine * 15) * polarMask;
          b = b * (1 - polarMask) + (238 + nFine * 12) * polarMask;
        }

        const elev = Math.max(64, Math.min(255, Math.round(78 + nMacro * 68 + nFine * 48 + ridge * 58)));
        aPix[i] = Math.max(0, Math.min(255, r));
        aPix[i + 1] = Math.max(0, Math.min(255, g));
        aPix[i + 2] = Math.max(0, Math.min(255, b));
        aPix[i + 3] = 255;

        const landRough = polarMask > 0.5 ? 145 : 210;
        rPix[i] = landRough;
        rPix[i + 1] = landRough;
        rPix[i + 2] = landRough;
        rPix[i + 3] = 255;

        bPix[i] = elev;
        bPix[i + 1] = elev;
        bPix[i + 2] = elev;
        bPix[i + 3] = 255;
      }
    }
  }
  albedoCtx.putImageData(albedoImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);

  // Subtle lat/lon tactical graticule + crisp Natural Earth country borders & coastlines
  albedoCtx.save();
  albedoCtx.lineJoin = "round";
  albedoCtx.lineCap = "round";

  albedoCtx.strokeStyle = "rgba(180, 210, 235, 0.08)";
  albedoCtx.lineWidth = 0.7;
  for (let lon = -165; lon <= 165; lon += 15) {
    const [x] = lonLatToCanvas(lon, 0, W, H);
    albedoCtx.beginPath();
    albedoCtx.moveTo(x, 0);
    albedoCtx.lineTo(x, H);
    albedoCtx.stroke();
  }
  for (let lat = -75; lat <= 75; lat += 15) {
    const [, y] = lonLatToCanvas(0, lat, W, H);
    albedoCtx.beginPath();
    albedoCtx.moveTo(0, y);
    albedoCtx.lineTo(W, y);
    albedoCtx.stroke();
  }

  // Country borders
  albedoCtx.strokeStyle = "rgba(255, 255, 255, 0.24)";
  albedoCtx.lineWidth = 0.9;
  strokeMultiLineString(albedoCtx, countryBorders.coordinates, W, H);

  // Crisp coastlines
  albedoCtx.strokeStyle = "rgba(210, 235, 255, 0.36)";
  albedoCtx.lineWidth = 1.05;
  strokeMultiLineString(albedoCtx, coastlines.coordinates, W, H);
  albedoCtx.restore();

  // Night-side city lights masked strictly onto real land pixels
  const lightsCanvas = document.createElement("canvas");
  lightsCanvas.width = W;
  lightsCanvas.height = H;
  const lightsCtx = lightsCanvas.getContext("2d")!;
  lightsCtx.fillStyle = "#000000";
  lightsCtx.fillRect(0, 0, W, H);

  for (const [lon, lat, intensity] of METROPOLITAN_CLUSTERS) {
    const [cx, cy] = lonLatToCanvas(lon, lat, W, H);
    const glowGrad = lightsCtx.createRadialGradient(cx, cy, 1, cx, cy, 18 * intensity);
    glowGrad.addColorStop(0, "rgba(255, 232, 180, 0.92)");
    glowGrad.addColorStop(0.38, "rgba(255, 190, 95, 0.42)");
    glowGrad.addColorStop(1, "rgba(255, 140, 30, 0)");
    lightsCtx.fillStyle = glowGrad;
    lightsCtx.beginPath();
    lightsCtx.arc(cx, cy, 18 * intensity, 0, Math.PI * 2);
    lightsCtx.fill();

    for (let k = 0; k < 20; k++) {
      const ang = hash2D(lon + k, lat) * Math.PI * 2;
      const dist = Math.pow(hash2D(lat, lon + k * 3.1), 1.4) * 24 * intensity;
      const sx = cx + Math.cos(ang) * dist * 1.25;
      const sy = cy + Math.sin(ang) * dist * 0.85;
      const px = Math.max(0, Math.min(W - 1, Math.round(sx)));
      const py = Math.max(0, Math.min(H - 1, Math.round(sy)));
      if (maskData[(py * W + px) * 4] > 128) {
        lightsCtx.fillStyle = k % 3 === 0 ? "rgba(255, 240, 200, 0.9)" : "rgba(255, 192, 92, 0.72)";
        lightsCtx.fillRect(sx, sy, 1.6, 1.6);
      }
    }
  }

  // Light wispy clouds at 640x320 (soft linear filtered) so first mount is fast & coastlines stay sharp
  const CW = 640;
  const CH = 320;
  const cloudsCanvas = document.createElement("canvas");
  cloudsCanvas.width = CW;
  cloudsCanvas.height = CH;
  const cloudsCtx = cloudsCanvas.getContext("2d")!;
  const cloudsImg = cloudsCtx.createImageData(CW, CH);
  const cPix = cloudsImg.data;
  for (let py = 0; py < CH; py++) {
    const lat = 90 - (py / CH) * 180;
    const vFactor = Math.sin((py / CH) * Math.PI);
    for (let px = 0; px < CW; px++) {
      const lon = (px / CW) * 360 - 180;
      const warp = fbm2D((lon + 180) * 0.032, (lat + 90) * 0.055, 2) * 16;
      const cloudN = fbm2D((lon + 180 + warp) * 0.06, (lat + 90) * 0.088, 3);
      const density = Math.max(0, Math.min(1, (cloudN - 0.56) * 3.1)) * (0.35 + 0.65 * vFactor);
      const i = (py * CW + px) * 4;
      cPix[i] = 248;
      cPix[i + 1] = 252;
      cPix[i + 2] = 255;
      cPix[i + 3] = Math.round(density * 145);
    }
  }
  cloudsCtx.putImageData(cloudsImg, 0, 0);

  cachedEarthCanvases = {
    albedoCanvas,
    roughCanvas,
    bumpCanvas,
    lightsCanvas,
    cloudsCanvas,
  };

  return wrapEarthCanvases(cachedEarthCanvases);
}

function createStarSpriteTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 32;
  c.height = 32;
  const ctx = c.getContext("2d")!;
  const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, "rgba(255, 255, 255, 1)");
  grad.addColorStop(0.35, "rgba(235, 240, 245, 0.72)");
  grad.addColorStop(1, "rgba(255, 255, 255, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createLeafletTacticalGridLayer(strokeHex: string): L.GridLayer {
  const Grid = L.GridLayer.extend({
    createTile(coords: L.Coords) {
      const tile = document.createElement("canvas");
      const size = this.getTileSize();
      tile.width = size.x;
      tile.height = size.y;
      const ctx = tile.getContext("2d");
      if (!ctx) return tile;

      ctx.fillStyle = "#050505";
      ctx.fillRect(0, 0, size.x, size.y);

      ctx.strokeStyle = strokeHex;
      ctx.globalAlpha = 0.14;
      ctx.lineWidth = 1;
      for (let i = 0; i <= 4; i++) {
        const p = (i * size.x) / 4;
        ctx.beginPath();
        ctx.moveTo(p, 0);
        ctx.lineTo(p, size.y);
        ctx.moveTo(0, p);
        ctx.lineTo(size.x, p);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.25;
      ctx.strokeRect(0, 0, size.x, size.y);

      ctx.globalAlpha = 0.45;
      ctx.fillStyle = strokeHex;
      ctx.font = "10px monospace";
      ctx.fillText(`Z${coords.z} [${coords.x}, ${coords.y}]`, 8, 16);
      return tile;
    },
  });
  return new (Grid as unknown as new (opts?: L.GridLayerOptions) => L.GridLayer)({ zIndex: 1 });
}

const MAP_BROWSER_CACHE_NAME = "jarvis-satellite-map-v3";

const STYLE_ATTRIBUTIONS: Record<
  CachedTileLayerStyle,
  { attribution: string; minZoom?: number; maxZoom: number; zIndex: number }
> = {
  tactical: { attribution: "JARVIS Offline World · Tactical", maxZoom: 16, zIndex: 10 },
  satellite: { attribution: "JARVIS Offline World · Satellite", maxZoom: 18, zIndex: 10 },
  street: { attribution: "JARVIS Offline World · Street", maxZoom: 18, zIndex: 10 },
  terrain: { attribution: "JARVIS Offline World · Terrain", maxZoom: 17, zIndex: 10 },
  roads: { attribution: "", minZoom: 9, maxZoom: 18, zIndex: 44 },
  labels: { attribution: "Streets & Cities", maxZoom: 18, zIndex: 46 },
};

function createOfflineCachedTileLayer(style: CachedTileLayerStyle): L.TileLayer {
  const cfg = STYLE_ATTRIBUTIONS[style];
  const OfflineLayer = L.TileLayer.extend({
    createTile(coords: L.Coords, done: L.DoneCallback) {
      const tile = document.createElement("img");
      tile.alt = "";
      tile.setAttribute("role", "presentation");
      const n = 1 << coords.z;
      const normX = ((coords.x % n) + n) % n;
      const clampY = Math.max(0, Math.min(n - 1, coords.y));
      const tileUrl = `/api/map/tile/${style}/${coords.z}/${normX}/${clampY}`;

      let revoked = false;
      const assignBlob = (blob: Blob) => {
        if (revoked) return;
        const objUrl = URL.createObjectURL(blob);
        const cleanup = () => {
          URL.revokeObjectURL(objUrl);
        };
        tile.onload = () => {
          cleanup();
          done(undefined, tile);
        };
        tile.onerror = () => {
          cleanup();
          done(undefined, tile);
        };
        tile.src = objUrl;
      };

      const loadViaLocalCache = async () => {
        try {
          if (typeof caches !== "undefined") {
            const cache = await caches.open(MAP_BROWSER_CACHE_NAME);
            const cachedResp = await cache.match(tileUrl);
            if (cachedResp && cachedResp.ok) {
              const blob = await cachedResp.blob();
              if (blob.size > 100 && blob.type.startsWith("image/")) {
                assignBlob(blob);
                return;
              }
            }
            const netResp = await fetch(tileUrl);
            if (netResp.ok) {
              const blob = await netResp.blob();
              if (blob.size > 100 && blob.type.startsWith("image/")) {
                void cache.put(tileUrl, new Response(blob, { headers: { "Content-Type": blob.type } })).catch(() => {});
                assignBlob(blob);
                return;
              }
            }
          }
        } catch {
          // Fall back directly to <img src>
        }
        if (revoked) return;
        tile.onload = () => done(undefined, tile);
        tile.onerror = () => done(undefined, tile);
        tile.src = tileUrl;
      };

      void loadViaLocalCache();
      tile.dataset.jarvisCleanup = "1";
      const origRemove = tile.remove.bind(tile);
      tile.remove = () => {
        revoked = true;
        origRemove();
      };
      return tile;
    },
  });

  return new (OfflineLayer as unknown as new (url: string, opts?: L.TileLayerOptions) => L.TileLayer)(
    `/api/map/tile/${style}/{z}/{x}/{y}`,
    {
      attribution: cfg.attribution,
      maxZoom: cfg.maxZoom,
      minZoom: cfg.minZoom ?? 1,
      zIndex: cfg.zIndex,
      ...(style === "labels" || style === "roads" ? { pane: "overlayPane" } : {}),
    }
  );
}

export function EarthGlobeView({ theme, handRotationOffset, focusQuery, onClose }: EarthGlobeViewProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const leafletContainerRef = useRef<HTMLDivElement>(null);

  const [selectedPlace, setSelectedPlace] = useState<GeoPlace>(
    () => GEO_PLACES.find((p) => p.id === "co-ma") || GEO_PLACES[0]
  );
  const [visibleLabels, setVisibleLabels] = useState<ProjectedPlace[]>([]);
  const [autoOrbit, setAutoOrbit] = useState(true);
  const [nightMode, setNightMode] = useState(false);
  const [zoomDist, setZoomDist] = useState(DEFAULT_ZOOM_DIST);

  const [viewMode, setViewMode] = useState<GlobeViewMode>("3d");
  const [mapStyle, setMapStyle] = useState<TacticalMapStyle>("satellite");
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GeoPlace[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [cacheStats, setCacheStats] = useState<{
    cachedTiles: number;
    satelliteTiles: number;
    labelTiles?: number;
    totalBytes: number;
    globalBaseReady: boolean;
    worldPackReady?: boolean;
  } | null>(null);
  const [precachingArea, setPrecachingArea] = useState(false);

  const viewModeRef = useRef<GlobeViewMode>(viewMode);
  viewModeRef.current = viewMode;
  const lastFlyRequestedAtRef = useRef(0);
  const entered2dAtRef = useRef(0);
  const wheelOutAccumRef = useRef(0);
  const selectedPlaceRef = useRef(selectedPlace);
  selectedPlaceRef.current = selectedPlace;
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);

  const controlsRef = useRef<OrbitControls | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const earthGroupRef = useRef<THREE.Group | null>(null);
  const earthMeshRef = useRef<THREE.Mesh | null>(null);
  const beaconMeshRef = useRef<THREE.Mesh | null>(null);
  const cloudsMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
  const autoOrbitRef = useRef(autoOrbit);
  autoOrbitRef.current = autoOrbit;
  const nightUniformRef = useRef<{ value: number }>({ value: 0.0 });
  const zoomDistRef = useRef(zoomDist);
  zoomDistRef.current = zoomDist;
  const prevHandOffsetRef = useRef(handRotationOffset);
  const flyAnimRef = useRef<{
    active: boolean;
    targetCamQuat: THREE.Quaternion;
    targetDist: number;
  } | null>(null);

  const leafletMapRef = useRef<L.Map | null>(null);
  const leafletTileRef = useRef<L.TileLayer | null>(null);
  const leafletLabelsRef = useRef<L.TileLayer | null>(null);
  const leafletRoadsRef = useRef<L.TileLayer | null>(null);
  const leafletMarkerRef = useRef<L.Marker | null>(null);
  const leafletRingRef = useRef<L.Circle | null>(null);
  const lastHandledFocusQueryRef = useRef<string>("");

  const isMonochrome = theme.id === "pure_black_and_white";
  const tacticalAccent = theme.accent;
  const tacticalAccentRef = useRef(tacticalAccent);
  tacticalAccentRef.current = tacticalAccent;
  const mapStyleRef = useRef(mapStyle);
  mapStyleRef.current = mapStyle;
  const showLabelsRef = useRef(showLabels);
  showLabelsRef.current = showLabels;

  const refreshCacheStatus = useCallback(async () => {
    try {
      const resp = await fetch("/api/map/cache-status");
      if (resp.ok) {
        const data = (await resp.json()) as {
          cachedTiles: number;
          satelliteTiles: number;
          labelTiles?: number;
          totalBytes: number;
          globalBaseReady: boolean;
          worldPackReady?: boolean;
        };
        setCacheStats(data);
      }
    } catch {
      // ignore offline transient check
    }
  }, []);

  const precacheRegionOffline = useCallback(
    async (lat: number, lon: number, style: TacticalMapStyle, maxZoom = 12, radiusTiles = 2) => {
      setPrecachingArea(true);
      try {
        const resp = await fetch("/api/map/precache", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            lat,
            lon,
            style,
            minZoom: 3,
            maxZoom,
            radiusTiles,
            includeGlobalBase: true,
            includeLabels: true,
          }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            stats?: {
              cachedTiles: number;
              satelliteTiles: number;
              labelTiles?: number;
              totalBytes: number;
              globalBaseReady: boolean;
              worldPackReady?: boolean;
            };
          };
          if (data.stats) setCacheStats(data.stats);
        }
      } catch {
        // ignore
      } finally {
        setPrecachingArea(false);
      }
    },
    []
  );

  useEffect(() => {
    if (typeof caches !== "undefined") {
      void caches.delete("jarvis-satellite-map-v1").catch(() => {});
      void caches.delete("jarvis-satellite-map-v2").catch(() => {});
    }
    void refreshCacheStatus();
  }, [refreshCacheStatus]);

  const getCenterCameraCoords = useCallback((): { lat: number; lon: number } | null => {
    const cam = cameraRef.current;
    const earth = earthGroupRef.current;
    if (!cam || !earth) return null;
    earth.updateMatrixWorld(true);
    const localCenter = earth.worldToLocal(cam.position.clone().normalize().multiplyScalar(EARTH_RADIUS));
    return vec3ToLatLon(localCenter.x, localCenter.y, localCenter.z);
  }, []);

  const returnTo3dOrbit = useCallback(() => {
    const safeOrbitDist = Math.max(2.95, Math.min(DEFAULT_ZOOM_DIST, zoomDistRef.current < 2.5 ? 3.1 : zoomDistRef.current));
    setZoomDist(safeOrbitDist);
    zoomDistRef.current = safeOrbitDist;
    if (cameraRef.current) {
      cameraRef.current.position.setLength(safeOrbitDist);
    }
    setViewMode("3d");
  }, []);

  const isLeafletMapReady = useCallback((map: L.Map | null): map is L.Map => {
    if (!map) return false;
    try {
      const internal = map as unknown as { _mapPane?: HTMLElement; _loaded?: boolean };
      const container = map.getContainer();
      return Boolean(internal._mapPane && container && container.isConnected);
    } catch {
      return false;
    }
  }, []);

  const syncLeafletToPlace = useCallback(
    (place: GeoPlace, zoomOverride?: number) => {
      const map = leafletMapRef.current;
      const z =
        zoomOverride ??
        (place.tier === "continent"
          ? 4
          : place.tier === "country"
          ? 6
          : place.tier === "city"
          ? 11
          : 13);

      if (leafletMarkerRef.current && isLeafletMapReady(map)) {
        leafletMarkerRef.current.setLatLng([place.lat, place.lon]);
      }
      if (leafletRingRef.current && isLeafletMapReady(map)) {
        leafletRingRef.current.setLatLng([place.lat, place.lon]);
        leafletRingRef.current.setStyle({ color: tacticalAccent, fillColor: tacticalAccent });
        leafletRingRef.current.setRadius(
          place.tier === "continent"
            ? 240000
            : place.tier === "country"
            ? 45000
            : place.tier === "city"
            ? 3500
            : 1500
        );
      }
      if (isLeafletMapReady(map)) {
        try {
          map.stop();
          map.setView([place.lat, place.lon], z, { animate: false });
        } catch {
          // Ignore transient unmount races
        }
      }
    },
    [isLeafletMapReady, tacticalAccent]
  );

  const placeBeaconOnGlobe = useCallback((lat: number, lon: number) => {
    const beacon = beaconMeshRef.current;
    if (!beacon) return;
    const pos = latLonToVec3(lat, lon, EARTH_RADIUS + 0.015);
    beacon.position.copy(pos);
    beacon.lookAt(pos.clone().multiplyScalar(2));
    beacon.visible = true;
  }, []);

  const flyToPlace = useCallback(
    (place: GeoPlace, options?: { customDist?: number; openMap?: boolean; leafletZoom?: number }) => {
      lastFlyRequestedAtRef.current = Date.now();
      setSelectedPlace(place);
      selectedPlaceRef.current = place;
      setAutoOrbit(false);
      placeBeaconOnGlobe(place.lat, place.lon);
      syncLeafletToPlace(place, options?.leafletZoom);

      const cam = cameraRef.current;
      const earth = earthGroupRef.current;
      const tierDist =
        options?.customDist ??
        (place.tier === "continent"
          ? 3.35
          : place.tier === "country"
          ? 2.22
          : place.tier === "city"
          ? 1.88
          : 1.66);

      if (cam && earth) {
        earth.updateMatrixWorld(true);
        const worldDir = latLonToVec3(place.lat, place.lon, 1.0)
          .applyQuaternion(earth.quaternion)
          .normalize();
        const targetPos = worldDir.clone().multiplyScalar(tierDist);
        const lookMat = new THREE.Matrix4().lookAt(targetPos, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0));
        const camQuat = new THREE.Quaternion().setFromRotationMatrix(lookMat);
        flyAnimRef.current = {
          active: true,
          targetCamQuat: camQuat,
          targetDist: tierDist,
        };
      }

      if (options?.openMap !== false) {
        setZoomDist(Math.min(tierDist, 2.2));
        setViewMode("2d");
      }
    },
    [placeBeaconOnGlobe, syncLeafletToPlace]
  );

  const reverseLookupCoords = useCallback(
    async (lat: number, lon: number, fromLeafletClick = false, enterFullscreenMap = true) => {
      const provisional: GeoPlace = {
        id: `pin-${lat.toFixed(3)}-${lon.toFixed(3)}`,
        name: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
        tier: "city",
        lat,
        lon,
        region: "Scanning Coordinates...",
      };
      if (enterFullscreenMap) {
        flyToPlace(provisional, {
          customDist: Math.min(zoomDistRef.current, 2.05),
          openMap: true,
          leafletZoom: fromLeafletClick ? Math.max(leafletMapRef.current?.getZoom() || 10, 8) : 9,
        });
      } else {
        setSelectedPlace(provisional);
        selectedPlaceRef.current = provisional;
        placeBeaconOnGlobe(lat, lon);
      }

      try {
        const res = await fetch(`/api/geocode/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`);
        if (!res.ok) return;
        const data = (await res.json()) as { place?: GeoPlace };
        if (data.place) {
          setSelectedPlace(data.place);
          selectedPlaceRef.current = data.place;
          if (leafletMarkerRef.current) {
            leafletMarkerRef.current.setLatLng([data.place.lat, data.place.lon]);
          }
          if (leafletRingRef.current) {
            leafletRingRef.current.setLatLng([data.place.lat, data.place.lon]);
          }
        }
      } catch {
        // Keep provisional coordinate marker cleanly
      }
    },
    [flyToPlace, placeBeaconOnGlobe]
  );

  const refreshCacheStatusRef = useRef(refreshCacheStatus);
  refreshCacheStatusRef.current = refreshCacheStatus;
  const reverseLookupCoordsRef = useRef(reverseLookupCoords);
  reverseLookupCoordsRef.current = reverseLookupCoords;

  const runLocationSearch = useCallback(
    async (rawQuery: string, autoFocusFirst = true) => {
      const q = rawQuery.trim();
      if (!q) {
        setSearchResults([]);
        setSearchOpen(false);
        return;
      }

      const parsedCoords = parseCoordinatesQuery(q);
      if (parsedCoords) {
        const coordPlace: GeoPlace = {
          id: `coord-${parsedCoords.lat.toFixed(4)}-${parsedCoords.lon.toFixed(4)}`,
          name: parsedCoords.label,
          displayName: `Coordinates ${parsedCoords.label}`,
          tier: "city",
          lat: parsedCoords.lat,
          lon: parsedCoords.lon,
          region: "Resolving street & city...",
        };
        setSearchResults([coordPlace]);
        setSearchOpen(false);
        if (autoFocusFirst) {
          flyToPlace(coordPlace, { openMap: true, leafletZoom: 14 });
          void reverseLookupCoords(parsedCoords.lat, parsedCoords.lon, false, true);
        }
        return;
      }

      setSearchBusy(true);

      const ql = q.toLowerCase();
      const localMatches = GEO_PLACES.filter(
        (p) => p.name.toLowerCase().includes(ql) || (p.region || "").toLowerCase().includes(ql)
      );

      let merged: GeoPlace[] = [...localMatches];
      try {
        const res = await fetch(`/api/geocode/search?q=${encodeURIComponent(q)}`);
        if (res.ok) {
          const data = (await res.json()) as { results?: GeoPlace[] };
          if (Array.isArray(data.results) && data.results.length > 0) {
            const seen = new Set(localMatches.map((m) => `${m.lat.toFixed(2)},${m.lon.toFixed(2)}`));
            const extra = data.results.filter((r) => !seen.has(`${r.lat.toFixed(2)},${r.lon.toFixed(2)}`));
            merged = localMatches.length > 0 ? [...localMatches, ...extra] : data.results;
          }
        }
      } catch {
        // Fall back smoothly
      } finally {
        setSearchBusy(false);
      }

      setSearchResults(merged.slice(0, 8));
      if (autoFocusFirst && merged.length > 0) {
        setSearchOpen(false);
        flyToPlace(merged[0], { openMap: true });
      } else {
        setSearchOpen(merged.length > 0);
      }
    },
    [flyToPlace, reverseLookupCoords]
  );

  useEffect(() => {
    const q = (focusQuery || "").trim();
    if (!q || q === lastHandledFocusQueryRef.current) return;
    lastHandledFocusQueryRef.current = q;
    setSearchQuery(q);
    void runLocationSearch(q, true);
  }, [focusQuery, runLocationSearch]);

  // Whole-screen transition from 3D Orbit into Satellite Map when user zooms in close to Earth
  useEffect(() => {
    if (zoomDist <= 2.25 && viewMode === "3d") {
      const recentFly = Date.now() - lastFlyRequestedAtRef.current < 1500;
      if (!recentFly) {
        const center = getCenterCameraCoords();
        if (center) {
          void reverseLookupCoords(center.lat, center.lon, false, true);
          return;
        }
      }
      setViewMode("2d");
    }
  }, [zoomDist, viewMode, getCenterCameraCoords, reverseLookupCoords]);

  // Ensure Three.js canvas cleanly resizes back when returning from 2D Satellite Map to 3D Orbit
  useEffect(() => {
    if (viewMode === "3d" && mountRef.current && cameraRef.current && rendererRef.current) {
      const nw = Math.max(240, mountRef.current.clientWidth);
      const nh = Math.max(220, mountRef.current.clientHeight);
      cameraRef.current.aspect = nw / nh;
      cameraRef.current.updateProjectionMatrix();
      rendererRef.current.setSize(nw, nh);
      controlsRef.current?.update();
    }
  }, [viewMode]);

  useEffect(() => {
    const applyTransform = (next: { yaw: number; pitch: number; zoom: number }) => {
      const prev = prevHandOffsetRef.current;
      prevHandOffsetRef.current = next;
      if (!prev || !earthGroupRef.current) return;

      const dYaw = next.yaw - prev.yaw;
      const dPitch = next.pitch - prev.pitch;
      if (Math.abs(dYaw) > 0.0001 || Math.abs(dPitch) > 0.0001) {
        flyAnimRef.current = null;
        earthGroupRef.current.rotation.y += dYaw * 1.35;
        earthGroupRef.current.rotation.x = Math.max(
          -1.05,
          Math.min(1.05, earthGroupRef.current.rotation.x + dPitch * 0.85)
        );
      }
      if (cameraRef.current && Math.abs(next.zoom - prev.zoom) > 0.002) {
        flyAnimRef.current = null;
        const nextDist = Math.max(
          MIN_ZOOM_DIST,
          Math.min(MAX_ZOOM_DIST, DEFAULT_ZOOM_DIST - (next.zoom - 1) * 2.2)
        );
        setZoomDist(nextDist);
        cameraRef.current.position.setLength(nextDist);
      }
    };

    if (handRotationOffset) {
      applyTransform(handRotationOffset);
    }
  }, [handRotationOffset]);

  useEffect(() => {
    const onHandTransform = (ev: Event) => {
      const detail = (ev as CustomEvent<{ yaw: number; pitch: number; zoom: number }>).detail;
      if (!detail || !earthGroupRef.current) return;
      const prev = prevHandOffsetRef.current;
      prevHandOffsetRef.current = detail;
      if (!prev) return;
      const dYaw = detail.yaw - prev.yaw;
      const dPitch = detail.pitch - prev.pitch;
      if (Math.abs(dYaw) > 0.0001 || Math.abs(dPitch) > 0.0001) {
        flyAnimRef.current = null;
        earthGroupRef.current.rotation.y += dYaw * 1.35;
        earthGroupRef.current.rotation.x = Math.max(
          -1.05,
          Math.min(1.05, earthGroupRef.current.rotation.x + dPitch * 0.85)
        );
      }
      if (cameraRef.current && Math.abs(detail.zoom - prev.zoom) > 0.002) {
        flyAnimRef.current = null;
        const nextDist = Math.max(
          MIN_ZOOM_DIST,
          Math.min(MAX_ZOOM_DIST, DEFAULT_ZOOM_DIST - (detail.zoom - 1) * 2.2)
        );
        setZoomDist(nextDist);
        cameraRef.current.position.setLength(nextDist);
      }
    };
    window.addEventListener("jarvis-hand-transform", onHandTransform);
    return () => window.removeEventListener("jarvis-hand-transform", onHandTransform);
  }, []);

  useEffect(() => {
    nightUniformRef.current.value = nightMode ? 1.0 : 0.0;
  }, [nightMode]);

  // Full-Screen Interactive Offline-Cached Satellite / Tactical Map
  useEffect(() => {
    const destroyMapSafely = (targetMap: L.Map | null) => {
      if (!targetMap) return;
      try {
        targetMap.stop();
      } catch {
        // ignore
      }
      try {
        targetMap.off();
      } catch {
        // ignore
      }
      try {
        targetMap.remove();
      } catch {
        // ignore
      }
    };

    if (viewMode === "3d") {
      if (leafletMapRef.current) {
        destroyMapSafely(leafletMapRef.current);
        leafletMapRef.current = null;
        leafletTileRef.current = null;
        leafletLabelsRef.current = null;
        leafletRoadsRef.current = null;
        leafletMarkerRef.current = null;
        leafletRingRef.current = null;
      }
      return;
    }

    const container = leafletContainerRef.current;
    if (!container) return;

    let disposed = false;
    let returnOrbitTimer: number | null = null;
    entered2dAtRef.current = Date.now();
    wheelOutAccumRef.current = 0;

    const targetPlace = selectedPlaceRef.current;
    const accent = tacticalAccentRef.current;
    const initialZoom = Math.max(4, zoomDistToLeafletZoom(zoomDistRef.current));
    const map = L.map(container, {
      center: [targetPlace.lat, targetPlace.lon],
      zoom: initialZoom,
      minZoom: 3,
      maxZoom: 18,
      zoomControl: false,
      attributionControl: true,
      // Disable CSS zoom transition timers to prevent _onZoomTransitionEnd firing after pane unmount
      zoomAnimation: false,
      markerZoomAnimation: false,
    });
    leafletMapRef.current = map;

    const gridFallback = createLeafletTacticalGridLayer(accent);
    gridFallback.addTo(map);

    const activeStyle = mapStyleRef.current;
    const tileLayer = createOfflineCachedTileLayer(activeStyle);
    tileLayer.addTo(map);
    leafletTileRef.current = tileLayer;

    if (showLabelsRef.current && activeStyle !== "street") {
      const roadsLayer = createOfflineCachedTileLayer("roads");
      roadsLayer.addTo(map);
      leafletRoadsRef.current = roadsLayer;

      const labelsLayer = createOfflineCachedTileLayer("labels");
      labelsLayer.addTo(map);
      leafletLabelsRef.current = labelsLayer;
    }

    const ring = L.circle([targetPlace.lat, targetPlace.lon], {
      radius:
        targetPlace.tier === "continent"
          ? 240000
          : targetPlace.tier === "country"
          ? 45000
          : targetPlace.tier === "city"
          ? 3500
          : 1500,
      color: accent,
      weight: 1.5,
      fillColor: accent,
      fillOpacity: 0.12,
    }).addTo(map);
    leafletRingRef.current = ring;

    const pinIcon = L.divIcon({
      className: "jarvis-tactical-pin",
      html: `<div style="width:18px;height:18px;border-radius:9999px;border:2px solid ${accent};background:rgba(0,0,0,0.88);display:flex;align-items:center;justify-content:center;"><div style="width:6px;height:6px;border-radius:9999px;background:${accent};"></div></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
    const marker = L.marker([targetPlace.lat, targetPlace.lon], { icon: pinIcon }).addTo(map);
    leafletMarkerRef.current = marker;

    map.on("click", (ev: L.LeafletMouseEvent) => {
      if (disposed) return;
      void reverseLookupCoordsRef.current(ev.latlng.lat, ev.latlng.lng, true, true);
    });

    map.on("zoomend", () => {
      if (disposed || !isLeafletMapReady(map)) return;
      void refreshCacheStatusRef.current();
      const elapsed = Date.now() - entered2dAtRef.current;
      if (elapsed > 750 && map.getZoom() <= 3 && returnOrbitTimer === null) {
        returnOrbitTimer = window.setTimeout(() => {
          returnOrbitTimer = null;
          if (!disposed) returnTo3dOrbit();
        }, 0);
      }
    });

    const handleWheelReturnToOrbit = (ev: WheelEvent) => {
      if (disposed || !isLeafletMapReady(map)) return;
      const elapsed = Date.now() - entered2dAtRef.current;
      if (elapsed <= 750) return;
      if (ev.deltaY > 0 && map.getZoom() <= 4) {
        wheelOutAccumRef.current += ev.deltaY;
        if (map.getZoom() <= 3 && wheelOutAccumRef.current >= 70) {
          wheelOutAccumRef.current = 0;
          if (returnOrbitTimer === null) {
            returnOrbitTimer = window.setTimeout(() => {
              returnOrbitTimer = null;
              if (!disposed) returnTo3dOrbit();
            }, 0);
          }
        }
      } else {
        wheelOutAccumRef.current = 0;
      }
    };
    container.addEventListener("wheel", handleWheelReturnToOrbit, { passive: true });

    const ro = new ResizeObserver(() => {
      if (
        disposed ||
        !container.isConnected ||
        container.clientWidth === 0 ||
        container.clientHeight === 0 ||
        !isLeafletMapReady(map)
      ) {
        return;
      }
      try {
        map.invalidateSize({ animate: false });
      } catch {
        // ignore resize race
      }
    });
    ro.observe(container);

    const initTimer = window.setTimeout(() => {
      if (
        disposed ||
        !container.isConnected ||
        container.clientWidth === 0 ||
        container.clientHeight === 0 ||
        !isLeafletMapReady(map)
      ) {
        return;
      }
      try {
        map.invalidateSize({ animate: false });
      } catch {
        // ignore timer race
      }
    }, 80);

    return () => {
      disposed = true;
      if (returnOrbitTimer !== null) window.clearTimeout(returnOrbitTimer);
      window.clearTimeout(initTimer);
      container.removeEventListener("wheel", handleWheelReturnToOrbit);
      ro.disconnect();
      destroyMapSafely(map);
      if (leafletMapRef.current === map) {
        leafletMapRef.current = null;
        leafletTileRef.current = null;
        leafletLabelsRef.current = null;
        leafletRoadsRef.current = null;
        leafletMarkerRef.current = null;
        leafletRingRef.current = null;
      }
    };
  }, [viewMode, isLeafletMapReady, returnTo3dOrbit]);

  // Swap Leaflet cached tile layer and labels overlay dynamically
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!isLeafletMapReady(map)) return;
    if (leafletTileRef.current) {
      map.removeLayer(leafletTileRef.current);
      leafletTileRef.current = null;
    }
    if (leafletRoadsRef.current) {
      map.removeLayer(leafletRoadsRef.current);
      leafletRoadsRef.current = null;
    }
    if (leafletLabelsRef.current) {
      map.removeLayer(leafletLabelsRef.current);
      leafletLabelsRef.current = null;
    }
    const nextLayer = createOfflineCachedTileLayer(mapStyle);
    nextLayer.addTo(map);
    leafletTileRef.current = nextLayer;

    if (showLabels && mapStyle !== "street") {
      const nextRoads = createOfflineCachedTileLayer("roads");
      nextRoads.addTo(map);
      leafletRoadsRef.current = nextRoads;

      const nextLabels = createOfflineCachedTileLayer("labels");
      nextLabels.addTo(map);
      leafletLabelsRef.current = nextLabels;
    }
  }, [mapStyle, showLabels, isLeafletMapReady]);

  // Update active marker/ring color cleanly without tearing down the map instance
  useEffect(() => {
    const map = leafletMapRef.current;
    if (!isLeafletMapReady(map)) return;
    leafletRingRef.current?.setStyle({ color: tacticalAccent, fillColor: tacticalAccent });
  }, [tacticalAccent, isLeafletMapReady]);

  // 3D Orbital Earth Scene Setup
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const w = Math.max(280, container.clientWidth);
    const h = Math.max(240, container.clientHeight);

    let isSoftwareGl = false;
    try {
      const probeCanvas = document.createElement("canvas");
      const gl =
        probeCanvas.getContext("webgl2") ||
        (probeCanvas.getContext("webgl") as WebGLRenderingContext | null);
      if (gl) {
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        const gpuRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : "";
        isSoftwareGl = /SwiftShader|llvmpipe|Software Rasterizer/i.test(gpuRenderer);
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      }
    } catch {
      isSoftwareGl = false;
    }

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x020305);

    const camera = new THREE.PerspectiveCamera(44, w / h, 0.04, 160);
    camera.position.set(0.18, 0.42, DEFAULT_ZOOM_DIST);
    cameraRef.current = camera;

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: isSoftwareGl ? "low-power" : "high-performance",
    });
    rendererRef.current = renderer;
    renderer.setSize(w, h);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    container.innerHTML = "";
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => e.preventDefault();
    renderer.domElement.addEventListener("webglcontextlost", handleContextLost);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.065;
    controls.enablePan = false;
    controls.minDistance = MIN_ZOOM_DIST;
    controls.maxDistance = MAX_ZOOM_DIST;
    controlsRef.current = controls;

    const onControlStart = () => {
      flyAnimRef.current = null;
    };
    controls.addEventListener("start", onControlStart);

    // Subtle deep space starfield
    const starCount = isSoftwareGl ? 700 : 1800;
    const starPositions = new Float32Array(starCount * 3);
    const starColors = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const inBand = i < starCount * 0.4;
      const theta = Math.random() * Math.PI * 2;
      const phi = inBand
        ? Math.PI / 2 + (Math.random() - 0.5) * 0.36
        : Math.acos(2 * Math.random() - 1);
      const r = 42 + Math.random() * 28;
      let sx = r * Math.sin(phi) * Math.cos(theta);
      let sy = r * Math.cos(phi);
      const sz = r * Math.sin(phi) * Math.sin(theta);
      if (inBand) {
        const tilt = 0.72;
        const ny = sy * Math.cos(tilt) - sx * Math.sin(tilt);
        const nx = sy * Math.sin(tilt) + sx * Math.cos(tilt);
        sx = nx;
        sy = ny;
      }
      starPositions[i * 3] = sx;
      starPositions[i * 3 + 1] = sy;
      starPositions[i * 3 + 2] = sz;
      const b = 0.8 + Math.random() * 0.2;
      starColors[i * 3] = b;
      starColors[i * 3 + 1] = b;
      starColors[i * 3 + 2] = 1.0;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    starGeo.setAttribute("color", new THREE.BufferAttribute(starColors, 3));
    const starSpriteTex = createStarSpriteTexture();
    const starMat = new THREE.PointsMaterial({
      size: 0.24,
      map: starSpriteTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    scene.add(new THREE.Points(starGeo, starMat));

    // Crisp orbital illumination (single primary Sun + soft ambient scatter so night side has no opposing-light seam)
    const sunDir = new THREE.Vector3(-4.2, 2.2, 3.8).normalize();
    const sunLight = new THREE.DirectionalLight(0xfff9f0, 2.75);
    sunLight.position.copy(sunDir).multiplyScalar(12);
    scene.add(sunLight);

    const ambientFill = new THREE.AmbientLight(0x64748b, 0.32);
    scene.add(ambientFill);

    const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x090d14, 0.36);
    scene.add(hemiLight);

    const earthGroup = new THREE.Group();
    scene.add(earthGroup);
    earthGroupRef.current = earthGroup;

    const texBundle = buildNaturalEarthTextures();
    const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    texBundle.albedoTex.anisotropy = maxAniso;
    texBundle.cloudsTex.anisotropy = maxAniso;
    texBundle.lightsTex.anisotropy = maxAniso;

    const earthGeo = new THREE.SphereGeometry(EARTH_RADIUS, 72, 72);
    const earthMat = new THREE.MeshStandardMaterial({
      map: texBundle.albedoTex,
      roughnessMap: texBundle.roughnessTex,
      bumpMap: texBundle.bumpTex,
      bumpScale: 0.022,
      metalness: 0.04,
      roughness: 0.86,
    });

    earthMat.onBeforeCompile = (shader) => {
      shader.uniforms.uLightsMap = { value: texBundle.lightsTex };
      shader.uniforms.uSunDir = { value: sunDir };
      shader.uniforms.uNightOverlay = nightUniformRef.current;

      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec3 vWorldNormalCustom;
          varying vec3 vLocalSpherePos;`
        )
        .replace(
          "#include <worldpos_vertex>",
          `#include <worldpos_vertex>
          vWorldNormalCustom = normalize(mat3(modelMatrix) * objectNormal);
          vLocalSpherePos = position;`
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uLightsMap;
          uniform vec3 uSunDir;
          uniform float uNightOverlay;
          varying vec3 vWorldNormalCustom;
          varying vec3 vLocalSpherePos;
          float hash3d(vec3 p) {
            return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
          }
          float noise3d(vec3 p) {
            vec3 i = floor(p);
            vec3 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float n000 = hash3d(i + vec3(0.0,0.0,0.0));
            float n100 = hash3d(i + vec3(1.0,0.0,0.0));
            float n010 = hash3d(i + vec3(0.0,1.0,0.0));
            float n110 = hash3d(i + vec3(1.0,1.0,0.0));
            float n001 = hash3d(i + vec3(0.0,0.0,1.0));
            float n101 = hash3d(i + vec3(1.0,0.0,1.0));
            float n011 = hash3d(i + vec3(0.0,1.0,1.0));
            float n111 = hash3d(i + vec3(1.0,1.0,1.0));
            return mix(
              mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
              mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
              f.z
            );
          }`
        )
        .replace(
          "#include <map_fragment>",
          `#include <map_fragment>
          float microA = noise3d(vLocalSpherePos * 42.0);
          float microB = noise3d(vLocalSpherePos * 128.0);
          float microShade = (microA * 0.65 + microB * 0.35 - 0.5) * 0.1;
          diffuseColor.rgb = clamp(diffuseColor.rgb * (1.0 + microShade), 0.0, 1.0);
          diffuseColor.rgb *= mix(1.0, 0.36, uNightOverlay);`
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          float ndl = dot(normalize(vWorldNormalCustom), normalize(uSunDir));
          float nightMask = 1.0 - smoothstep(-0.22, 0.18, ndl);
          float effectiveMask = mix(nightMask, max(nightMask, 0.88), uNightOverlay);
          vec3 cityGlow = texture2D(uLightsMap, vMapUv).rgb;
          totalEmissiveRadiance += cityGlow * effectiveMask * 1.45;`
        );
    };
    earthMat.customProgramCacheKey = () => "jarvis-earth-natural-v5";

    const earthMesh = new THREE.Mesh(earthGeo, earthMat);
    earthGroup.add(earthMesh);
    earthMeshRef.current = earthMesh;

    // Target surface reticle ring
    const beaconGeo = new THREE.RingGeometry(0.006, 0.011, 32);
    const beaconMat = new THREE.MeshBasicMaterial({
      color: isMonochrome ? 0xffffff : 0x22d3ee,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
    });
    const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
    beaconMesh.visible = false;
    earthGroup.add(beaconMesh);
    beaconMeshRef.current = beaconMesh;

    // Subtle wispy clouds
    const cloudsGeo = new THREE.SphereGeometry(EARTH_RADIUS + 0.014, 64, 64);
    const cloudsMat = new THREE.MeshStandardMaterial({
      map: texBundle.cloudsTex,
      transparent: true,
      opacity: 0.68,
      roughness: 0.95,
      metalness: 0.0,
      depthWrite: false,
    });
    cloudsMatRef.current = cloudsMat;
    const cloudsMesh = new THREE.Mesh(cloudsGeo, cloudsMat);
    earthGroup.add(cloudsMesh);

    // Delicate FrontSide atmospheric limb scattering (zero hard outer donut)
    const atmoGeo = new THREE.SphereGeometry(EARTH_RADIUS + 0.006, 64, 64);
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDir },
        uSkyColor: { value: new THREE.Color(isMonochrome ? 0xdbeafe : 0x7cc4ff) },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uSkyColor;
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float fresnel = pow(1.0 - max(dot(viewDir, vNormal), 0.0), 4.6);
          float sunSide = smoothstep(-0.3, 0.7, dot(vNormal, normalize(uSunDir)));
          float alpha = fresnel * (0.22 + 0.78 * sunSide) * 0.55;
          gl_FragColor = vec4(uSkyColor, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
    });
    const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
    earthGroup.add(atmoMesh);

    // Subtle orbital horizon halo (smooth fade out at sky edge)
    const outerHaloGeo = new THREE.SphereGeometry(EARTH_RADIUS + 0.026, 64, 64);
    const outerHaloMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: { value: sunDir },
        uSkyColor: { value: new THREE.Color(isMonochrome ? 0xbfdbfe : 0x60a5fa) },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vNormal = normalize(mat3(modelMatrix) * normal);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        uniform vec3 uSkyColor;
        varying vec3 vNormal;
        varying vec3 vWorldPos;
        void main() {
          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          float facingAway = max(dot(viewDir, -vNormal), 0.0);
          float rimBand = smoothstep(0.0, 0.16, facingAway) * (1.0 - smoothstep(0.16, 0.42, facingAway));
          float sunSide = smoothstep(-0.35, 0.65, dot(vNormal, normalize(uSunDir)));
          gl_FragColor = vec4(uSkyColor, rimBand * (0.25 + 0.75 * sunSide) * 0.34);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });
    const outerHaloMesh = new THREE.Mesh(outerHaloGeo, outerHaloMat);
    earthGroup.add(outerHaloMesh);

    // Initial globe orientation facing Atlantic / Europe / Africa
    earthGroup.rotation.y = -2.28;
    earthGroup.rotation.x = 0.24;

    // Click-anywhere raycasting on the 3D Earth sphere
    const raycaster = new THREE.Raycaster();
    const ndcPointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;
    const onPointerDown = (ev: PointerEvent) => {
      downX = ev.clientX;
      downY = ev.clientY;
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - downX, ev.clientY - downY) > 6) return;
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      ndcPointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      ndcPointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndcPointer, camera);
      const hits = raycaster.intersectObject(earthMesh, false);
      if (hits.length > 0) {
        const localHit = earthGroup.worldToLocal(hits[0].point.clone());
        const coords = vec3ToLatLon(localHit.x, localHit.y, localHit.z);
        void reverseLookupCoords(coords.lat, coords.lon, false);
      }
    };
    renderer.domElement.addEventListener("pointerdown", onPointerDown);
    renderer.domElement.addEventListener("pointerup", onPointerUp);

    const ro = new ResizeObserver(() => {
      const nw = Math.max(240, container.clientWidth);
      const nh = Math.max(220, container.clientHeight);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh);
    });
    ro.observe(container);

    let disposed = false;
    let rafId = 0;
    let timerId = 0;
    let last = performance.now();
    let lastLabelSync = 0;

    const tmpWorldPos = new THREE.Vector3();
    const tmpWorldNorm = new THREE.Vector3();
    const tmpToCam = new THREE.Vector3();
    const tmpProj = new THREE.Vector3();

    const projectVisiblePlaces = (dist: number, vw: number, vh: number) => {
      earthGroup.updateMatrixWorld(true);
      const showCountries = dist <= 4.35;
      const showCities = dist <= 2.95;
      const showVillages = dist <= 2.18;

      const candidates: Array<{ place: GeoPlace; x: number; y: number; fade: number; priority: number }> = [];

      for (const p of GEO_PLACES) {
        if (p.tier === "country" && !showCountries) continue;
        if (p.tier === "city" && !showCities) continue;
        if (p.tier === "village" && !showVillages) continue;
        if (p.tier === "continent" && dist < 2.2) continue;

        tmpWorldPos.copy(latLonToVec3(p.lat, p.lon, EARTH_RADIUS + 0.008)).applyMatrix4(earthGroup.matrixWorld);
        tmpWorldNorm.copy(tmpWorldPos).normalize();
        tmpToCam.copy(camera.position).sub(tmpWorldPos).normalize();

        const dot = tmpWorldNorm.dot(tmpToCam);
        if (dot <= 0.16) continue;

        tmpProj.copy(tmpWorldPos).project(camera);
        if (tmpProj.z > 1) continue;

        const sx = (tmpProj.x * 0.5 + 0.5) * vw;
        const sy = (-tmpProj.y * 0.5 + 0.5) * vh;
        if (sx < 36 || sx > vw - 36 || sy < 56 || sy > vh - 36) continue;

        const priority =
          p.tier === "village" ? 40 : p.tier === "city" ? 30 : p.tier === "country" ? 20 : 10;

        candidates.push({
          place: p,
          x: sx,
          y: sy,
          fade: Math.min(1, (dot - 0.16) * 2.5),
          priority,
        });
      }

      candidates.sort((a, b) => b.priority - a.priority || b.fade - a.fade);

      const placedBoxes: Array<{ l: number; r: number; t: number; b: number }> = [];
      const accepted: ProjectedPlace[] = [];

      for (const c of candidates) {
        const bw = Math.max(58, c.place.name.length * 7.4 + 22);
        const bh = 22;
        const box = { l: c.x - bw / 2, r: c.x + bw / 2, t: c.y - bh / 2, b: c.y + bh / 2 };
        const overlaps = placedBoxes.some(
          (pb) => !(box.r < pb.l || box.l > pb.r || box.b < pb.t || box.t > pb.b)
        );
        if (!overlaps) {
          placedBoxes.push(box);
          accepted.push({ place: c.place, x: c.x, y: c.y, fade: c.fade });
          if (accepted.length >= 22) break;
        }
      }

      setVisibleLabels(accepted);
    };

    const tick = () => {
      if (disposed) return;
      if (document.hidden || viewModeRef.current === "2d") {
        last = performance.now();
        timerId = window.setTimeout(() => {
          if (!disposed) rafId = requestAnimationFrame(tick);
        }, 160);
        return;
      }
      const now = performance.now();
      const dt = Math.min(0.08, (now - last) / 1000);
      last = now;

      const fly = flyAnimRef.current;
      if (fly?.active) {
        const curDist = camera.position.length();
        const nextDist = THREE.MathUtils.lerp(curDist, fly.targetDist, Math.min(1, dt * 5.5));
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(fly.targetCamQuat);
        const targetPos = forward.multiplyScalar(-nextDist);
        camera.position.lerp(targetPos, Math.min(1, dt * 5.5)).setLength(nextDist);
        if (Math.abs(nextDist - fly.targetDist) < 0.015 && camera.position.distanceTo(targetPos) < 0.025) {
          flyAnimRef.current = null;
        }
      } else if (autoOrbitRef.current && !isSoftwareGl && zoomDistRef.current > 3.2) {
        earthGroup.rotation.y += dt * 0.055;
      }

      cloudsMesh.rotation.y += dt * 0.014;

      const camDist = camera.position.length();
      if (beaconMesh.visible) {
        const distScale = Math.max(0.28, Math.min(1.25, (camDist - EARTH_RADIUS) * 0.65));
        const pulse = distScale * (1 + 0.14 * Math.sin(now * 0.006));
        beaconMesh.scale.set(pulse, pulse, 1);
      }

      controls.rotateSpeed = Math.max(0.14, Math.min(1.0, (camDist - EARTH_RADIUS) * 0.36));
      controls.zoomSpeed = Math.max(0.45, Math.min(1.0, (camDist - EARTH_RADIUS) * 0.45));

      if (cloudsMatRef.current) {
        const cloudFade = Math.max(0.08, Math.min(0.68, (camDist - 1.65) * 0.45));
        cloudsMatRef.current.opacity = cloudFade;
      }

      controls.update();
      renderer.render(scene, camera);

      if (now - lastLabelSync >= 45) {
        lastLabelSync = now;
        if (Math.abs(camDist - zoomDistRef.current) > 0.015) {
          setZoomDist(camDist);
        }
        projectVisiblePlaces(camDist, container.clientWidth, container.clientHeight);
      }

      if (isSoftwareGl) {
        timerId = window.setTimeout(() => {
          rafId = requestAnimationFrame(tick);
        }, 66);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };
    const onVisibilityChange = () => {
      if (!document.hidden) {
        last = performance.now();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    rafId = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      ro.disconnect();
    renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.removeEventListener("start", onControlStart);
      renderer.domElement.removeEventListener("webglcontextlost", handleContextLost);
      controls.dispose();
      rendererRef.current = null;
      texBundle.albedoTex.dispose();
      texBundle.roughnessTex.dispose();
      texBundle.bumpTex.dispose();
      texBundle.lightsTex.dispose();
      texBundle.cloudsTex.dispose();
      starSpriteTex.dispose();
      starGeo.dispose();
      starMat.dispose();
      earthGeo.dispose();
      earthMat.dispose();
      beaconGeo.dispose();
      beaconMat.dispose();
      cloudsGeo.dispose();
      cloudsMat.dispose();
      atmoGeo.dispose();
      atmoMat.dispose();
      outerHaloGeo.dispose();
      outerHaloMat.dispose();
      renderer.dispose();
    };
  }, [isMonochrome, reverseLookupCoords]);

  const applyZoom = (factor: number) => {
    const cam = cameraRef.current;
    if (!cam) return;
    flyAnimRef.current = null;
    const next = Math.max(MIN_ZOOM_DIST, Math.min(MAX_ZOOM_DIST, cam.position.length() * factor));
    setZoomDist(next);
    cam.position.setLength(next);
    if (isLeafletMapReady(leafletMapRef.current)) {
      leafletMapRef.current.setZoom(zoomDistToLeafletZoom(next), { animate: false });
    }
  };

  const quickFocusPresets = GEO_PLACES.filter((p) =>
    ["co-ma", "ci-cas", "v-chf", "ci-par", "ci-tyo"].includes(p.id)
  );
  const activeLayerLabel = getZoomLayerLabel(zoomDist);
  const altKm = getAltitudeKm(zoomDist);

  return (
    <div
      data-testid="earth-globe-view"
      data-view-mode={viewMode}
      data-map-style={mapStyle}
      className="relative isolate w-full h-full flex flex-col overflow-hidden select-none bg-[#020305]"
    >
      {/* Top God's Eye HUD Control Strip */}
      <div
        className="relative z-[600] flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5 border-b"
        style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
      >
        {/* View Mode Switcher (3D ORBIT vs Full-Screen SATELLITE MAP) */}
        <div
          className="inline-flex items-center rounded-lg border p-0.5 gap-0.5 shrink-0"
          style={{ backgroundColor: "rgba(8, 8, 10, 0.92)", borderColor: theme.border }}
          role="group"
          aria-label="Global Map View Mode"
        >
          <button
            type="button"
            onClick={returnTo3dOrbit}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-mono transition-colors whitespace-nowrap"
            style={{
              backgroundColor: viewMode === "3d" ? theme.accentSoft : "transparent",
              color: viewMode === "3d" ? theme.accent : "#A1A1AA",
            }}
          >
            <Globe className="w-3 h-3" />
            <span>3D ORBIT</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const center = viewMode === "3d" ? getCenterCameraCoords() : null;
              if (center) {
                void reverseLookupCoords(center.lat, center.lon, false, true);
              } else {
                setViewMode("2d");
              }
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-mono transition-colors whitespace-nowrap"
            style={{
              backgroundColor: viewMode === "2d" ? theme.accentSoft : "transparent",
              color: viewMode === "2d" ? theme.accent : "#A1A1AA",
            }}
          >
            <MapIcon className="w-3 h-3" />
            <span>SATELLITE MAP</span>
          </button>
        </div>

        {/* Global Search Bar */}
        <div className="relative flex-1 min-w-[160px] max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runLocationSearch(searchQuery, true);
            }}
            className="flex items-center gap-1.5 rounded-lg border px-2.5 py-1"
            style={{ backgroundColor: "rgba(8, 8, 10, 0.94)", borderColor: theme.borderStrong }}
          >
            <Search className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => {
                if (searchResults.length > 1) setSearchOpen(true);
              }}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="City, street, country, or lat, lon (33.57, -7.59)"
              aria-label="Locate any place or coordinates on Earth"
              className="flex-1 min-w-0 bg-transparent text-xs text-white placeholder:text-zinc-500 focus:outline-none"
            />
            {searchBusy && <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-200" />}
            {searchQuery && !searchBusy && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults([]);
                  setSearchOpen(false);
                }}
                className="text-zinc-400 hover:text-white p-0.5"
              >
                <X className="w-3 h-3" />
              </button>
            )}
            <button
              type="submit"
              className="px-2 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0"
              style={{ backgroundColor: theme.accentSoft, color: theme.accent }}
            >
              LOCATE
            </button>
          </form>

          {searchOpen && searchResults.length > 0 && (
            <div
              className="absolute left-0 right-0 top-full mt-1 rounded-lg border shadow-2xl max-h-56 overflow-y-auto z-[650]"
              style={{ backgroundColor: "rgba(6, 6, 8, 0.98)", borderColor: theme.borderStrong }}
            >
              {searchResults.map((res) => (
                <button
                  key={res.id}
                  type="button"
                  onClick={() => {
                    setSearchOpen(false);
                    setSearchQuery(res.name);
                    flyToPlace(res, { openMap: true });
                  }}
                  className="w-full text-left px-3 py-2 text-xs hover:bg-white/10 flex items-center justify-between gap-2 border-b border-white/5 last:border-b-0"
                >
                  <div className="min-w-0">
                    <div className="text-white font-medium truncate">{res.name}</div>
                    <div className="text-[10px] text-zinc-400 truncate">
                      {res.displayName || res.region || `${res.lat.toFixed(3)}, ${res.lon.toFixed(3)}`}
                    </div>
                  </div>
                  <span className="text-[9px] font-mono uppercase px-1.5 py-0.5 rounded bg-white/10 text-zinc-200 shrink-0">
                    {res.tier}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Close */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Return to JARVIS Core"
          title="Return to JARVIS Core"
          className="w-7 h-7 rounded-full border bg-black/80 flex items-center justify-center text-zinc-300 hover:text-white shrink-0"
          style={{ borderColor: theme.borderStrong }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Main Stage: Full-Screen 3D Orbital Sphere OR Full-Screen Offline-Cached Satellite Map */}
      <div className="flex-1 min-h-0 flex relative">
        {/* 3D Orbital Earth Pane */}
        <div
          className={`relative min-h-0 w-full h-full overflow-hidden ${
            viewMode === "2d" ? "hidden" : ""
          }`}
        >
          <div ref={mountRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

          {/* Progressive Horizon-Culled Place Labels */}
          <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden">
            {visibleLabels.map(({ place, x, y, fade }) => {
              const isSelected = selectedPlace.id === place.id;
              const isVillage = place.tier === "village";
              const isCity = place.tier === "city";
              const isCountry = place.tier === "country";
              return (
                <button
                  key={place.id}
                  type="button"
                  onClick={() => flyToPlace(place, { openMap: true })}
                  style={{
                    left: `${x}px`,
                    top: `${y}px`,
                    opacity: fade,
                    transform: "translate(-50%, -50%)",
                    borderColor: isSelected
                      ? theme.accent
                      : isVillage
                      ? "rgba(255, 255, 255, 0.45)"
                      : isCity
                      ? "rgba(255, 255, 255, 0.34)"
                      : "rgba(255, 255, 255, 0.22)",
                    backgroundColor: isSelected ? "rgba(18, 18, 20, 0.94)" : "rgba(6, 6, 8, 0.82)",
                  }}
                  className="pointer-events-auto absolute inline-flex items-center gap-1 rounded border px-1.5 py-0.5 transition-colors hover:border-white"
                  title={`${place.name} (${place.tier}) — click to open Satellite Map`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{
                      backgroundColor: isVillage
                        ? "#FBBF24"
                        : isCity
                        ? theme.accent
                        : isCountry
                        ? "#E4E4E7"
                        : "#A1A1AA",
                    }}
                  />
                  <span
                    className={
                      place.tier === "continent"
                        ? "text-[11px] font-bold tracking-[0.16em] uppercase text-zinc-200"
                        : isCountry
                        ? "text-[10px] font-semibold tracking-wider uppercase text-zinc-100"
                        : isCity
                        ? "text-[11px] font-medium text-white"
                        : "text-[10px] font-normal text-zinc-200"
                    }
                  >
                    {place.name}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Top-Left Telemetry Card */}
          <div
            className="absolute top-3 left-3 z-20 rounded-xl border px-3 py-2 space-y-0.5 font-mono"
            style={{ backgroundColor: "rgba(6, 6, 8, 0.9)", borderColor: theme.borderStrong }}
          >
            <UtcClockDisplay />
            <div className="text-[10px] text-zinc-400">
              {selectedPlace.lat.toFixed(4)}, {selectedPlace.lon.toFixed(4)}
            </div>
            <div className="flex items-center gap-1.5 text-[10px]" style={{ color: theme.accent }}>
              <span>↕ {altKm.toLocaleString("en-US")} km</span>
              <span className="text-zinc-500">·</span>
              <span className="text-zinc-200 font-semibold">{activeLayerLabel}</span>
            </div>
            <div className="text-[9px] text-zinc-400">Zoom in past 3,900 km to enter Satellite Map</div>
          </div>

          {/* Right-Side 3D Camera Controls */}
          <div className="absolute right-3 top-1/2 -translate-y-1/2 z-20 flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => applyZoom(0.76)}
              aria-label="Zoom In Globe"
              title="Zoom In (Enters Satellite Map automatically)"
              className="w-8 h-8 rounded-full border bg-black/85 flex items-center justify-center text-zinc-200 hover:text-white"
              style={{ borderColor: theme.border }}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => applyZoom(1.32)}
              aria-label="Zoom Out Globe"
              title="Zoom Out"
              className="w-8 h-8 rounded-full border bg-black/85 flex items-center justify-center text-zinc-200 hover:text-white"
              style={{ borderColor: theme.border }}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                flyAnimRef.current = null;
                setZoomDist(DEFAULT_ZOOM_DIST);
                cameraRef.current?.position.set(0.18, 0.42, DEFAULT_ZOOM_DIST);
                controlsRef.current?.target.set(0, 0, 0);
                if (earthGroupRef.current) {
                  earthGroupRef.current.rotation.set(0.24, -2.28, 0);
                }
              }}
              aria-label="Reset Globe Camera"
              title="Reset Camera"
              className="w-8 h-8 rounded-full border bg-black/85 flex items-center justify-center text-zinc-200 hover:text-white"
              style={{ borderColor: theme.border }}
            >
              <Home className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setNightMode((v) => !v)}
              aria-label="Toggle Day Night Terminator"
              title="Toggle Orbital Day / Night Terminator"
              className="w-8 h-8 rounded-full border flex items-center justify-center"
              style={{
                borderColor: theme.borderStrong,
                backgroundColor: nightMode ? theme.accentSoft : "rgba(0,0,0,0.85)",
                color: theme.accent,
              }}
            >
              <Layers className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setAutoOrbit((v) => !v)}
              aria-label="Toggle Auto Orbit"
              title="Toggle Auto-Orbit"
              className="w-8 h-8 rounded-full border flex items-center justify-center"
              style={{
                borderColor: theme.borderStrong,
                backgroundColor: autoOrbit ? theme.accentSoft : "rgba(0,0,0,0.85)",
                color: theme.accent,
              }}
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Full-Screen Interactive Offline-Cached Satellite Detail Map */}
        {viewMode === "2d" && (
          <div
            data-testid="leaflet-tactical-pane"
            className="relative min-h-0 w-full h-full overflow-hidden bg-[#050505]"
          >
            <div ref={leafletContainerRef} className="w-full h-full" />

            {/* Top-Left Return to 3D Orbit + Offline Cache Status */}
            <div className="absolute top-3 left-3 z-[450] flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={returnTo3dOrbit}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-mono font-semibold hover:brightness-110"
                style={{
                  backgroundColor: "rgba(6, 6, 8, 0.94)",
                  borderColor: theme.borderStrong,
                  color: theme.accent,
                }}
              >
                <Globe className="w-3.5 h-3.5" />
                <span>RETURN TO 3D ORBIT</span>
              </button>

              <button
                type="button"
                disabled={precachingArea}
                onClick={() => {
                  const center = leafletMapRef.current?.getCenter();
                  const lat = center?.lat ?? selectedPlace.lat;
                  const lon = center?.lng ?? selectedPlace.lon;
                  const curZ = leafletMapRef.current?.getZoom() ?? 10;
                  void precacheRegionOffline(lat, lon, mapStyle, Math.max(12, Math.min(14, curZ + 2)), 2);
                }}
                title="Offline global map pack is stored locally on disk. Click to download extra ultra-zoom tiles for this area."
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[10px] font-mono hover:brightness-110 disabled:opacity-60"
                style={{
                  backgroundColor: "rgba(6, 6, 8, 0.94)",
                  borderColor: theme.border,
                  color: "#E4E4E7",
                }}
              >
                {precachingArea ? (
                  <Loader2 className="w-3 h-3 animate-spin" style={{ color: theme.accent }} />
                ) : (
                  <HardDrive className="w-3 h-3 text-emerald-400" />
                )}
                <span>
                  {precachingArea
                    ? "DOWNLOADING DETAIL..."
                    : cacheStats?.worldPackReady
                    ? "WORLD OFFLINE READY"
                    : "OFFLINE WORLD"}
                </span>
                {cacheStats && (
                  <span className="inline-flex items-center gap-0.5 text-[9px] text-emerald-400 tabular-nums">
                    · {cacheStats.cachedTiles.toLocaleString("en-US")}
                  </span>
                )}
              </button>
            </div>

            {/* Map Layer Switcher: SATELLITE / TACTICAL / STREET / TERRAIN + LABELS */}
            <div
              className="absolute top-3 right-3 z-[450] inline-flex items-center gap-1 rounded-lg border p-0.5"
              style={{ backgroundColor: "rgba(6, 6, 8, 0.94)", borderColor: theme.borderStrong }}
            >
              {(["satellite", "tactical", "street", "terrain"] as TacticalMapStyle[]).map((styleId) => {
                const active = mapStyle === styleId;
                return (
                  <button
                    key={styleId}
                    type="button"
                    onClick={() => setMapStyle(styleId)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono uppercase transition-colors"
                    style={{
                      backgroundColor: active ? theme.accentSoft : "transparent",
                      color: active ? theme.accent : "#D4D4D8",
                    }}
                  >
                    {styleId === "satellite" && <Satellite className="w-3 h-3" />}
                    <span>{styleId.toUpperCase()}</span>
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => setShowLabels((v) => !v)}
                title="Toggle Street & City Name Labels Overlay"
                className="inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-mono uppercase transition-colors border-l border-white/10 ml-0.5"
                style={{
                  backgroundColor: showLabels ? theme.accentSoft : "transparent",
                  color: showLabels ? theme.accent : "#71717A",
                }}
              >
                <span>LABELS</span>
              </button>
            </div>

            {/* Active Target Region Card */}
            <div
              className="absolute bottom-3 left-3 z-[450] rounded-lg border px-3 py-1.5 max-w-[260px]"
              style={{ backgroundColor: "rgba(6, 6, 8, 0.92)", borderColor: theme.border }}
            >
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-white truncate">{selectedPlace.name}</span>
                <span className="text-[9px] font-mono px-1 py-0.2 rounded bg-emerald-500/20 text-emerald-300 shrink-0">
                  {cacheStats?.worldPackReady ? "WORLD OFFLINE" : "OFFLINE CACHE"}
                </span>
              </div>
              <div className="text-[10px] font-mono text-zinc-400 truncate">
                {selectedPlace.region || `${selectedPlace.lat.toFixed(3)}, ${selectedPlace.lon.toFixed(3)}`}
              </div>
            </div>

            {/* Leaflet Zoom + / - Controls */}
            <div className="absolute right-3 bottom-12 z-[450] flex flex-col gap-1">
              <button
                type="button"
                aria-label="Zoom In Tactical Map"
                onClick={() => {
                  if (isLeafletMapReady(leafletMapRef.current)) {
                    leafletMapRef.current.zoomIn(1, { animate: false });
                  }
                }}
                className="w-8 h-8 rounded-lg border bg-black/85 flex items-center justify-center text-zinc-200 hover:text-white"
                style={{ borderColor: theme.border }}
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                aria-label="Zoom Out Tactical Map"
                onClick={() => {
                  const m = leafletMapRef.current;
                  if (!isLeafletMapReady(m)) return;
                  if (m.getZoom() <= 4) {
                    returnTo3dOrbit();
                  } else {
                    m.zoomOut(1, { animate: false });
                  }
                }}
                className="w-8 h-8 rounded-lg border bg-black/85 flex items-center justify-center text-zinc-200 hover:text-white"
                style={{ borderColor: theme.border }}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Quick Focus Shortcuts */}
        <div
          className={`hidden sm:flex absolute bottom-3 ${
            viewMode === "2d" ? "left-[276px]" : "left-3"
          } right-14 z-[460] flex-wrap items-center justify-end gap-1.5`}
        >
          {quickFocusPresets.map((p) => {
            const active = p.id === selectedPlace.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => flyToPlace(p, { openMap: true })}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono transition-colors"
                style={{
                  backgroundColor: active ? theme.accentSoft : "rgba(6, 6, 8, 0.92)",
                  borderColor: active ? theme.accent : theme.border,
                  color: active ? theme.accent : "#E4E4E7",
                }}
              >
                <Compass className="w-3 h-3" style={{ color: theme.accent }} />
                <span>{p.name}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
