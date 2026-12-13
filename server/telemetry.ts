import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { GoogleGenAI } from "@google/genai";
import type {
  DetectedLocalModel,
  ProjectSummarySnapshot,
  SentinelAlert,
  SystemTelemetry,
} from "../src/types/jarvis.ts";
import { MODELS_DIR, type JarvisStorage } from "./storage.ts";

const execFileAsync = promisify(execFile);
export const WORKSPACE_ROOT = path.resolve(process.cwd());

const WINDOWS_RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)/i;

function isPathInsideRoot(rootDir: string, candidate: string): boolean {
  if (process.platform === "win32") {
    const r = rootDir.toLowerCase();
    const c = candidate.toLowerCase();
    return c === r || c.startsWith(r + path.sep);
  }
  return candidate === rootDir || candidate.startsWith(rootDir + path.sep);
}

export function resolveSafeWorkspacePath(relPath: string): string {
  if (!relPath || relPath.includes("\0") || relPath.startsWith("\\\\") || relPath.startsWith("//")) {
    throw new Error("Access denied: invalid or network UNC path.");
  }
  const cleaned = relPath.replace(/^[/\\]+/, "");
  const resolved = path.resolve(WORKSPACE_ROOT, cleaned);
  if (!isPathInsideRoot(WORKSPACE_ROOT, resolved)) {
    throw new Error("Access denied: path must remain inside workspace root.");
  }
  return resolved;
}

export function isProtectedWorkspacePath(relPath: string): boolean {
  if (!relPath || relPath.includes("\0") || relPath.startsWith("\\\\") || relPath.startsWith("//")) {
    return true;
  }
  // Reject Windows Alternate Data Streams (e.g. file.txt:stream) while preserving drive prefixes if validated later
  const colonSegment = /^[A-Za-z]:/.test(relPath) ? relPath.slice(2) : relPath;
  if (colonSegment.includes(":")) return true;

  const norm = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (relPath.includes("..") || path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) return true;
  try {
    resolveSafeWorkspacePath(relPath);
  } catch {
    return true;
  }
  const segments = norm.split("/").filter(Boolean);
  if (segments.some((seg) => WINDOWS_RESERVED_RE.test(seg))) {
    return true;
  }
  const low = norm.toLowerCase();
  return (
    low === ".env" ||
    low.startsWith(".env.") ||
    low.startsWith(".jarvis-data/.vault") ||
    low.startsWith("node_modules/") ||
    low.startsWith(".git/") ||
    low.startsWith(".ssh/") ||
    low === ".ssh"
  );
}

export function listWorkspaceFiles(maxDepth = 3): string[] {
  const results: string[] = [];
  const skip = new Set(["node_modules", ".git", "dist", ".playwright-cli", ".jarvis-data"]);

  function walk(dir: string, depth: number) {
    if (depth > maxDepth || results.length > 200) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (skip.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(WORKSPACE_ROOT, full);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        results.push(rel);
      }
    }
  }

  walk(WORKSPACE_ROOT, 0);
  return results.sort();
}

function inferQuantization(name: string): string | undefined {
  const match = name.match(/(Q[2-8]_[0-9A-Z_]+|F16|F32|BF16|IQ[1-4]_[A-Z]+)/i);
  return match ? match[1].toUpperCase() : undefined;
}

/**
 * Auto-detects downloaded local AI models across JARVIS models folder, LM Studio,
 * Hugging Face cache, Ollama manifests, and ~/models. Zero fake entries.
 */
