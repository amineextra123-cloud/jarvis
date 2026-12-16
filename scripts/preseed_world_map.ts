import fs from "node:fs";
import path from "node:path";
import {
  MAP_CACHE_ROOT,
  getMapCacheStats,
  getOrRenderMapTile,
  latLonToTileXY,
  type MapTileStyle,
} from "../server/offlineMap.ts";

interface TileJob {
  style: MapTileStyle;
  z: number;
  x: number;
  y: number;
}

const GLOBAL_HUBS: Array<{ name: string; lat: number; lon: number }> = [
  // Morocco & North Africa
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
  { name: "Algiers", lat: 36.7538, lon: 3.0588 },
  { name: "Tunis", lat: 36.8065, lon: 10.1815 },
  { name: "Cairo", lat: 30.0444, lon: 31.2357 },
  // Europe
  { name: "Madrid", lat: 40.4168, lon: -3.7038 },
  { name: "Barcelona", lat: 41.3874, lon: 2.1686 },
  { name: "Lisbon", lat: 38.7223, lon: -9.1393 },
  { name: "Paris", lat: 48.8566, lon: 2.3522 },
  { name: "London", lat: 51.5072, lon: -0.1276 },
  { name: "Amsterdam", lat: 52.3676, lon: 4.9041 },
  { name: "Berlin", lat: 52.52, lon: 13.405 },
  { name: "Rome", lat: 41.9028, lon: 12.4964 },
  { name: "Athens", lat: 37.9838, lon: 23.7275 },
  { name: "Istanbul", lat: 41.0082, lon: 28.9784 },
  { name: "Zurich", lat: 47.3769, lon: 8.5417 },
  { name: "Zermatt", lat: 46.0207, lon: 7.7491 },
  { name: "Hallstatt", lat: 47.5622, lon: 13.6493 },
  { name: "Vienna", lat: 48.2082, lon: 16.3738 },
  { name: "Stockholm", lat: 59.3293, lon: 18.0686 },
  // Middle East & Africa
  { name: "Riyadh", lat: 24.7136, lon: 46.6753 },
  { name: "Dubai", lat: 25.2048, lon: 55.2708 },
  { name: "Amman", lat: 31.9454, lon: 35.9284 },
  { name: "Nairobi", lat: -1.2921, lon: 36.8219 },
  { name: "Lagos", lat: 6.5244, lon: 3.3792 },
  { name: "Cape Town", lat: -33.9249, lon: 18.4241 },
  // Asia & Oceania
  { name: "New Delhi", lat: 28.6139, lon: 77.209 },
  { name: "Mumbai", lat: 19.076, lon: 72.8777 },
  { name: "Beijing", lat: 39.9042, lon: 116.4074 },
  { name: "Shanghai", lat: 31.2304, lon: 121.4737 },
  { name: "Tokyo", lat: 35.6762, lon: 139.6503 },
  { name: "Osaka", lat: 34.6937, lon: 135.5023 },
  { name: "Seoul", lat: 37.5665, lon: 126.978 },
  { name: "Singapore", lat: 1.3521, lon: 103.8198 },
  { name: "Bangkok", lat: 13.7563, lon: 100.5018 },
  { name: "Jakarta", lat: -6.2088, lon: 106.8456 },
  { name: "Sydney", lat: -33.8688, lon: 151.2093 },
  { name: "Melbourne", lat: -37.8136, lon: 144.9631 },
  // Americas
  { name: "New York", lat: 40.7128, lon: -74.006 },
  { name: "Los Angeles", lat: 34.0522, lon: -118.2437 },
  { name: "Chicago", lat: 41.8781, lon: -87.6298 },
  { name: "Miami", lat: 25.7617, lon: -80.1918 },
  { name: "San Francisco", lat: 37.7749, lon: -122.4194 },
  { name: "Toronto", lat: 43.6532, lon: -79.3832 },
  { name: "Mexico City", lat: 19.4326, lon: -99.1332 },
  { name: "Sao Paulo", lat: -23.5505, lon: -46.6333 },
  { name: "Rio de Janeiro", lat: -22.9068, lon: -43.1729 },
  { name: "Buenos Aires", lat: -34.6037, lon: -58.3816 },
  { name: "Lima", lat: -12.0464, lon: -77.0428 },
];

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

  // 1. Complete whole-world satellite & boundaries/city labels z=0..6 (5,461 tiles each)
  for (let z = 0; z <= 6; z++) {
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("satellite", z, x, y);
        add("labels", z, x, y);
      }
    }
  }

  // 2. Complete whole-world street, terrain, and tactical base z=0..5 (1,365 tiles each)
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

  // 3. Complete whole-world high-detail satellite layer z=7 (16,384 tiles)
  {
    const z = 7;
    const n = 1 << z;
    for (let x = 0; x < n; x++) {
      for (let y = 0; y < n; y++) {
        add("satellite", z, x, y);
      }
    }
  }

  // 4. High-zoom urban & street corridors z=8..13 around major cities/villages worldwide
  for (const hub of GLOBAL_HUBS) {
    for (let z = 8; z <= 13; z++) {
      const center = latLonToTileXY(hub.lat, hub.lon, z);
      const radius = z <= 10 ? 2 : 1;
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          add("satellite", z, center.x + dx, center.y + dy);
          add("labels", z, center.x + dx, center.y + dy);
          if (z >= 9) {
            add("roads", z, center.x + dx, center.y + dy);
          }
          if (z <= 11) {
            add("street", z, center.x + dx, center.y + dy);
          }
        }
      }
    }
  }

  return jobs;
}

