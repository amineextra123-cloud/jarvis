import fs from "node:fs";
import path from "node:path";
import {
  MAP_CACHE_ROOT,
  getMapCacheStats,
  getUpstreamTileUrl,
  isValidUpstreamTileBuffer,
  latLonToTileXY,
  type MapTileStyle,
} from "../server/offlineMap.ts";

interface TileJob {
  style: MapTileStyle;
  z: number;
  x: number;
  y: number;
}

const CURATED_HUBS: Array<{ name: string; lat: number; lon: number }> = [
  { name: "Casablanca", lat: 33.5731, lon: -7.5898 },
  { name: "Rabat", lat: 34.0209, lon: -6.8416 },
  { name: "Marrakesh", lat: 31.6295, lon: -7.9811 },
  { name: "Tangier", lat: 35.7595, lon: -5.834 },
  { name: "Fes", lat: 34.0181, lon: -5.0078 },
  { name: "Agadir", lat: 30.4278, lon: -9.5981 },
  { name: "Chefchaouen", lat: 35.1688, lon: -5.2636 },
  { name: "Ouarzazate", lat: 30.9189, lon: -6.8934 },
  { name: "Essaouira", lat: 31.5085, lon: -9.7595 },
  { name: "Merzouga", lat: 31.0802, lon: -4.0134 },
  { name: "Ifrane", lat: 33.5228, lon: -5.111 },
  { name: "Dakhla", lat: 23.7136, lon: -15.9369 },
  { name: "Meknes", lat: 33.8935, lon: -5.5473 },
  { name: "Oujda", lat: 34.6814, lon: -1.9086 },
  { name: "Tetouan", lat: 35.5889, lon: -5.3626 },
  { name: "Algiers", lat: 36.7538, lon: 3.0588 },
  { name: "Tunis", lat: 36.8065, lon: 10.1815 },
  { name: "Cairo", lat: 30.0444, lon: 31.2357 },
  { name: "Madrid", lat: 40.4168, lon: -3.7038 },
  { name: "Barcelona", lat: 41.3874, lon: 2.1686 },
  { name: "Lisbon", lat: 38.7223, lon: -9.1393 },
  { name: "Paris", lat: 48.8566, lon: 2.3522 },
  { name: "London", lat: 51.5072, lon: -0.1276 },
  { name: "Amsterdam", lat: 52.3676, lon: 4.9041 },
  { name: "Berlin", lat: 52.52, lon: 13.405 },
  { name: "Munich", lat: 48.1351, lon: 11.582 },
  { name: "Rome", lat: 41.9028, lon: 12.4964 },
  { name: "Milan", lat: 45.4642, lon: 9.19 },
  { name: "Athens", lat: 37.9838, lon: 23.7275 },
  { name: "Istanbul", lat: 41.0082, lon: 28.9784 },
  { name: "Zurich", lat: 47.3769, lon: 8.5417 },
  { name: "Geneva", lat: 46.2044, lon: 6.1432 },
  { name: "Zermatt", lat: 46.0207, lon: 7.7491 },
  { name: "Hallstatt", lat: 47.5622, lon: 13.6493 },
  { name: "Vienna", lat: 48.2082, lon: 16.3738 },
  { name: "Prague", lat: 50.0755, lon: 14.4378 },
  { name: "Warsaw", lat: 52.2297, lon: 21.0122 },
  { name: "Stockholm", lat: 59.3293, lon: 18.0686 },
  { name: "Oslo", lat: 59.9139, lon: 10.7522 },
  { name: "Reykjavik", lat: 64.1466, lon: -21.9426 },
  { name: "Dublin", lat: 53.3498, lon: -6.2603 },
  { name: "Riyadh", lat: 24.7136, lon: 46.6753 },
  { name: "Mecca", lat: 21.3891, lon: 39.8579 },
  { name: "Dubai", lat: 25.2048, lon: 55.2708 },
  { name: "Doha", lat: 25.2854, lon: 51.531 },
  { name: "Amman", lat: 31.9454, lon: 35.9284 },
  { name: "Nairobi", lat: -1.2921, lon: 36.8219 },
  { name: "Lagos", lat: 6.5244, lon: 3.3792 },
  { name: "Addis Ababa", lat: 9.032, lon: 38.7469 },
  { name: "Cape Town", lat: -33.9249, lon: 18.4241 },
  { name: "Johannesburg", lat: -26.2041, lon: 28.0473 },
  { name: "New Delhi", lat: 28.6139, lon: 77.209 },
  { name: "Mumbai", lat: 19.076, lon: 72.8777 },
  { name: "Bengaluru", lat: 12.9716, lon: 77.5946 },
  { name: "Beijing", lat: 39.9042, lon: 116.4074 },
  { name: "Shanghai", lat: 31.2304, lon: 121.4737 },
  { name: "Hong Kong", lat: 22.3193, lon: 114.1694 },
  { name: "Taipei", lat: 25.033, lon: 121.5654 },
  { name: "Tokyo", lat: 35.6762, lon: 139.6503 },
  { name: "Osaka", lat: 34.6937, lon: 135.5023 },
  { name: "Kyoto", lat: 35.0116, lon: 135.7681 },
  { name: "Seoul", lat: 37.5665, lon: 126.978 },
  { name: "Singapore", lat: 1.3521, lon: 103.8198 },
  { name: "Bangkok", lat: 13.7563, lon: 100.5018 },
  { name: "Kuala Lumpur", lat: 3.139, lon: 101.6869 },
  { name: "Jakarta", lat: -6.2088, lon: 106.8456 },
  { name: "Manila", lat: 14.5995, lon: 120.9842 },
  { name: "Sydney", lat: -33.8688, lon: 151.2093 },
  { name: "Melbourne", lat: -37.8136, lon: 144.9631 },
  { name: "Auckland", lat: -36.8485, lon: 174.7633 },
  { name: "New York", lat: 40.7128, lon: -74.006 },
  { name: "Washington", lat: 38.9072, lon: -77.0369 },
  { name: "Los Angeles", lat: 34.0522, lon: -118.2437 },
  { name: "Chicago", lat: 41.8781, lon: -87.6298 },
  { name: "Miami", lat: 25.7617, lon: -80.1918 },
  { name: "San Francisco", lat: 37.7749, lon: -122.4194 },
  { name: "Seattle", lat: 47.6062, lon: -122.3321 },
  { name: "Toronto", lat: 43.6532, lon: -79.3832 },
  { name: "Vancouver", lat: 49.2827, lon: -123.1207 },
  { name: "Mexico City", lat: 19.4326, lon: -99.1332 },
  { name: "Bogota", lat: 4.711, lon: -74.0721 },
  { name: "Sao Paulo", lat: -23.5505, lon: -46.6333 },
  { name: "Rio de Janeiro", lat: -22.9068, lon: -43.1729 },
  { name: "Buenos Aires", lat: -34.6037, lon: -58.3816 },
  { name: "Santiago", lat: -33.4489, lon: -70.6693 },
  { name: "Lima", lat: -12.0464, lon: -77.0428 },
];