export function scanLocalAiModels(extraDirs: string[] = []): DetectedLocalModel[] {
  const home = os.homedir();
  const candidates: Array<{ dir: string; hint: DetectedLocalModel["backend_hint"] }> = [
    { dir: MODELS_DIR, hint: "gguf_disk" },
    { dir: path.join(home, "models"), hint: "gguf_disk" },
    { dir: path.join(home, ".lmstudio", "models"), hint: "lm_studio" },
    { dir: path.join(home, ".cache", "lm-studio", "models"), hint: "lm_studio" },
    { dir: path.join(home, ".cache", "huggingface", "hub"), hint: "bionic" },
    { dir: path.join(home, ".ollama", "models", "manifests"), hint: "ollama" },
    ...extraDirs.filter(Boolean).map((d) => ({ dir: path.resolve(d), hint: "gguf_disk" as const })),
  ];

  const found: DetectedLocalModel[] = [];
  const seenPaths = new Set<string>();
  const MODEL_EXTS = new Set([".gguf", ".bin", ".safetensors", ".onnx"]);

  function walkDir(dir: string, rootDir: string, hint: DetectedLocalModel["backend_hint"], depth: number) {
    if (depth > 4 || found.length > 120) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walkDir(full, rootDir, hint, depth + 1);
      } else if (ent.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        const isOllamaManifest = hint === "ollama" && !ent.name.startsWith(".");
        if (!MODEL_EXTS.has(ext) && !isOllamaManifest) continue;
        if (seenPaths.has(full)) continue;
        seenPaths.add(full);
        try {
          const st = fs.statSync(full);
          if (!isOllamaManifest && st.size < 1024) continue;
          const relName = path.relative(rootDir, full);
          found.push({
            id: `${hint}:${relName}`,
            name: isOllamaManifest ? `${path.basename(path.dirname(full))}:${ent.name}` : ent.name,
            format: isOllamaManifest ? "ollama-manifest" : ext.replace(".", "").toUpperCase(),
            source_dir: rootDir,
            path: full,
            size_bytes: st.size,
            backend_hint: hint,
            quantization: inferQuantization(ent.name),
          });
        } catch {
          // Skip unreadable entry
        }
      }
    }
  }

  for (const c of candidates) {
    if (fs.existsSync(c.dir)) {
      walkDir(c.dir, c.dir, c.hint, 0);
    }
  }

  return found.sort((a, b) => b.size_bytes - a.size_bytes);
}

let prevCpuTimes: { idle: number; total: number } | null = null;
let prevNetBytes: { rx: number; tx: number; ts: number } | null = null;
let activePowerProfile = "balanced";

export function setActivePowerProfile(profile: string) {
  activePowerProfile = profile;
}

function readCpuUsagePct(): number {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  if (!prevCpuTimes) {
    prevCpuTimes = { idle, total };
    return Number(Math.min(100, (os.loadavg()[0] / Math.max(1, cpus.length)) * 100).toFixed(1));
  }
  const dIdle = idle - prevCpuTimes.idle;
  const dTotal = total - prevCpuTimes.total;
  prevCpuTimes = { idle, total };
  if (dTotal <= 0) return 0;
  return Number((((dTotal - dIdle) / dTotal) * 100).toFixed(1));
}

function readLinuxThermalC(): number | null {
  try {
    const base = "/sys/class/thermal";
    if (!fs.existsSync(base)) return null;
    const zones = fs.readdirSync(base).filter((z) => z.startsWith("thermal_zone"));
    let maxTemp = -1;
    for (const z of zones) {
      const tempPath = path.join(base, z, "temp");
      if (fs.existsSync(tempPath)) {
        const raw = Number.parseFloat(fs.readFileSync(tempPath, "utf8").trim());
        if (!Number.isNaN(raw)) {
          const c = raw > 1000 ? raw / 1000 : raw;
          if (c > maxTemp && c < 150) maxTemp = c;
        }
      }
    }
    return maxTemp > 0 ? Number(maxTemp.toFixed(1)) : null;
  } catch {
    return null;
  }
}

async function readRealGpuTelemetry(): Promise<SystemTelemetry["gpu"]> {
  // 1. Check Linux DRM sysfs busy percentage + optional VRAM sysfs
  try {
    const drm = "/sys/class/drm";
    if (fs.existsSync(drm)) {
      const cards = fs.readdirSync(drm).filter((d) => /^card\d+$/.test(d));
      for (const card of cards) {
        const devDir = path.join(drm, card, "device");
        const busyFile = path.join(devDir, "gpu_busy_percent");
        const vramTotalFile = path.join(devDir, "mem_info_vram_total");
        const vramUsedFile = path.join(devDir, "mem_info_vram_used");
        const vramTotal = fs.existsSync(vramTotalFile)
          ? Math.round(Number.parseFloat(fs.readFileSync(vramTotalFile, "utf8").trim()) / (1024 * 1024))
          : null;
        const vramUsed = fs.existsSync(vramUsedFile)
          ? Math.round(Number.parseFloat(fs.readFileSync(vramUsedFile, "utf8").trim()) / (1024 * 1024))
          : null;

        if (fs.existsSync(busyFile)) {
          const pct = Number.parseFloat(fs.readFileSync(busyFile, "utf8").trim());
          if (!Number.isNaN(pct)) {
            return {
              present: true,
              name: `DRM ${card}`,
              usage_pct: Math.round(pct),
              temp_c: null,
              vram_total_mb: vramTotal && !Number.isNaN(vramTotal) ? vramTotal : null,
              vram_used_mb: vramUsed && !Number.isNaN(vramUsed) ? vramUsed : null,
            };
          }
        }
      }
    }
  } catch {
    // Ignore DRM read error
  }

  // 2. Check NVIDIA SMI if present
  try {
    const { stdout } = await execFileAsync(
      "nvidia-smi",
      [
        "--query-gpu=name,utilization.gpu,temperature.gpu,memory.total,memory.used",
        "--format=csv,noheader,nounits",
      ],
      { timeout: 600 }
    );
    const first = stdout.trim().split("\n")[0];
    if (first) {
      const [name, util, temp, memTotal, memUsed] = first.split(",").map((s) => s.trim());
      return {
        present: true,
        name: name || "NVIDIA GPU",
        usage_pct: Number.isNaN(Number(util)) ? null : Number(util),
        temp_c: Number.isNaN(Number(temp)) ? null : Number(temp),
        vram_total_mb: Number.isNaN(Number(memTotal)) ? null : Number(memTotal),
        vram_used_mb: Number.isNaN(Number(memUsed)) ? null : Number(memUsed),
      };
    }
  } catch {
    // No NVIDIA GPU or headless container
  }

  return { present: false, name: null, usage_pct: null, temp_c: null, vram_total_mb: null, vram_used_mb: null };
}