async function main() {
  fs.mkdirSync(MAP_CACHE_ROOT, { recursive: true });
  const jobs = buildGlobalWorldJobs();
  console.log(`[JARVIS MAP PACK] Queued ${jobs.length.toLocaleString("en-US")} world tiles -> ${MAP_CACHE_ROOT}`);

  let idx = 0;
  let downloaded = 0;
  let diskHits = 0;
  let synthFallbacks = 0;
  const startedAt = Date.now();
  const CONCURRENCY = 18;

  const worker = async () => {
    while (idx < jobs.length) {
      const myIdx = idx++;
      const job = jobs[myIdx];
      const tilePath = path.join(MAP_CACHE_ROOT, job.style, String(job.z), String(job.x), `${job.y}.png`);
      // Fast check: skip if already valid non-synth tile on disk
      if (fs.existsSync(tilePath)) {
        try {
          const st = fs.statSync(tilePath);
          if (st.size > 100) {
            const head = fs.readFileSync(tilePath);
            if (!head.includes(Buffer.from("jarvis-synth")) && !head.includes(Buffer.from("API KEY REQUIRED"))) {
              diskHits += 1;
              continue;
            }
          }
        } catch {
          // re-fetch
        }
      }

      const res = await getOrRenderMapTile({
        style: job.style,
        z: job.z,
        x: job.x,
        y: job.y,
        allowOnlineFetch: true,
        upgradeSynthesizedOnline: true,
      });
      if (res.source === "upstream_cached") downloaded += 1;
      else if (res.source === "disk_cache") diskHits += 1;
      else synthFallbacks += 1;

      const doneCount = myIdx + 1;
      if (doneCount % 2500 === 0 || doneCount === jobs.length) {
        const sec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        const rate = Math.round(doneCount / sec);
        console.log(
          `[JARVIS MAP PACK] ${doneCount.toLocaleString("en-US")}/${jobs.length.toLocaleString("en-US")} | downloaded=${downloaded} disk=${diskHits} synth=${synthFallbacks} | ${rate} tiles/s`
        );
      }
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const stats = getMapCacheStats();
  const mb = (stats.totalBytes / (1024 * 1024)).toFixed(1);
  console.log(
    `[JARVIS MAP PACK COMPLETE] tiles=${stats.cachedTiles} sat=${stats.satelliteTiles} labels=${stats.labelTiles} size=${mb}MB worldPackReady=${stats.worldPackReady}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