function collectGlobalHubs(): Array<{ name: string; lat: number; lon: number }> {
  const hubs = [...CURATED_HUBS];
  const gazPath = path.resolve(process.cwd(), "server", "data", "world-gazetteer.json");
  if (fs.existsSync(gazPath)) {
    try {
      const rows = JSON.parse(fs.readFileSync(gazPath, "utf8")) as Array<
        [string, string, number, number, string, string, number]
      >;
      const topCities = rows
        .filter((r) => r[5] !== "country" && Number(r[6] || 0) >= 900_000)
        .sort((a, b) => Number(b[6] || 0) - Number(a[6] || 0))
        .slice(0, 140);
      for (const row of topCities) {
        if (!hubs.some((h) => Math.hypot(h.lat - row[2], h.lon - row[3]) < 0.35)) {
          hubs.push({ name: row[0], lat: row[2], lon: row[3] });
        }
      }
    } catch {
      // keep curated hubs
    }
  }
  return hubs;
}

function buildGlobalWorldJobs(): TileJob[] {
  const jobs: TileJob[] = [];
  const seen = new Set<string>();
  const add = (style: MapTileStyle, z: number, x: number, y: number) => {
    const n = 1 << z;
    const nx = ((x % n) + n) % n;
    if (y < 0 || y >= n) return;
    const key = `${style}/${z}/${nx}/${y}`;
    if (!seen.has(key)) {
      seen.add(key);
      jobs.push({ style, z, x: nx, y });
    }
  };

  // 1. Complete whole-world satellite base z=0..7 (21,845 tiles covering 100% of Earth)
  for (let z = 0; z <= 7; z++) {
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("satellite", z, x, y);
      }
    }
  }

  // 2. Complete whole-world city/country labels z=0..6 (5,461 tiles)
  for (let z = 0; z <= 6; z++) {
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("labels", z, x, y);
      }
    }
  }

  // 3. Complete whole-world street, terrain, and tactical base z=0..5 (1,365 tiles each)
  for (let z = 0; z <= 5; z++) {
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("street", z, x, y);
        add("terrain", z, x, y);
        add("tactical", z, x, y);
      }
    }
  }

  // 4. High-zoom urban & street corridors z=8..13 around ~180 global cities, capitals, and towns
  const hubs = collectGlobalHubs();
  for (const hub of hubs) {
    for (let z = 8; z <= 13; z++) {
      const center = latLonToTileXY(hub.lat, hub.lon, z);
      const radius = z <= 10 ? 2 : 1;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          add("satellite", z, center.x + dx, center.y + dy);
          add("labels", z, center.x + dx, center.y + dy);
          if (z >= 9) add("roads", z, center.x + dx, center.y + dy);
          if (z <= 12) add("street", z, center.x + dx, center.y + dy);
        }
      }
    }
  }

  // 5. Complete whole-world z=8 satellite coverage (65,536 tiles for 100% Earth zoom 8)
  {
    const z = 8;
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("satellite", z, x, y);
      }
    }
  }

  return jobs;
}