function readRealProcessCount(): number | null {
  try {
    const entries = fs.readdirSync("/proc");
    let count = 0;
    for (const e of entries) {
      if (/^\d+$/.test(e)) count++;
    }
    return count > 0 ? count : null;
  } catch {
    return null;
  }
}

function readLinuxBattery(): SystemTelemetry["battery"] {
  try {
    const base = "/sys/class/power_supply";
    if (!fs.existsSync(base)) {
      return {
        present: false,
        percent: null,
        status: "AC / Container Host",
        power_watts: null,
        health_pct: null,
        cycle_count: null,
        time_remaining_min: null,
      };
    }
    const batDir = fs.readdirSync(base).find((d) => d.startsWith("BAT"));
    if (!batDir) {
      return {
        present: false,
        percent: null,
        status: "AC / Desktop Host",
        power_watts: null,
        health_pct: null,
        cycle_count: null,
        time_remaining_min: null,
      };
    }
    const readNum = (name: string) => {
      const p = path.join(base, batDir, name);
      if (!fs.existsSync(p)) return null;
      const n = Number.parseFloat(fs.readFileSync(p, "utf8").trim());
      return Number.isNaN(n) ? null : n;
    };
    const readStr = (name: string) => {
      const p = path.join(base, batDir, name);
      return fs.existsSync(p) ? fs.readFileSync(p, "utf8").trim() : "Unknown";
    };

    const pct = readNum("capacity");
    const status = readStr("status");
    const powerUw = readNum("power_now");
    const full = readNum("energy_full") ?? readNum("charge_full");
    const design = readNum("energy_full_design") ?? readNum("charge_full_design");
    const nowEnergy = readNum("energy_now") ?? readNum("charge_now");
    const cycles = readNum("cycle_count");

    const watts = powerUw !== null ? Number((powerUw / 1_000_000).toFixed(2)) : null;
    const health = full && design ? Number(((full / design) * 100).toFixed(1)) : null;
    let timeMin: number | null = null;
    if (watts && watts > 0.2 && nowEnergy && full) {
      const hours =
        status.toLowerCase() === "charging"
          ? Math.max(0, full - nowEnergy) / 1_000_000 / watts
          : nowEnergy / 1_000_000 / watts;
      timeMin = Math.round(hours * 60);
    }

    return {
      present: true,
      percent: pct,
      status,
      power_watts: watts,
      health_pct: health,
      cycle_count: cycles,
      time_remaining_min: timeMin,
    };
  } catch {
    return {
      present: false,
      percent: null,
      status: "Unavailable",
      power_watts: null,
      health_pct: null,
      cycle_count: null,
      time_remaining_min: null,
    };
  }
}

function readNetThroughput(): { rx: number; tx: number } {
  try {
    const devPath = "/proc/net/dev";
    if (!fs.existsSync(devPath)) return { rx: 0, tx: 0 };
    const lines = fs.readFileSync(devPath, "utf8").split("\n").slice(2);
    let rx = 0;
    let tx = 0;
    for (const line of lines) {
      const parts = line.trim().split(/[:\s]+/);
      if (parts.length >= 10 && parts[0] !== "lo") {
        rx += Number.parseInt(parts[1], 10) || 0;
        tx += Number.parseInt(parts[9], 10) || 0;
      }
    }
    const now = Date.now();
    if (!prevNetBytes) {
      prevNetBytes = { rx, tx, ts: now };
      return { rx: 0, tx: 0 };
    }
    const dt = Math.max(0.2, (now - prevNetBytes.ts) / 1000);
    const rxRate = Math.max(0, Math.round((rx - prevNetBytes.rx) / dt));
    const txRate = Math.max(0, Math.round((tx - prevNetBytes.tx) / dt));
    prevNetBytes = { rx, tx, ts: now };
    return { rx: rxRate, tx: txRate };
  } catch {
    return { rx: 0, tx: 0 };
  }
}

export async function collectSystemTelemetry(): Promise<SystemTelemetry> {
  const cpus = os.cpus();
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;

  let diskTotal = 0;
  let diskUsed = 0;
  let diskPct = 0;
  try {
    const { stdout } = await execFileAsync("df", ["-k", WORKSPACE_ROOT], { timeout: 2000 });
    const lines = stdout.trim().split("\n");
    if (lines.length >= 2) {
      const cols = lines[1].trim().split(/\s+/);
      diskTotal = (Number.parseInt(cols[1], 10) || 0) * 1024;
      diskUsed = (Number.parseInt(cols[2], 10) || 0) * 1024;
      diskPct = Number.parseFloat((cols[4] || "0").replace("%", "")) || 0;
    }
  } catch {
    // Ignore df failure on non-POSIX
  }

  const ifaces: SystemTelemetry["network"]["interfaces"] = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    if (!addrs) continue;
    for (const a of addrs) {
      if (a.family === "IPv4") {
        ifaces.push({ name, address: a.address, family: a.family, internal: a.internal });
      }
    }
  }

  let username = "user";
  try {
    username = os.userInfo().username || "user";
  } catch {
    username = process.env.USER || "user";
  }

  const [net, gpu] = await Promise.all([
    Promise.resolve(readNetThroughput()),
    readRealGpuTelemetry(),
  ]);

  return {
    timestamp: new Date().toISOString(),
    hostname: os.hostname(),
    username,
    platform: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    uptime_sec: Math.round(os.uptime()),
    process_count: readRealProcessCount(),
    cpu: {
      model: cpus[0]?.model || "Unknown CPU",
      cores: cpus.length,
      load_avg: os.loadavg().map((n) => Number(n.toFixed(2))) as [number, number, number],
      usage_pct: readCpuUsagePct(),
      temp_c: readLinuxThermalC(),
    },
    gpu,
    memory: {
      total_bytes: totalMem,
      used_bytes: usedMem,
      free_bytes: freeMem,
      used_pct: Number(((usedMem / Math.max(1, totalMem)) * 100).toFixed(1)),
    },
    disk: {
      mount: WORKSPACE_ROOT,
      total_bytes: diskTotal,
      used_bytes: diskUsed,
      used_pct: diskPct,
    },
    battery: readLinuxBattery(),
    network: {
      interfaces: ifaces,
      rx_bytes_per_sec: net.rx,
      tx_bytes_per_sec: net.tx,
    },
    power_profile: activePowerProfile,
  };
}

export class ProjectSummaryService {
  private storage: JarvisStorage;
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;

  constructor(storage: JarvisStorage) {
    this.storage = storage;
  }