async function downloadTileDirect(job: TileJob): Promise<Buffer | null> {
  const url = getUpstreamTileUrl(job.style, job.z, job.x, job.y);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const resp = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) JARVIS-MARK-LVI/1.0",
          Accept: "image/png,image/jpeg,image/webp,*/*",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!resp.ok) continue;
      const arr = await resp.arrayBuffer();
      const buf = Buffer.from(arr);
      if (isValidUpstreamTileBuffer(buf)) return buf;
    } catch {
      // retry once
    }
  }
  return null;
}

async function main() {
  fs.mkdirSync(MAP_CACHE_ROOT, { recursive: true });
  const jobs = buildGlobalWorldJobs();
  console.log(`[JARVIS MAP PACK] Queued ${jobs.length.toLocaleString("en-US")} world tiles -> ${MAP_CACHE_ROOT}`);

  let idx = 0;
  let downloaded = 0;
  let diskHits = 0;
  let failed = 0;
  const startedAt = Date.now();
  const CONCURRENCY = Number(process.env.MAP_PRESEED_CONCURRENCY || 48);

  const worker = async () => {
    while (idx < jobs.length) {
      const myIdx = idx++;
      const job = jobs[myIdx];
      const tilePath = path.join(MAP_CACHE_ROOT, job.style, String(job.z), String(job.x), `${job.y}.png`);
      let cachedOk = false;
      if (fs.existsSync(tilePath)) {
        try {
          const buf = fs.readFileSync(tilePath);
          if (buf.length > 100 && !buf.includes(Buffer.from("jarvis-synth")) && isValidUpstreamTileBuffer(buf)) {
            diskHits += 1;
            cachedOk = true;
          }
        } catch {
          // re-fetch
        }
      }

      if (!cachedOk) {
        const buf = await downloadTileDirect(job);
        if (buf) {
          fs.mkdirSync(path.dirname(tilePath), { recursive: true });
          fs.writeFileSync(tilePath, buf);
          downloaded += 1;
        } else {
          failed += 1;
        }
      }

      const doneCount = myIdx + 1;
      if (doneCount % 2500 === 0 || doneCount === jobs.length) {
        const sec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const rate = Math.round(doneCount / sec);
        console.log(
          `[JARVIS MAP PACK] ${doneCount.toLocaleString("en-US")}/${jobs.length.toLocaleString("en-US")} | downloaded=${downloaded} disk=${diskHits} failed=${failed} | ${rate} tiles/s`
        );
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const stats = getMapCacheStats(true);
  const mb = (stats.totalBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `[JARVIS MAP PACK COMPLETE] tiles=${stats.cachedTiles} sat=${stats.satelliteTiles} labels=${stats.labelTiles} size=${mb}MB worldPackReady=${stats.worldPackReady}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