  start() {
    this.stop();
    const cfg = this.storage.getConfig();
    if (!cfg.ui.project_summary_auto_scan) return;
    const ms = Math.max(15_000, cfg.ui.project_summary_interval_sec * 1000);
    this.timer = setInterval(() => {
      void this.scanNow(false);
    }, ms);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async scanNow(force = false, conversationId = "default-session", activeFileOverride?: string): Promise<ProjectSummarySnapshot | null> {
    if (this.scanning) {
      return this.storage.getProjectSummary();
    }
    this.scanning = true;
    try {
      const cfg = this.storage.getConfig();
      const targetRel = activeFileOverride ?? cfg.ui.active_file ?? "package.json";
      let fileName = "";
      let fileText = "";

      if (targetRel) {
        try {
          const safePath = resolveSafeWorkspacePath(targetRel);
          if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
            fileName = targetRel;
            fileText = fs.readFileSync(safePath, "utf8").slice(0, 12_000);
          }
        } catch {
          fileName = targetRel;
          fileText = "";
        }
      }

      const recentMsgs = this.storage.getMessages(conversationId, 12);
      const convText = recentMsgs
        .slice(-8)
        .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 320)}`)
        .join("\n");

      const contextKey = fileName ? `file:${fileName}` : `conv:${conversationId}`;
      const hashInput = `FILE:${fileName}\n${fileText}\n\nCONV:\n${convText}`;
      const sourceHash = crypto.createHash("sha256").update(hashInput).digest("hex");

      if (!force) {
        const existing = this.storage.getProjectSummary(contextKey);
        if (existing && existing.source_hash === sourceHash) {
          return existing;
        }
      }

      const synthesized = await this.synthesizeSummary(fileName, fileText, convText);
      return this.storage.upsertProjectSummary({
        context_key: contextKey,
        title: synthesized.title,
        active_file: fileName,
        conversation_id: conversationId,
        summary_text: synthesized.summary_text,
        highlights: synthesized.highlights,
        source_hash: sourceHash,
        model_used: synthesized.model_used,
      });
    } finally {
      this.scanning = false;
    }
  }

  private async synthesizeSummary(
    fileName: string,
    fileText: string,
    convText: string
  ): Promise<{ title: string; summary_text: string; highlights: string[]; model_used: string }> {
    const cfg = this.storage.getConfig();
    const prompt = [
      'Summarize the active file and recent session context as strict JSON: {"title": "3-6 word title", "summary": "2 concise sentences", "highlights": ["up to 3 short takeaways"]}.',
      `Active file (${fileName || "none"}):\n${fileText.slice(0, 5000)}`,
      `Recent conversation:\n${convText.slice(0, 2500)}`,
    ].join("\n\n");

    if (cfg.providers.routing_mode !== "offline_only" && !cfg.providers.simulate_offline && process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY,
          httpOptions: { headers: { "User-Agent": "aistudio-build" } },
        });
        const resp = await ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: prompt,
          config: {
            systemInstruction: "Return only valid JSON with keys title, summary, highlights.",
            responseMimeType: "application/json",
          },
        });
        const text = resp.text?.trim() || "";
        const parsed = JSON.parse(text) as { title?: string; summary?: string; highlights?: string[] };
        if (parsed.summary) {
          return {
            title: String(parsed.title || fileName || "Active Workspace").slice(0, 80),
            summary_text: String(parsed.summary),
            highlights: Array.isArray(parsed.highlights)
              ? parsed.highlights.map((h) => String(h)).slice(0, 3)
              : [],
            model_used: "gemini-4-hydrogen",
          };
        }
      } catch {
        // Fall through to deterministic local extractive summary
      }
    }

    const lines = fileText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const symbols = lines
      .filter((l) => /^(export |function |class |async function |const |def |interface |type )/.test(l))
      .slice(0, 3)
      .map((s) => s.slice(0, 68));

    const userTurns = convText
      .split("\n")
      .filter((l) => l.startsWith("USER:"))
      .map((l) => l.replace(/^USER:\s*/, "").trim());

    const title = fileName ? `${path.basename(fileName)} Context` : "Active Command Session";
    const summary_text = fileName
      ? `Tracking ${fileName} (${lines.length} non-empty lines) alongside ${userTurns.length} recent user commands.`
      : `Active command session with ${userTurns.length} recent turns recorded.`;

    const highlights =
      symbols.length > 0
        ? symbols
        : userTurns.slice(-3).map((u) => u.slice(0, 68));

    return {
      title,
      summary_text,
      highlights: highlights.length > 0 ? highlights : ["Workspace ready for scanning"],
      model_used: "offline-extractive",
    };
  }
}

export function evaluateSentinelAlerts(
  telemetry: SystemTelemetry,
  storage: JarvisStorage
): SentinelAlert[] {
  const cfg = storage.getConfig();
  if (!cfg.sentinel.enabled) return [];
  const alerts: SentinelAlert[] = [];

  if (telemetry.cpu.temp_c !== null && telemetry.cpu.temp_c >= cfg.sentinel.cpu_temp_warn_c) {
    alerts.push({
      id: `cpu-temp-${Math.round(telemetry.cpu.temp_c)}`,
      severity: "critical",
      title: "High CPU Temperature",
      detail: `CPU thermal zone reached ${telemetry.cpu.temp_c}°C (threshold ${cfg.sentinel.cpu_temp_warn_c}°C).`,
      timestamp: telemetry.timestamp,
    });
  }

  if (telemetry.memory.used_pct >= 92) {
    alerts.push({
      id: "mem-pressure",
      severity: "warning",
      title: "Elevated Memory Pressure",
      detail: `System memory usage is at ${telemetry.memory.used_pct}%.`,
      timestamp: telemetry.timestamp,
    });
  }

  if (
    telemetry.battery.present &&
    telemetry.battery.percent !== null &&
    telemetry.battery.percent <= cfg.sentinel.battery_low_pct &&
    telemetry.battery.status.toLowerCase() !== "charging"
  ) {
    alerts.push({
      id: "bat-low",
      severity: "critical",
      title: "Battery Critically Low",
      detail: `Battery at ${telemetry.battery.percent}% (${telemetry.battery.status}).`,
      timestamp: telemetry.timestamp,
    });
  }

  return alerts;
}
