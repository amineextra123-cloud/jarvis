import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import express from "express";
import dotenv from "dotenv";
import type { HologramBlueprint, HubModelEntry, ModelDownloadJob } from "./src/types/jarvis.ts";
import { parseBlendHeaderAndBlocks } from "./src/lib/blendParser.ts";
import {
  applyClientHardwareOverride,
  assessModelHardwareFit,
  inferParamsBillionsFromName,
  inferQuantFromName,
  inferTaskFromModel,
} from "./src/lib/hardwareFit.ts";
import { buildProjectHologramBlueprint } from "./src/lib/hologramBlueprints.ts";
import { parseCoordinatesQuery } from "./src/lib/geoMath.ts";
import {
  renderModelMonogramSvg,
  resolveModelAvatarUrl,
  resolveOfficialModelAvatarFile,
} from "./src/lib/modelAvatars.ts";
import { resolveVoiceProfile } from "./src/lib/voices.ts";
import { CognitiveRouterService } from "./server/ai.ts";
import { McpManager } from "./server/mcp.ts";
import {
  MODELS_3D_DIR,
  clearStudioScene,
  convertBlendToGlbIfAvailable,
  deleteStudioAssetFile,
  generateBlenderAssetOnDisk,
  getStudioScene,
  modifyStudioScene,
  resolveSafeConnectedFile,
  resolveSafeConnectedFolder,
  saveClientConnectedFolderManifest,
  saveStudioScene,
  saveUploaded3DAsset,
  scanConnectedFolder,
} from "./server/models3d.ts";
import {
  buildGameOptimizationProfiles,
  executeAdvancedOsAction,
  generateJarvisInstructionFile,
  getNotificationsState,
  pollAppLifecycle,
  probeHostDependencies,
  processIncomingSocialMessage,
  pushIncomingNotification,
  readHardwareFitProfile,
  translateWithGoogleOrFallback,
  triggerDependencyInstall,
  updateAutoResponderConfig,
} from "./server/osSuite.ts";
import { buildChromeExtensionZip, buildUserscriptSource } from "./server/browserCompanion.ts";
import {
  APK_FILENAME,
  APK_PATH,
  APPIMAGE_FILENAME,
  APPIMAGE_PATH,
  WINDOWS_BUNDLE_FILENAME,
  WINDOWS_BUNDLE_PATH,
  buildAndroidApk,
  buildLinuxAppImage,
  buildWindowsBundle,
  getAndroidApkInfo,
  getAppImageInfo,
  getWindowsBundleInfo,
} from "./server/packager.ts";
import {
  getCachedGeocodeReverse,
  getCachedGeocodeSearch,
  getMapCacheStats,
  getOrRenderMapTile,
  precacheSatelliteArea,
  reverseOfflineGazetteer,
  sanitizeMapStyle,
  saveCachedGeocodeReverse,
  saveCachedGeocodeSearch,
  searchOfflineGazetteer,
  tileBufferToBmp32,
  type OfflinePlaceRecord,
} from "./server/offlineMap.ts";
import { installDroppedPlugin, type DroppedPluginFile } from "./server/plugins.ts";
import {
  BACKUPS_DIR,
  DATA_DIR,
  MODELS_DIR,
  PLUGINS_DIR,
  JarvisStorage,
  decryptVaultBlob,
  encryptVaultBlob,
} from "./server/storage.ts";
import { buildZipBuffer, type ZipEntryInput } from "./server/zipBuilder.ts";
import {
  ProjectSummaryService,
  collectSystemTelemetry,
  evaluateSentinelAlerts,
  listWorkspaceFiles,
  scanLocalAiModels,
} from "./server/telemetry.ts";
import { BUILTIN_TOOLS, ToolExecutor, executeTerminalCommand } from "./server/tools.ts";

dotenv.config();

const RUNTIME_API_KEY_FILE = path.join(DATA_DIR, "runtime-key.json");
const SOCIAL_SECRETS_FILE = path.join(DATA_DIR, "social-secrets.json");

function loadSavedRuntimeApiKey(): void {
  try {
    if (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length >= 24) {
      return;
    }
    if (!fs.existsSync(RUNTIME_API_KEY_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(RUNTIME_API_KEY_FILE, "utf8")) as { encrypted?: string };
    if (raw?.encrypted) {
      const dec = decryptVaultBlob(raw.encrypted).trim();
      if (dec.length >= 24) {
        process.env.GEMINI_API_KEY = dec;
      }
    }
  } catch {
    // ignore corrupt/unreadable key cache
  }
}
loadSavedRuntimeApiKey();

let cachedKey = "";
let cachedCloudAi: GoogleGenAI | null = null;
let cachedTtsAi: GoogleGenAI | null = null;

export function isValidGeminiApiKey(raw?: string): boolean {
  const k = String(raw || "").trim();
  if (!k || k.length < 24) return false;
  if (/^(?:my[_-]?gemini|your[_-]?|placeholder|example|changeme|null|undefined)/i.test(k)) {
    return false;
  }
  return true;
}

function getCloudAi(): GoogleGenAI | null {
  const key = (process.env.GEMINI_API_KEY || "").trim();
  if (!isValidGeminiApiKey(key)) {
    cachedKey = "";
    cachedCloudAi = null;
    cachedTtsAi = null;
    return null;
  }
  if (key !== cachedKey || !cachedCloudAi) {
    cachedKey = key;
    cachedCloudAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
    cachedTtsAi = new GoogleGenAI({
      apiKey: key,
      apiVersion: "v1beta",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedCloudAi;
}

function getTtsAi(): GoogleGenAI | null {
  getCloudAi();
  return cachedTtsAi;
}

function computeWavPcmRms(buf: Buffer): number | null {
  if (buf.length < 48 || buf.subarray(0, 4).toString("ascii") !== "RIFF") return null;
  const step = Math.max(2, Math.floor((buf.length - 44) / 4000) * 2);
  let sumSq = 0;
  let count = 0;
  for (let i = 44; i + 1 < buf.length; i += step) {
    const sample = buf.readInt16LE(i) / 32768;
    sumSq += sample * sample;
    count++;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

function normalizeQuietWavBuffer(buf: Buffer): Buffer {
  if (buf.length < 48 || buf.subarray(0, 4).toString("ascii") !== "RIFF") return buf;
  let maxAbs = 0;
  for (let i = 44; i + 1 < buf.length; i += 2) {
    const abs = Math.abs(buf.readInt16LE(i));
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs < 16 || maxAbs >= 18000) return buf;
  const gain = Math.min(12, 22000 / maxAbs);
  if (gain <= 1.15) return buf;
  const out = Buffer.from(buf);
  for (let i = 44; i + 1 < out.length; i += 2) {
    const scaled = Math.max(-32768, Math.min(32767, Math.round(out.readInt16LE(i) * gain)));
    out.writeInt16LE(scaled, i);
  }
  return out;
}

function ensurePlayableWavBase64(base64Data: string, rawMimeType?: string): string {
  const buf = Buffer.from(base64Data, "base64");
  if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF") {
    return base64Data;
  }
  if (!rawMimeType || /l16|pcm/i.test(rawMimeType)) {
    const rateMatch = String(rawMimeType || "").match(/rate=(\d+)/i);
    const sampleRate = rateMatch ? Number.parseInt(rateMatch[1], 10) : 24000;
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + buf.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(buf.length, 40);
    return Buffer.concat([header, buf]).toString("base64");
  }
  return base64Data;
}

const ALLOWED_MODEL_DOWNLOAD_HOSTS = new Set([
  "huggingface.co",
  "cdn-lfs.huggingface.co",
  "cdn-lfs-us-1.huggingface.co",
  "raw.githubusercontent.com",
]);

function validateModelDownloadUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS URLs are permitted for model downloads.");
  }
  const host = parsed.hostname.toLowerCase();
  const allowed =
    ALLOWED_MODEL_DOWNLOAD_HOSTS.has(host) ||
    host.endsWith(".huggingface.co") ||
    host.endsWith(".hf.co");
  if (!allowed) {
    throw new Error("Downloads are restricted to verified Hugging Face / GitHub model hosts.");
  }
  return parsed;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "16mb" }));

  // Serve MediaPipe Tasks Vision WASM and local .task model locally for offline/instant hand tracking
  const mediapipeNodeWasm = path.resolve(process.cwd(), "node_modules/@mediapipe/tasks-vision/wasm");
  const mediapipeDistWasm = path.resolve(process.cwd(), "dist/wasm/mediapipe");
  const mediapipePublicWasm = path.resolve(process.cwd(), "public/wasm/mediapipe");
  const mediapipeWasmDir = fs.existsSync(mediapipeNodeWasm)
    ? mediapipeNodeWasm
    : fs.existsSync(mediapipeDistWasm)
    ? mediapipeDistWasm
    : mediapipePublicWasm;
  if (fs.existsSync(mediapipeWasmDir)) {
    app.use("/wasm/mediapipe", express.static(mediapipeWasmDir));
  }
  const publicModelsDir = fs.existsSync(path.resolve(process.cwd(), "public/models"))
    ? path.resolve(process.cwd(), "public/models")
    : path.resolve(process.cwd(), "dist/models");
  if (fs.existsSync(publicModelsDir)) {
    app.use("/models", express.static(publicModelsDir));
  }
  const publicModelAvatarsDir = fs.existsSync(path.resolve(process.cwd(), "public/assets/models"))
    ? path.resolve(process.cwd(), "public/assets/models")
    : path.resolve(process.cwd(), "dist/assets/models");
  if (fs.existsSync(publicModelAvatarsDir)) {
    app.use("/assets/models", express.static(publicModelAvatarsDir));
  }

  const storage = new JarvisStorage();
  const mcp = new McpManager();
  const toolExecutor = new ToolExecutor(storage);
  toolExecutor.setMcpExecutor((name, args) => mcp.callTool(name, args));

  const router = new CognitiveRouterService(storage, toolExecutor, mcp);
  const summaryService = new ProjectSummaryService(storage);
  summaryService.start();
  void summaryService.scanNow(false);

  const downloadJobs = new Map<string, ModelDownloadJob>();
  const downloadAborts = new Map<string, AbortController>();

  interface SeedHubModel {
    id: string;
    title: string;
    author: string;
    downloads: number;
    likes: number;
    updated_ago: string;
    staff_pick: boolean;
    recommended_quick_chat: boolean;
    parameters: string;
    architecture: string;
    formats: Array<"GGUF" | "MLX" | "Safetensors">;
    capabilities: { vision?: boolean; tools?: boolean; reasoning?: boolean };
    description: string;
    highlights: string[];
    params_b: number;
    tags: string[];
    default_gguf_files?: Array<{ filename: string; quantization: string; size_bytes?: number }>;
  }

  const hfAvatarCache = new Map<string, string>();
  const hfAvatarBinaryCache = new Map<string, { buf: Buffer; contentType: string; ts: number }>();
  const AVATAR_DISK_CACHE_DIR = path.resolve(process.cwd(), ".jarvis-data", "model-avatars");

  function normalizeHfImageUrl(rawUrl?: string): string | undefined {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("/")) return `https://huggingface.co${trimmed}`;
    if (/^https:\/\//i.test(trimmed)) return trimmed;
    return undefined;
  }

  async function resolveHfAvatarUrl(author: string, _modelId?: string): Promise<string | undefined> {
    const key = author.trim();
    const cacheKey = key.toLowerCase();
    if (key) {
      const cached = hfAvatarCache.get(cacheKey);
      if (cached !== undefined) return cached || undefined;

      // Query ONLY official Hugging Face organizations (never personal /api/users/* portraits or README images)
      try {
        const resp = await fetch(`https://huggingface.co/api/organizations/${encodeURIComponent(key)}/overview`, {
          headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
          signal: AbortSignal.timeout(3500),
        });
        if (resp.ok) {
          const data = (await resp.json()) as { avatarUrl?: string };
          const normalized = normalizeHfImageUrl(data?.avatarUrl);
          if (normalized) {
            hfAvatarCache.set(cacheKey, normalized);
            return normalized;
          }
        }
      } catch {
        // ignore and fall back cleanly to SVG monogram
      }
      hfAvatarCache.set(cacheKey, "");
    }

    return undefined;
  }

  function formatBytesLabel(bytes?: number): string | undefined {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return undefined;
    const gb = bytes / 1024 ** 3;
    if (gb >= 1) return `${gb.toFixed(2)} GB`;
    const mb = bytes / 1024 ** 2;
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function formatRelativeAgo(iso?: string): string {
    if (!iso) return "Recently updated";
    const diffMs = Date.now() - new Date(iso).getTime();
    if (!Number.isFinite(diffMs) || diffMs < 0) return "Recently updated";
    const hours = Math.floor(diffMs / 3600_000);
    if (hours < 1) return "Just now";
    if (hours < 24) return `${hours} hours ago`;
    const days = Math.floor(hours / 24);
    if (days < 60) return `${days} days ago`;
    return `${Math.floor(days / 30)} months ago`;
  }

  const CURATED_HUB_SEED: SeedHubModel[] = [
    {
      id: "Qwen/Qwen2.5-7B-Instruct-GGUF",
      title: "Qwen2.5 7B Instruct (GGUF)",
      author: "Qwen",
      downloads: 2450000,
      likes: 1840,
      updated_ago: "Verified GGUF",
      staff_pick: true,
      recommended_quick_chat: true,
      parameters: "7.6B",
      architecture: "qwen2",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: true },
      description:
        "Alibaba Cloud Qwen2.5 7B Instruct quantized in GGUF. Excels at instruction following, tool calling, structured JSON, and responsive local desktop chat.",
      highlights: [
        "128K Context Window: handles entire project files and multi-turn technical sessions.",
        "Fast Local Inference: runs smoothly on 6–8 GB VRAM GPUs or 16 GB system RAM.",
        "Native Function Calling: reliable JSON and shell/tool argument synthesis.",
      ],
      params_b: 7.6,
      tags: ["chat", "quick-chat", "tools", "coding", "gguf"],
      default_gguf_files: [
        { filename: "qwen2.5-7b-instruct-q4_k_m.gguf", quantization: "Q4_K_M", size_bytes: 4683074240 },
        { filename: "qwen2.5-7b-instruct-q5_k_m.gguf", quantization: "Q5_K_M", size_bytes: 5444252352 },
        { filename: "qwen2.5-7b-instruct-q8_0.gguf", quantization: "Q8_0", size_bytes: 8098265792 },
      ],
    },
    {
      id: "bartowski/Llama-3.2-3B-Instruct-GGUF",
      title: "Llama 3.2 3B Instruct (GGUF)",
      author: "bartowski",
      downloads: 1820000,
      likes: 1120,
      updated_ago: "Verified GGUF",
      staff_pick: true,
      recommended_quick_chat: true,
      parameters: "3.2B",
      architecture: "llama",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: false },
      description:
        "Meta Llama 3.2 3B Instruct quantized by Bartowski. Ultra-fast lightweight assistant built for low-RAM laptops, quick replies, and instant voice turnaround.",
      highlights: [
        "Lightweight 2.0 GB Q4_K_M Footprint: runs effortlessly even on CPU-only machines.",
        "Instant Voice Turnaround: minimal first-token latency for real-time JARVIS voice responses.",
      ],
      params_b: 3.2,
      tags: ["chat", "quick-chat", "fast", "tools", "gguf"],
      default_gguf_files: [
        { filename: "Llama-3.2-3B-Instruct-Q4_K_M.gguf", quantization: "Q4_K_M", size_bytes: 2019377696 },
        { filename: "Llama-3.2-3B-Instruct-Q6_K.gguf", quantization: "Q6_K", size_bytes: 2641512992 },
        { filename: "Llama-3.2-3B-Instruct-Q8_0.gguf", quantization: "Q8_0", size_bytes: 3421772800 },
      ],
    },
    {
      id: "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF",
      title: "Qwen2.5 Coder 7B Instruct (GGUF)",
      author: "Qwen",
      downloads: 1590000,
      likes: 1460,
      updated_ago: "Verified GGUF",
      staff_pick: true,
      recommended_quick_chat: true,
      parameters: "7.6B",
      architecture: "qwen2",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: true },
      description:
        "Dedicated coding specialist in 7B size with strong TypeScript, Python, C++, Blender Python, and debugging precision inside a compact laptop footprint.",
      highlights: [
        "Trained on 5.5T Code & Repo Tokens across 92 programming languages.",
        "Repository-Scale Debugging: accurate multi-file refactoring and patch generation.",
      ],
      params_b: 7.6,
      tags: ["coding", "tools", "quick-chat", "gguf"],
      default_gguf_files: [
        { filename: "qwen2.5-coder-7b-instruct-q4_k_m.gguf", quantization: "Q4_K_M", size_bytes: 4683074240 },
        { filename: "qwen2.5-coder-7b-instruct-q5_k_m.gguf", quantization: "Q5_K_M", size_bytes: 5444252352 },
        { filename: "qwen2.5-coder-7b-instruct-q8_0.gguf", quantization: "Q8_0", size_bytes: 8098265792 },
      ],
    },
    {
      id: "unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF",
      title: "DeepSeek R1 Distill Qwen 7B (GGUF)",
      author: "unsloth",
      downloads: 1340000,
      likes: 1680,
      updated_ago: "Verified GGUF",
      staff_pick: true,
      recommended_quick_chat: true,
      parameters: "7.6B",
      architecture: "qwen2",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: false, reasoning: true },
      description:
        "Unsloth dynamic GGUF quantization of DeepSeek-R1-Distill-Qwen-7B for chain-of-thought math, logic, and engineering reasoning on consumer hardware.",
      highlights: [
        "Step-by-Step Reasoning Traces with distilled DeepSeek-R1 logic.",
        "Compact 4.7 GB Q4_K_M Weight Footprint compatible with mainstream laptops.",
      ],
      params_b: 7.6,
      tags: ["reasoning", "coding", "quick-chat", "gguf"],
      default_gguf_files: [
        { filename: "DeepSeek-R1-Distill-Qwen-7B-Q4_K_M.gguf", quantization: "Q4_K_M", size_bytes: 4683074240 },
        { filename: "DeepSeek-R1-Distill-Qwen-7B-Q6_K.gguf", quantization: "Q6_K", size_bytes: 6254551296 },
      ],
    },
    {
      id: "bartowski/gemma-2-9b-it-GGUF",
      title: "Gemma 2 9B Instruct (GGUF)",
      author: "bartowski",
      downloads: 980000,
      likes: 820,
      updated_ago: "Verified GGUF",
      staff_pick: false,
      recommended_quick_chat: true,
      parameters: "9.2B",
      architecture: "gemma2",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: true },
      description:
        "Google Gemma 2 9B Instruct quantized in GGUF by Bartowski, offering crisp prose, balanced reasoning, and strong instruction adherence.",
      highlights: [
        "Sliding Window Attention for steady memory footprint.",
        "Strong multilingual and technical summarization accuracy.",
      ],
      params_b: 9.2,
      tags: ["chat", "reasoning", "quick-chat", "gguf"],
      default_gguf_files: [
        { filename: "gemma-2-9b-it-Q4_K_M.gguf", quantization: "Q4_K_M", size_bytes: 5762916608 },
        { filename: "gemma-2-9b-it-Q6_K.gguf", quantization: "Q6_K", size_bytes: 7587856640 },
      ],
    },
    {
      id: "bartowski/Mistral-7B-Instruct-v0.3-GGUF",
      title: "Mistral 7B Instruct v0.3 (GGUF)",
      author: "bartowski",
      downloads: 1120000,
      likes: 760,
      updated_ago: "Verified GGUF",
      staff_pick: false,
      recommended_quick_chat: true,
      parameters: "7.2B",
      architecture: "llama",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: false },
      description:
        "Mistral 7B Instruct v0.3 with native function calling support and extended 32k vocabulary for rapid local execution.",
      highlights: [
        "Extended 32k Token Context with fast KV cache reuse.",
        "Native Function Calling tokens for tool-driven agents.",
      ],
      params_b: 7.2,
      tags: ["chat", "tools", "quick-chat", "gguf"],
      default_gguf_files: [
        { filename: "Mistral-7B-Instruct-v0.3-Q4_K_M.gguf", quantization: "Q4_K_M", size_bytes: 4372812000 },
        { filename: "Mistral-7B-Instruct-v0.3-Q8_0.gguf", quantization: "Q8_0", size_bytes: 7695240000 },
      ],
    },
    {
      id: "bartowski/Qwen2.5-14B-Instruct-GGUF",
      title: "Qwen2.5 14B Instruct (GGUF)",
      author: "bartowski",
      downloads: 740000,
      likes: 610,
      updated_ago: "Verified GGUF",
      staff_pick: false,
      recommended_quick_chat: false,
      parameters: "14.7B",
      architecture: "qwen2",
      formats: ["GGUF"],
      capabilities: { vision: false, tools: true, reasoning: true },
      description:
        "Higher-capacity 14B Qwen2.5 model for 16 GB+ RAM workstations needing deeper architectural reasoning and complex code synthesis.",
      highlights: [
        "High Coding & Reasoning Accuracy approaching 32B class models.",
        "Runs cleanly on 12 GB VRAM or split GPU + 16 GB RAM.",
      ],
      params_b: 14.7,
      tags: ["coding", "reasoning", "tools", "gguf"],
      default_gguf_files: [
        { filename: "Qwen2.5-14B-Instruct-Q4_K_M.gguf", quantization: "Q4_K_M", size_bytes: 8988116000 },
        { filename: "Qwen2.5-14B-Instruct-Q5_K_M.gguf", quantization: "Q5_K_M", size_bytes: 10510420000 },
      ],
    },
    {
      id: "Qwen/Qwen2.5-VL-7B-Instruct-GGUF",
      title: "Qwen2.5 VL 7B Instruct (GGUF)",
      author: "Qwen",
      downloads: 420000,
      likes: 510,
      updated_ago: "Verified GGUF",
      staff_pick: true,
      recommended_quick_chat: false,
      parameters: "8.3B",
      architecture: "qwen2_vl",
      formats: ["GGUF"],
      capabilities: { vision: true, tools: true, reasoning: true },
      description:
        "Multimodal vision-language GGUF capable of inspecting screenshots, charts, CAD layouts, and webcam frames directly on your local GPU.",
      highlights: [
        "Native Image & Document Understanding inside llama.cpp / LM Studio.",
        "Compact 7B Visual Backbone fits in 8–12 GB VRAM.",
      ],
      params_b: 8.3,
      tags: ["vision", "tools", "reasoning", "gguf"],
      default_gguf_files: [
        { filename: "qwen2.5-vl-7b-instruct-q4_k_m.gguf", quantization: "Q4_K_M", size_bytes: 4950000000 },
      ],
    },
  ];

  async function startOrResumeDownload(job: ModelDownloadJob, append: boolean) {
    const controller = new AbortController();
    downloadAborts.set(job.id, controller);
    job.status = "downloading";
    job.error = undefined;

    try {
      const headers: Record<string, string> = {};
      if (append && job.bytes_downloaded > 0) {
        headers.Range = `bytes=${job.bytes_downloaded}-`;
      }
      const response = await fetch(job.url, { headers, signal: controller.signal });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status} downloading model`);
      }

      const contentLen = Number(response.headers.get("content-length") || 0);
      if (response.status === 206 && contentLen > 0) {
        job.total_bytes = job.bytes_downloaded + contentLen;
      } else if (contentLen > 0) {
        job.total_bytes = contentLen;
        if (append && response.status === 200) {
          job.bytes_downloaded = 0;
          append = false;
        }
      }

      fs.mkdirSync(path.dirname(job.destination), { recursive: true });
      const outStream = fs.createWriteStream(job.destination, { flags: append ? "a" : "w" });
      const reader = response.body.getReader();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          outStream.write(value);
          job.bytes_downloaded += value.byteLength;
          if (job.total_bytes > 0) {
            job.progress_pct = Math.min(100, Math.round((job.bytes_downloaded / job.total_bytes) * 100));
          }
        }
      }
      await new Promise<void>((resolve) => outStream.end(() => resolve()));

      // Compute full SHA-256 checksum on disk
      const hash = crypto.createHash("sha256");
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(job.destination);
        rs.on("data", (chunk) => hash.update(chunk));
        rs.on("end", () => resolve());
        rs.on("error", reject);
      });
      job.sha256 = hash.digest("hex");
      job.verified = fs.existsSync(job.destination) && fs.statSync(job.destination).size > 0;
      job.progress_pct = 100;
      job.status = "completed";
      if (job.verified) {
        const curCfg = storage.getConfig();
        storage.updateConfig({
          providers: {
            ...curCfg.providers,
            active_local_model: job.filename,
            bionic_model: job.filename,
            lm_studio_model: job.filename,
          },
        });
        router.invalidateStatusCache();
      }
    } catch (err) {
      if (controller.signal.aborted) {
        job.status = "paused";
      } else {
        job.status = "error";
        job.error = String(err);
      }
    } finally {
      downloadAborts.delete(job.id);
    }
  }

  toolExecutor.setModelDownloader(async (modelQuery: string) => {
    const q = String(modelQuery || "").trim().toLowerCase();
    let matchedUrl = "";
    let matchedFilename = "";
    let matchedRepoId = "";

    const seed =
      CURATED_HUB_SEED.find(
        (m) =>
          m.id.toLowerCase() === q ||
          m.title.toLowerCase().includes(q) ||
          m.id.toLowerCase().includes(q)
      ) || (!q ? CURATED_HUB_SEED[0] : undefined);

    if (seed?.default_gguf_files?.[0]) {
      matchedRepoId = seed.id;
      matchedFilename = seed.default_gguf_files[0].filename;
      matchedUrl = `https://huggingface.co/${seed.id}/resolve/main/${matchedFilename}`;
    } else if (q) {
      try {
        const searchUrl = new URL("https://huggingface.co/api/models");
        searchUrl.searchParams.set("filter", "gguf");
        searchUrl.searchParams.set("sort", "downloads");
        searchUrl.searchParams.set("direction", "-1");
        searchUrl.searchParams.set("limit", "6");
        searchUrl.searchParams.set("full", "true");
        searchUrl.searchParams.set("search", modelQuery);
        const resp = await fetch(searchUrl.toString(), {
          headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
          signal: AbortSignal.timeout(5000),
        });
        if (resp.ok) {
          const rows = (await resp.json()) as Array<{
            id?: string;
            siblings?: Array<{ rfilename?: string }>;
          }>;
          for (const row of rows) {
            const file = row.siblings?.find(
              (s) => s.rfilename && s.rfilename.toLowerCase().endsWith(".gguf") && !/mmproj/i.test(s.rfilename)
            );
            if (row.id && file?.rfilename) {
              matchedRepoId = row.id;
              matchedFilename = file.rfilename;
              matchedUrl = `https://huggingface.co/${row.id}/resolve/main/${file.rfilename}`;
              break;
            }
          }
        }
      } catch {
        // Fallback below
      }
    }

    if (!matchedUrl || !matchedFilename) {
      const msg = `Could not locate a verifiable GGUF artifact for "${modelQuery}".`;
      return {
        ok: false,
        message: msg,
        error: msg,
      };
    }

    const validUrl = validateModelDownloadUrl(matchedUrl);
    const safeName = matchedFilename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const dest = path.join(MODELS_DIR, safeName);
    const job: ModelDownloadJob = {
      id: crypto.randomUUID(),
      filename: safeName,
      url: validUrl.toString(),
      destination: dest,
      status: "downloading",
      progress_pct: 0,
      bytes_downloaded: 0,
      total_bytes: 0,
      verified: false,
    };
    downloadJobs.set(job.id, job);
    void startOrResumeDownload(job, false);
    return {
      ok: true,
      job: {
        job_id: job.id,
        model_id: matchedRepoId,
        filename: safeName,
        destination: `.jarvis-data/models/${safeName}`,
      },
      message: `Queued GGUF download for ${matchedRepoId} (${safeName}) to .jarvis-data/models/${safeName}.`,
    };
  });

  // Config & Voice Personality
  app.get("/api/config", (_req, res) => {
    res.json(storage.getConfig());
  });

  app.put("/api/config", (req, res) => {
    const updated = storage.updateConfig(req.body || {});
    router.invalidateStatusCache();
    summaryService.start();
    res.json(updated);
  });

  // Telemetry & Sentinel
  app.get("/api/telemetry", async (_req, res) => {
    const telemetry = await collectSystemTelemetry();
    const alerts = evaluateSentinelAlerts(telemetry, storage);
    res.json({ telemetry, alerts });
  });

  app.get("/api/workspace/files", (_req, res) => {
    res.json({ files: listWorkspaceFiles(3) });
  });

  // Project Summary
  app.get("/api/project-summary", (_req, res) => {
    const summary = storage.getProjectSummary();
    res.json({ summary });
  });

  app.post("/api/project-summary/scan", async (req, res) => {
    const { conversationId, activeFile, force } = (req.body || {}) as {
      conversationId?: string;
      activeFile?: string;
      force?: boolean;
    };
    if (typeof activeFile === "string") {
      storage.updateConfig({ ui: { active_file: activeFile } });
    }
    const summary = await summaryService.scanNow(
      force !== false,
      conversationId || "default-session",
      activeFile
    );
    res.json({ summary });
  });

  // Conversations & Chat Streaming (SSE)
  app.get("/api/conversations", (_req, res) => {
    res.json({ conversations: storage.listConversations() });
  });

  app.post("/api/conversations", (req, res) => {
    const title = String(req.body?.title || "New Session");
    res.json({ conversation: storage.createConversation(title) });
  });

  app.get("/api/conversations/:id/messages", (req, res) => {
    res.json({ messages: storage.getMessages(req.params.id, 100) });
  });

  app.post("/api/chat/stream", async (req, res) => {
    const { conversationId = "default-session", prompt = "", confirmed = false } = (req.body ||
      {}) as {
      conversationId?: string;
      prompt?: string;
      confirmed?: boolean;
    };
    if (!prompt.trim()) {
      res.status(400).json({ error: "Prompt is required." });
      return;
    }

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");

    const sendEvent = (payload: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      await router.runTurn(conversationId, prompt, sendEvent, Boolean(confirmed));
    } catch (err) {
      sendEvent({ type: "error", error: String(err) });
      sendEvent({ type: "done", tier_used: "tier_2_cloud", model_used: "error" });
    } finally {
      res.end();
    }
  });

  app.post("/api/abort", (_req, res) => {
    router.abortAll();
    res.json({ aborted: true, timestamp: new Date().toISOString() });
  });

  // Providers & Tools
  app.get("/api/providers/status", async (_req, res) => {
    res.json(await router.getProvidersStatus(true));
  });

  app.post("/api/providers/test", async (req, res) => {
    const cfg = storage.getConfig();
    const model = String(req.body?.model || cfg.providers.gemini_model || "gemini-4-hydrogen");
    const status = await router.getProvidersStatus(true);
    let cloudOk = false;
    let cloudDetail = "No server GEMINI_API_KEY configured";
    const ai = getCloudAi();
    if (ai) {
      try {
        const resp = await ai.models.generateContent({
          model,
          contents: "Reply with OK",
        });
        cloudOk = Boolean((resp.text || "").trim());
        cloudDetail = cloudOk ? `${model} responded` : "Empty response";
      } catch (err) {
        cloudDetail = err instanceof Error ? err.message.slice(0, 120) : String(err);
      }
    }
    const localOk = status.bionic.available || status.lm_studio.available;
    const localDetail = status.bionic.available
      ? `Bionic (${status.bionic.models.length} models)`
      : status.lm_studio.available
      ? `LM Studio (${status.lm_studio.models.length} models)`
      : `Standby (${cfg.providers.active_local_model || "Qwen2.5-7B-Instruct"})`;
    res.json({ cloud_ok: cloudOk, cloud_detail: cloudDetail, local_ok: localOk, local_detail: localDetail });
  });

  app.get("/api/tools", (_req, res) => {
    const all = [...BUILTIN_TOOLS, ...mcp.listTools()].map((t) => ({
      ...t,
      effective_policy: toolExecutor.getPolicyForTool(t),
    }));
    res.json({ tools: all });
  });

  app.post("/api/tools/execute", async (req, res) => {
    const { name, arguments: args = {}, confirmed = false } = (req.body || {}) as {
      name: string;
      arguments?: Record<string, unknown>;
      confirmed?: boolean;
    };
    const result = await toolExecutor.execute(name, args, {
      confirmed,
      externalTools: mcp.listTools(),
    });
    res.json(result);
  });

  // MCP Plugin Hub
  app.get("/api/mcp/servers", (_req, res) => {
    res.json({ servers: mcp.listServers(), tools: mcp.listTools(), logs: mcp.getLogs() });
  });

  app.post("/api/mcp/servers", async (req, res) => {
    const body = req.body || {};
    const entry = mcp.upsertServer({
      name: String(body.name || "custom_mcp"),
      transport: body.transport === "http" ? "http" : "stdio",
      command: body.command ? String(body.command) : "",
      args: Array.isArray(body.args) ? body.args.map(String) : [],
      url: body.url ? String(body.url) : "",
      enabled: Boolean(body.enabled),
    });
    if (entry.enabled) {
      await mcp.connectAndDiscover(entry.name);
    }
    res.json({ servers: mcp.listServers(), tools: mcp.listTools(), logs: mcp.getLogs() });
  });

  app.post("/api/mcp/servers/:name/toggle", async (req, res) => {
    await mcp.toggleAndProbeServer(req.params.name, Boolean(req.body?.enabled));
    res.json({ servers: mcp.listServers(), tools: mcp.listTools(), logs: mcp.getLogs() });
  });

  app.delete("/api/mcp/servers/:name", (req, res) => {
    mcp.removeServer(req.params.name);
    res.json({ servers: mcp.listServers(), tools: mcp.listTools(), logs: mcp.getLogs() });
  });

  // Cloud Code Plugins & SKILL.md Drag-and-Drop Hub
  app.get("/api/plugins", (_req, res) => {
    res.json({ plugins: storage.listPlugins(), plugins_dir: PLUGINS_DIR });
  });

  app.post("/api/plugins/import", async (req, res) => {
    try {
      const files = Array.isArray(req.body?.files) ? (req.body.files as DroppedPluginFile[]) : [];
      const result = installDroppedPlugin(files, storage, mcp);
      res.json({
        ...result,
        plugins: storage.listPlugins(),
        servers: mcp.listServers(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/plugins/:id/toggle", (req, res) => {
    const id = String(req.params.id || "").trim();
    const enabled = Boolean(req.body?.enabled);
    storage.togglePlugin(id, enabled);
    res.json({ plugins: storage.listPlugins() });
  });

  app.delete("/api/plugins/:id", (req, res) => {
    const rawId = String(req.params.id || "").trim();
    const safeId = rawId.replace(/[^a-zA-Z0-9._-]/g, "");
    storage.deletePlugin(rawId);
    if (safeId) {
      const root = path.resolve(PLUGINS_DIR);
      const target = path.resolve(root, safeId);
      if (target.startsWith(root + path.sep) && fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
    res.json({ plugins: storage.listPlugins() });
  });

  // Isolated Sandbox & Controlled Host PC Terminal
  app.post("/api/terminal/exec", async (req, res) => {
    const command = String(req.body?.command || "").trim();
    const mode = req.body?.mode === "host" ? "host" : "sandbox";
    const result = await executeTerminalCommand(command, mode);
    res.json(result);
  });

  // Memory CRUD
  app.get("/api/memories", (req, res) => {
    const q = String(req.query.q || "");
    res.json({ memories: storage.listMemories(q, 100) });
  });

  app.post("/api/memories", (req, res) => {
    const { category = "general", key = "", value = "", importance = 5 } = req.body || {};
    if (!String(key).trim() || !String(value).trim()) {
      res.status(400).json({ error: "Both key and value are required." });
      return;
    }
    const item = storage.remember(String(category), String(key), String(value), Number(importance));
    res.json({ memory: item });
  });

  app.delete("/api/memories/:id", (req, res) => {
    storage.forgetMemory(req.params.id);
    res.json({ deleted: true });
  });

  // Maps & GGUF Model Downloader
  app.post("/api/maps/route", async (req, res) => {
    const { query = "", destination = "" } = req.body || {};
    const out = await toolExecutor.execute("geocode_and_route", { query, destination }, { confirmed: true });
    res.json(out.data);
  });

  app.get("/api/workspace/backups", (_req, res) => {
    const files = fs.existsSync(BACKUPS_DIR)
      ? fs.readdirSync(BACKUPS_DIR).map((f) => {
          const st = fs.statSync(path.join(BACKUPS_DIR, f));
          return { filename: f, size_bytes: st.size, mtime: st.mtime.toISOString() };
        })
      : [];
    res.json({ backups: files.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 30) });
  });

  const resolveRequestHardwareProfile = async (query: Record<string, unknown>) => {
    const base = await readHardwareFitProfile();
    const ramRaw = query.ramGb !== undefined ? Number(query.ramGb) : undefined;
    const vramRaw = query.vramGb !== undefined ? Number(query.vramGb) : undefined;
    const gpuNameRaw = typeof query.gpuName === "string" ? query.gpuName : undefined;
    return applyClientHardwareOverride(base, {
      ramGb: ramRaw !== undefined && Number.isFinite(ramRaw) && ramRaw > 0 ? ramRaw : undefined,
      vramGb: vramRaw !== undefined && Number.isFinite(vramRaw) && vramRaw >= 0 ? vramRaw : undefined,
      gpuName: gpuNameRaw,
    });
  };

  app.get("/api/hardware/fit", async (req, res) => {
    const hardware = await resolveRequestHardwareProfile(req.query as Record<string, unknown>);
    res.json({ hardware });
  });

  app.get("/api/models/local-scan", async (req, res) => {
    const cfg = storage.getConfig();
    const hardware = await resolveRequestHardwareProfile(req.query as Record<string, unknown>);
    const diskModels = scanLocalAiModels([cfg.ui.models_download_dir]).map((m) => ({
      ...m,
      fit: assessModelHardwareFit({
        modelName: m.name,
        quantization: m.quantization,
        fileSizeBytes: m.size_bytes,
        contextWindow: cfg.providers.context_window,
        hardware,
      }),
    }));
    const provStatus = await router.getProvidersStatus();
    res.json({
      hardware,
      disk_models: diskModels,
      scanned_dirs: [
        MODELS_DIR,
        "~/models",
        "~/.lmstudio/models",
        "~/.cache/huggingface/hub",
        "~/.ollama/models/manifests",
      ],
      live_backends: {
        bionic: provStatus.bionic,
        lm_studio: provStatus.lm_studio,
      },
    });
  });

  app.get("/api/models/auto-scan", (_req, res) => {
    const cfg = storage.getConfig();
    const diskModels = scanLocalAiModels([cfg.ui.models_download_dir]);
    const instructionRes = generateJarvisInstructionFile(cfg.ui.models_download_dir);
    res.json({
      success: true,
      count: diskModels.length,
      models: diskModels,
      instruction_file: instructionRes.path,
      message: "Model auto-scan completed and instructions manifest generated.",
    });
  });

  app.post("/api/os/action", async (req, res) => {
    const { action = "" } = req.body || {};
    const result = await executeAdvancedOsAction(String(action));
    res.json(result);
  });

  app.get("/api/models/hub-search", async (req, res) => {
    const cfg = storage.getConfig();
    const rawQ = String(req.query.q || "").trim();
    const isDefaultBrowse = !rawQ || rawQ.toLowerCase() === "all" || rawQ.toLowerCase() === "instruct gguf";
    const taskFilter = String(req.query.task || "all").toLowerCase();
    const quantFilter = String(req.query.quant || "Q4_K_M").toUpperCase();
    const paramsMax = Number.parseFloat(String(req.query.paramsMax || "0")) || 0;
    const fitOnly = String(req.query.fitOnly || "false") === "true";

    const hardware = await resolveRequestHardwareProfile(req.query as Record<string, unknown>);

    type RawHfModel = {
      id?: string;
      author?: string;
      downloads?: number;
      likes?: number;
      tags?: string[];
      lastModified?: string;
      siblings?: Array<{ rfilename?: string; size?: number }>;
      title?: string;
      description?: string;
      highlights?: string[];
      parameters?: string;
      architecture?: string;
      formats?: Array<"GGUF" | "MLX" | "Safetensors">;
      capabilities?: { vision?: boolean; tools?: boolean; reasoning?: boolean };
      staff_pick?: boolean;
      recommended_quick_chat?: boolean;
      updated_ago?: string;
      params_b?: number;
      default_gguf_files?: Array<{ filename: string; quantization: string; size_bytes?: number }>;
    };

    const buildEntries = (rawList: RawHfModel[]): HubModelEntry[] => {
      return rawList
        .map((m) => {
          const id = String(m.id || "");
          const short = id.split("/").pop() || "model";
          const author = String(m.author || id.split("/")[0] || "");
          const tags = Array.isArray(m.tags) ? m.tags.slice(0, 8) : [];
          const task = inferTaskFromModel(id, tags);
          const paramsB = m.params_b ?? inferParamsBillionsFromName(id);
          const seedMatch = CURATED_HUB_SEED.find((c) => c.id.toLowerCase() === id.toLowerCase());

          // Extract genuine .gguf files from live Hugging Face siblings when available
          const liveGgufs = Array.isArray(m.siblings)
            ? m.siblings
                .filter((s) => s.rfilename && s.rfilename.toLowerCase().endsWith(".gguf") && !/mmproj|-0000\d-of-/i.test(s.rfilename))
                .slice(0, 8)
                .map((s) => {
                  const filename = String(s.rfilename);
                  const quant = inferQuantFromName(filename);
                  return {
                    filename,
                    download_url: `https://huggingface.co/${id}/resolve/main/${filename}`,
                    quantization: quant,
                    format: "GGUF" as const,
                    size_bytes: s.size,
                    size_label: formatBytesLabel(s.size),
                    fit: assessModelHardwareFit({
                      modelName: id,
                      paramsB,
                      quantization: quant,
                      fileSizeBytes: s.size,
                      contextWindow: cfg.providers.context_window,
                      hardware,
                    }),
                  };
                })
            : [];

          const fallbackGgufs = (m.default_gguf_files || seedMatch?.default_gguf_files || []).map((f) => ({
            filename: f.filename,
            download_url: `https://huggingface.co/${id}/resolve/main/${f.filename}`,
            quantization: f.quantization,
            format: "GGUF" as const,
            size_bytes: f.size_bytes,
            size_label: formatBytesLabel(f.size_bytes),
            fit: assessModelHardwareFit({
              modelName: id,
              paramsB,
              quantization: f.quantization,
              fileSizeBytes: f.size_bytes,
              contextWindow: cfg.providers.context_window,
              hardware,
            }),
          }));

          const ggufFiles = liveGgufs.length > 0 ? liveGgufs : fallbackGgufs;
          const preferredFile =
            ggufFiles.find((f) => f.quantization === quantFilter) ||
            ggufFiles.find((f) => /Q4_K_M/i.test(f.quantization)) ||
            ggufFiles[0];

          const selectedQuant = preferredFile?.quantization || inferQuantFromName(id);
          const fit =
            preferredFile?.fit ||
            assessModelHardwareFit({
              modelName: id,
              paramsB,
              quantization: selectedQuant,
              contextWindow: cfg.providers.context_window,
              hardware,
            });

          const compatScore =
            fit.tier === "full_gpu" ? 100 : fit.tier === "partial_gpu" ? 80 : fit.tier === "cpu_ram" ? 60 : 10;
          const compatible = fit.tier !== "too_heavy";
          const hasVision =
            m.capabilities?.vision ?? (tags.some((t) => /vision|image-text|multimodal|vl/i.test(t)) || task === "vision");
          const hasReasoning =
            m.capabilities?.reasoning ?? (tags.some((t) => /reason|r1|think|moe/i.test(t)) || task === "reasoning");
          const hasTools = m.capabilities?.tools ?? !tags.includes("base_model");
          const archTag = tags.find((t) => /^(qwen|llama|gemma|mistral|deepseek|phi|moe)/i.test(t));

          return {
            id,
            title: m.title || seedMatch?.title || short.replace(/-GGUF$/i, "").replace(/-/g, " "),
            author,
            avatar_url: resolveModelAvatarUrl(author, id, tags),
            downloads: Number(m.downloads || 0),
            likes: Number(m.likes || 0),
            tags,
            task,
            params_b: paramsB,
            parameters: m.parameters || seedMatch?.parameters || `${paramsB}B`,
            quantization: selectedQuant,
            architecture: m.architecture || seedMatch?.architecture || archTag || "transformer",
            formats: m.formats || ["GGUF"],
            capabilities: { vision: hasVision, tools: hasTools, reasoning: hasReasoning },
            description:
              m.description ||
              seedMatch?.description ||
              `Live Hugging Face GGUF repository ${id} (${paramsB}B parameters, ${ggufFiles.length || 1} GGUF weights available for local llama.cpp / LM Studio execution).`,
            highlights:
              m.highlights ||
              seedMatch?.highlights || [
                `Real Hugging Face Hub Weights: ${ggufFiles.length > 0 ? `${ggufFiles.length} verified .gguf files ready to stream` : "Inspect repo files directly on Hugging Face"}.`,
                `System Hardware Fit: ${fit.badge} — ${fit.summary}`,
              ],
            staff_pick: m.staff_pick ?? seedMatch?.staff_pick ?? Number(m.likes || 0) > 400,
            recommended_quick_chat: m.recommended_quick_chat ?? seedMatch?.recommended_quick_chat ?? (compatible && paramsB <= 14),
            updated_ago: m.updated_ago || formatRelativeAgo(m.lastModified),
            compatible,
            compatibility_score: compatScore,
            fit,
            gguf_files: ggufFiles,
          };
        })
        .filter((entry) => (taskFilter === "all" ? true : entry.task === taskFilter))
        .filter((entry) => (paramsMax > 0 ? entry.params_b <= paramsMax : true))
        .filter((entry) => (fitOnly ? entry.compatible : true))
        .sort((a, b) => {
          // Put system-compatible real GGUF models first, favoring models with real gguf files & quick chat fit
          const scoreA = (a.compatibility_score || 0) + ((a.gguf_files?.length || 0) > 0 ? 15 : 0) + (a.recommended_quick_chat ? 8 : 0);
          const scoreB = (b.compatibility_score || 0) + ((b.gguf_files?.length || 0) > 0 ? 15 : 0) + (b.recommended_quick_chat ? 8 : 0);
          if (scoreB !== scoreA) return scoreB - scoreA;
          return (b.downloads || 0) - (a.downloads || 0);
        });
    };

    try {
      const apiUrl = new URL("https://huggingface.co/api/models");
      apiUrl.searchParams.set("filter", "gguf");
      apiUrl.searchParams.set("sort", "downloads");
      apiUrl.searchParams.set("direction", "-1");
      apiUrl.searchParams.set("limit", "24");
      apiUrl.searchParams.set("full", "true");
      if (!isDefaultBrowse) {
        apiUrl.searchParams.set("search", rawQ);
      }

      const resp = await fetch(apiUrl.toString(), {
        headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
        signal: AbortSignal.timeout(5500),
      });
      if (!resp.ok) {
        throw new Error(`Hugging Face API HTTP ${resp.status}`);
      }
      const raw = (await resp.json()) as RawHfModel[];
      // Merge verified curated seeds on default browse and keep non-audio text/vision/coding LLMs
      const llmOnlyLive = (raw || []).filter((r) => {
        if (!r.id) return false;
        if (!isDefaultBrowse) return true;
        const hay = `${r.id} ${(r.tags || []).join(" ")}`.toLowerCase();
        return !/audio\.cpp|text-to-speech|automatic-speech-recognition|kokoro|whisper/i.test(hay);
      });
      const combinedRaw: RawHfModel[] = isDefaultBrowse
        ? [
            ...CURATED_HUB_SEED,
            ...llmOnlyLive.filter(
              (r) => !CURATED_HUB_SEED.some((c) => c.id.toLowerCase() === String(r.id).toLowerCase())
            ),
          ]
        : llmOnlyLive;
      const models = buildEntries(combinedRaw);
      const recommendedQuickId =
        hardware.system_ram_gb >= 12 || hardware.gpu_vram_gb >= 6
          ? models.find((m) => m.id === "Qwen/Qwen2.5-7B-Instruct-GGUF")?.id || models[0]?.id || "Qwen/Qwen2.5-7B-Instruct-GGUF"
          : models.find((m) => m.id === "bartowski/Llama-3.2-3B-Instruct-GGUF")?.id || models[0]?.id || "bartowski/Llama-3.2-3B-Instruct-GGUF";
      res.json({
        query: rawQ || "top-compatible",
        online: true,
        hardware,
        recommended_quick_id: recommendedQuickId,
        active_local_model: cfg.providers.active_local_model || recommendedQuickId,
        models,
      });
    } catch (err) {
      const qLower = rawQ.toLowerCase();
      const filteredCurated = isDefaultBrowse
        ? CURATED_HUB_SEED
        : CURATED_HUB_SEED.filter(
            (c) =>
              c.id.toLowerCase().includes(qLower) ||
              c.title.toLowerCase().includes(qLower) ||
              c.tags.some((t) => t.toLowerCase().includes(qLower))
          );
      const fallbackModels = buildEntries(filteredCurated.length > 0 ? filteredCurated : CURATED_HUB_SEED);
      const recommendedQuickId =
        hardware.system_ram_gb >= 12 || hardware.gpu_vram_gb >= 6
          ? "Qwen/Qwen2.5-7B-Instruct-GGUF"
          : "bartowski/Llama-3.2-3B-Instruct-GGUF";
      res.json({
        query: rawQ || "top-compatible",
        online: false,
        hardware,
        recommended_quick_id: recommendedQuickId,
        active_local_model: cfg.providers.active_local_model || recommendedQuickId,
        error: String(err),
        models: fallbackModels,
      });
    }
  });

  app.get("/api/models/hub-detail", async (req, res) => {
    const id = String(req.query.id || "").trim();
    if (!id || !id.includes("/")) {
      res.status(400).json({ error: "Valid Hugging Face model id (owner/repo) is required." });
      return;
    }
    const cfg = storage.getConfig();
    const hardware = await resolveRequestHardwareProfile(req.query as Record<string, unknown>);
    const author = id.split("/")[0] || "";
    const paramsB = inferParamsBillionsFromName(id);

    try {
      const [detailResp, readmeResp] = await Promise.all([
        fetch(`https://huggingface.co/api/models/${id}?blobs=true`, {
          headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
          signal: AbortSignal.timeout(4500),
        }),
        fetch(`https://huggingface.co/${id}/raw/main/README.md`, {
          headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
          signal: AbortSignal.timeout(3000),
        }).catch(() => null),
      ]);

      if (!detailResp.ok) {
        throw new Error(`Hugging Face detail HTTP ${detailResp.status}`);
      }
      const detail = (await detailResp.json()) as {
        id: string;
        author?: string;
        downloads?: number;
        likes?: number;
        tags?: string[];
        lastModified?: string;
        siblings?: Array<{ rfilename?: string; size?: number; lfs?: { size?: number } }>;
      };

      const ggufFiles = (detail.siblings || [])
        .filter((s) => s.rfilename && s.rfilename.toLowerCase().endsWith(".gguf") && !/mmproj|-0000\d-of-/i.test(s.rfilename))
        .map((s) => {
          const filename = String(s.rfilename);
          const sizeBytes = Number(s.size || s.lfs?.size || 0) || undefined;
          const quant = inferQuantFromName(filename);
          return {
            filename,
            download_url: `https://huggingface.co/${id}/resolve/main/${filename}`,
            quantization: quant,
            format: "GGUF" as const,
            size_bytes: sizeBytes,
            size_label: formatBytesLabel(sizeBytes),
            fit: assessModelHardwareFit({
              modelName: id,
              paramsB,
              quantization: quant,
              fileSizeBytes: sizeBytes,
              contextWindow: cfg.providers.context_window,
              hardware,
            }),
          };
        })
        .sort((a, b) => (a.size_bytes || 0) - (b.size_bytes || 0));

      let readmeExcerpt = "";
      if (readmeResp && readmeResp.ok) {
        const rawMd = await readmeResp.text();
        // Strip YAML frontmatter and tidy whitespace
        const stripped = rawMd.replace(/^---[\s\S]*?---\s*/, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").trim();
        readmeExcerpt = stripped.slice(0, 1200);
      }

      res.json({
        online: true,
        id: detail.id || id,
        author: detail.author || author,
        avatar_url: resolveModelAvatarUrl(detail.author || author, detail.id || id, detail.tags || []),
        downloads: detail.downloads,
        likes: detail.likes,
        updated_ago: formatRelativeAgo(detail.lastModified),
        gguf_files: ggufFiles,
        readme_excerpt: readmeExcerpt,
        hardware,
      });
    } catch (err) {
      res.json({
        online: false,
        id,
        author,
        error: String(err),
        gguf_files: [],
        readme_excerpt: "",
        hardware,
      });
    }
  });

  app.get("/api/models/avatar", async (req, res) => {
    const author = String(req.query.author || "").trim();
    const modelId = String(req.query.model || "").trim();
    const sendMonogram = () => {
      const svg = renderModelMonogramSvg(author, modelId);
      res.setHeader("Content-Type", "image/svg+xml");
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(svg);
    };
    if (!author && !modelId) {
      sendMonogram();
      return;
    }

    // 1. Pre-cached local official model/org emblem in public/assets/models/
    const official = resolveOfficialModelAvatarFile(author, modelId);
    if (official) {
      const localPath = path.join(publicModelAvatarsDir, official.file);
      if (fs.existsSync(localPath)) {
        const ext = path.extname(official.file).toLowerCase();
        res.setHeader("Content-Type", ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : "image/png");
        res.setHeader("Cache-Control", "public, max-age=604800");
        res.sendFile(localPath);
        return;
      }
    }

    const cacheKey = `${author.toLowerCase()}::${modelId.toLowerCase()}`;
    const cached = hfAvatarBinaryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 3600_000) {
      res.setHeader("Content-Type", cached.contentType);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(cached.buf);
      return;
    }

    // 2. Persistent disk cache under .jarvis-data/model-avatars/
    const safeDiskSlug = (author || modelId).replace(/[^a-zA-Z0-9._-]/g, "_").toLowerCase().slice(0, 64);
    if (safeDiskSlug) {
      for (const ext of [".png", ".jpg", ".webp"] as const) {
        const diskFile = path.join(AVATAR_DISK_CACHE_DIR, `${safeDiskSlug}${ext}`);
        if (fs.existsSync(diskFile)) {
          const ct = ext === ".jpg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
          const diskBuf = fs.readFileSync(diskFile);
          hfAvatarBinaryCache.set(cacheKey, { buf: diskBuf, contentType: ct, ts: Date.now() });
          res.setHeader("Content-Type", ct);
          res.setHeader("Cache-Control", "public, max-age=86400");
          res.send(diskBuf);
          return;
        }
      }
    }

    try {
      const targetUrl = await resolveHfAvatarUrl(author, modelId);
      if (!targetUrl) {
        sendMonogram();
        return;
      }
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== "https:") {
        sendMonogram();
        return;
      }
      const imgResp = await fetch(parsed.toString(), {
        headers: { "User-Agent": "JARVIS-Model-Explorer/1.0" },
        redirect: "follow",
        signal: AbortSignal.timeout(4500),
      });
      if (!imgResp.ok) {
        sendMonogram();
        return;
      }
      const contentType = String(imgResp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (!contentType.startsWith("image/")) {
        sendMonogram();
        return;
      }
      const arrBuf = await imgResp.arrayBuffer();
      if (arrBuf.byteLength === 0 || arrBuf.byteLength > 2 * 1024 * 1024) {
        sendMonogram();
        return;
      }
      const buf = Buffer.from(arrBuf);
      hfAvatarBinaryCache.set(cacheKey, { buf, contentType, ts: Date.now() });
      if (safeDiskSlug) {
        try {
          fs.mkdirSync(AVATAR_DISK_CACHE_DIR, { recursive: true });
          const ext = contentType.includes("jpeg") ? ".jpg" : contentType.includes("webp") ? ".webp" : ".png";
          fs.writeFileSync(path.join(AVATAR_DISK_CACHE_DIR, `${safeDiskSlug}${ext}`), buf);
        } catch {
          // ignore disk cache write failure
        }
      }
      res.setHeader("Content-Type", contentType);
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.send(buf);
    } catch {
      sendMonogram();
    }
  });

  app.get("/api/models/downloads", (_req, res) => {
    const localFiles = fs.existsSync(MODELS_DIR)
      ? fs.readdirSync(MODELS_DIR).map((f) => {
          const st = fs.statSync(path.join(MODELS_DIR, f));
          return { filename: f, size_bytes: st.size, path: path.join(MODELS_DIR, f) };
        })
      : [];
    res.json({ jobs: Array.from(downloadJobs.values()), local_models: localFiles, models_dir: MODELS_DIR });
  });

  app.post("/api/models/download", async (req, res) => {
    const { url = "", filename = "" } = (req.body || {}) as { url?: string; filename?: string };
    try {
      const validUrl = validateModelDownloadUrl(url);
      const safeName = (filename || path.basename(validUrl.pathname) || "model.gguf").replace(
        /[^a-zA-Z0-9._-]/g,
        "_"
      );
      const dest = path.join(MODELS_DIR, safeName);
      const job: ModelDownloadJob = {
        id: crypto.randomUUID(),
        filename: safeName,
        url: validUrl.toString(),
        destination: dest,
        status: "downloading",
        progress_pct: 0,
        bytes_downloaded: 0,
        total_bytes: 0,
        verified: false,
      };
      downloadJobs.set(job.id, job);
      res.json({ job });
      void startOrResumeDownload(job, false);
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });

  app.post("/api/models/download/:id/pause", (req, res) => {
    const job = downloadJobs.get(req.params.id);
    if (!job) {
      res.status(404).json({ error: "Download job not found." });
      return;
    }
    const ctrl = downloadAborts.get(job.id);
    if (ctrl) ctrl.abort();
    job.status = "paused";
    res.json({ job });
  });

  app.post("/api/models/activate", (req, res) => {
    const modelName = String(req.body?.model || "").trim();
    if (!modelName) {
      res.status(400).json({ error: "model name is required." });
      return;
    }
    const cur = storage.getConfig();
    const updated = storage.updateConfig({
      providers: {
        ...cur.providers,
        active_local_model: modelName,
        bionic_model: modelName,
        lm_studio_model: modelName,
      },
    });
    router.invalidateStatusCache();
    res.json({ activated: true, active_local_model: modelName, config: updated });
  });

  app.post("/api/models/download/:id/resume", (req, res) => {
    const job = downloadJobs.get(req.params.id);
    if (!job) {
      res.status(404).json({ error: "Download job not found." });
      return;
    }
    if (job.status === "paused" || job.status === "error") {
      void startOrResumeDownload(job, true);
    }
    res.json({ job });
  });

  // 3D Model Reader (.blend, .glb, .gltf, .obj, .stl, .fbx, .ply), Connected Folder & Native Blender Studio
  app.get("/api/models3d/folder", (req, res) => {
    const cfg = storage.getConfig();
    const requested = typeof req.query.path === "string" ? req.query.path : cfg.ui.connected_folder;
    try {
      const scan = scanConnectedFolder(requested);
      res.json(scan);
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });

  app.put("/api/models3d/folder", (req, res) => {
    const rawPath = String(req.body?.folder || ".").trim();
    try {
      const safe = resolveSafeConnectedFolder(rawPath);
      storage.updateConfig({ ui: { connected_folder: safe } });
      const scan = scanConnectedFolder(safe);
      res.json(scan);
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });

  app.post("/api/models3d/folder/manifest", (req, res) => {
    const { folderName = "browser://Connected Folder", files = [] } = req.body || {};
    const result = saveClientConnectedFolderManifest({ folderName, files });
    res.json(result);
  });

  app.get("/api/models3d/file", (req, res) => {
    const cfg = storage.getConfig();
    const rel = String(req.query.rel || "");
    if (!rel) {
      res.status(400).json({ error: "rel query param required" });
      return;
    }
    try {
      let full: string;
      if (rel.startsWith(".jarvis-data/models3d/")) {
        full = resolveSafeConnectedFile(MODELS_3D_DIR, rel.replace(".jarvis-data/models3d/", ""));
      } else {
        const root = resolveSafeConnectedFolder(cfg.ui.connected_folder);
        full = resolveSafeConnectedFile(root, rel);
      }
      if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
        res.status(404).json({ error: "File not found." });
        return;
      }
      res.sendFile(full);
    } catch (err) {
      res.status(403).json({ error: String(err) });
    }
  });

  app.post("/api/models3d/blend-inspect", (req, res) => {
    const cfg = storage.getConfig();
    const rel = String(req.body?.rel || "");
    try {
      const root = resolveSafeConnectedFolder(cfg.ui.connected_folder);
      const full = resolveSafeConnectedFile(root, rel);
      const fd = fs.openSync(full, "r");
      const size = fs.statSync(full).size;
      const buf = Buffer.alloc(Math.min(size, 131072));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      res.json({ info: parseBlendHeaderAndBlocks(new Uint8Array(buf)), path: full, size_bytes: size });
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });

  app.post("/api/models3d/blender-create", async (req, res) => {
    const { name = "jarvis_mesh", parts = [] } = (req.body || {}) as {
      name?: string;
      parts?: Array<{
        name: string;
        shape: string;
        dimensions: [number, number, number];
        position: [number, number, number];
        rotation: [number, number, number];
        color: string;
      }>;
    };
    const out = await generateBlenderAssetOnDisk({ name, parts });
    res.json(out);
  });

  app.get("/api/models3d/studio", (_req, res) => {
    res.json({ scene: getStudioScene() });
  });

  app.put("/api/models3d/studio", (req, res) => {
    const scene = saveStudioScene((req.body || {}) as Record<string, unknown>);
    res.json({ scene });
  });

  app.post("/api/models3d/studio/modify", (req, res) => {
    const out = modifyStudioScene((req.body || { action: "clear_all" }) as Parameters<typeof modifyStudioScene>[0]);
    res.json(out);
  });

  app.delete("/api/models3d/studio", (_req, res) => {
    res.json({ scene: clearStudioScene(), cleared: true });
  });

  app.delete("/api/models3d/files/:name", (req, res) => {
    const out = deleteStudioAssetFile(req.params.name || "");
    res.json(out);
  });

  app.post(
    "/api/models3d/upload",
    express.raw({ type: "application/octet-stream", limit: "50mb" }),
    async (req, res) => {
      try {
        let filename = "";
        let buffer: Buffer | null = null;
        if (Buffer.isBuffer(req.body)) {
          filename = String(req.headers["x-filename"] || req.query.name || "model.glb");
          buffer = req.body;
        } else if (req.body && typeof req.body === "object" && typeof req.body.dataBase64 === "string") {
          filename = String(req.body.name || "model.glb");
          const clean = String(req.body.dataBase64).replace(/^data:[^;]+;base64,/, "");
          buffer = Buffer.from(clean, "base64");
        }
        if (!buffer || !filename) {
          res.status(400).json({ error: "Provide raw binary body with x-filename header or JSON { name, dataBase64 }." });
          return;
        }
        const saved = await saveUploaded3DAsset(filename, buffer);
        res.json(saved);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  );

  app.post("/api/models3d/convert-blend", async (req, res) => {
    const cfg = storage.getConfig();
    const rel = String(req.body?.rel || "");
    if (!rel) {
      res.status(400).json({ error: "rel path required" });
      return;
    }
    try {
      let full: string;
      if (rel.startsWith(".jarvis-data/models3d/")) {
        full = resolveSafeConnectedFile(MODELS_3D_DIR, rel.replace(".jarvis-data/models3d/", ""));
      } else {
        const root = resolveSafeConnectedFolder(cfg.ui.connected_folder);
        full = resolveSafeConnectedFile(root, rel);
      }
      const fd = fs.openSync(full, "r");
      const size = fs.statSync(full).size;
      const buf = Buffer.alloc(Math.min(size, 524288));
      fs.readSync(fd, buf, 0, buf.length, 0);
      fs.closeSync(fd);
      const blendInfo = parseBlendHeaderAndBlocks(new Uint8Array(buf));
      const conv = await convertBlendToGlbIfAvailable(full);
      res.json({
        blend_info: blendInfo,
        ...conv,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // OS Assistant Suite: Live App Watcher, Notifications Auto-Responder, Multi-Platform Social Responder, Deps, Games & Google Translate
  app.get("/api/health", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json({
      status: "ok",
      service: "jarvis-mark-lvi",
      timestamp: new Date().toISOString(),
      uptime_sec: Math.round(process.uptime()),
    });
  });

  app.get("/api/apps/events", (_req, res) => {
    res.json(pollAppLifecycle());
  });

  app.get("/api/notifications", (_req, res) => {
    res.json(getNotificationsState());
  });

  app.put("/api/notifications/config", (req, res) => {
    res.json({ config: updateAutoResponderConfig(req.body || {}) });
  });

  app.post("/api/notifications/push", (req, res) => {
    const item = pushIncomingNotification(req.body || {});
    res.json({ notification: item, state: getNotificationsState() });
  });

  app.get("/api/social/config", (_req, res) => {
    res.json({ config: storage.getSocialResponderConfig() });
  });

  app.put("/api/social/config", (req, res) => {
    const patch = (req.body || {}) as Record<string, unknown>;
    const updated = storage.updateConfig({ social_responder: patch });
    res.json({ config: updated.social_responder });
  });

  app.post("/api/social/connect", (req, res) => {
    const {
      platform = "",
      account_handle = "",
      auth_method = "webhook",
      token = "",
    } = (req.body || {}) as {
      platform?: string;
      account_handle?: string;
      auth_method?: "webhook" | "token" | "bridge";
      token?: string;
    };
    const key = String(platform).trim().toLowerCase();
    const cleanHandle = String(account_handle).trim();
    if (!key || !cleanHandle) {
      res.status(400).json({ error: "Platform and account handle are required." });
      return;
    }

    const cleanToken = String(token || "").trim();
    const method: "webhook" | "token" | "bridge" =
      auth_method === "token" || auth_method === "bridge" ? auth_method : "webhook";

    if (method !== "bridge" && !cleanToken) {
      // Allow keeping existing credential if already configured unless switching to token/webhook fresh
      let existingHasSecret = false;
      try {
        if (fs.existsSync(SOCIAL_SECRETS_FILE)) {
          const secrets = JSON.parse(fs.readFileSync(SOCIAL_SECRETS_FILE, "utf8")) as Record<string, string>;
          existingHasSecret = Boolean(secrets[key]);
        }
      } catch {
        existingHasSecret = false;
      }
      if (!existingHasSecret) {
        res.status(400).json({
          error: "Provide a webhook/API token for this platform, or choose Local Companion Bridge mode.",
        });
        return;
      }
    }

    if (cleanToken) {
      try {
        const secrets: Record<string, string> = fs.existsSync(SOCIAL_SECRETS_FILE)
          ? (JSON.parse(fs.readFileSync(SOCIAL_SECRETS_FILE, "utf8")) as Record<string, string>)
          : {};
        secrets[key] = encryptVaultBlob(cleanToken);
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(SOCIAL_SECRETS_FILE, JSON.stringify(secrets, null, 2), { mode: 0o600 });
      } catch (err) {
        res.status(500).json({ error: `Failed to store credential securely: ${String(err)}` });
        return;
      }
    }

    const currentChan = storage.getSocialResponderConfig().channels[key as keyof ReturnType<typeof storage.getSocialResponderConfig>["channels"]];
    const updated = storage.updateConfig({
      social_responder: {
        channels: {
          [key]: {
            ...(currentChan || {
              enabled: true,
              auto_reply: true,
              rule: "Respond concisely and clearly.",
              tone_override: "default",
            }),
            enabled: true,
            auto_reply: true,
            connected: true,
            account_handle: cleanHandle,
            connected_handle: cleanHandle,
            auth_method: method,
            credential_configured: Boolean(cleanToken || method === "bridge" || currentChan?.credential_configured),
          },
        },
      },
    });
    res.json({ ok: true, config: updated.social_responder });
  });

  app.post("/api/social/disconnect", (req, res) => {
    const key = String(req.body?.platform || "").trim().toLowerCase();
    if (!key) {
      res.status(400).json({ error: "Platform is required." });
      return;
    }
    try {
      if (fs.existsSync(SOCIAL_SECRETS_FILE)) {
        const secrets = JSON.parse(fs.readFileSync(SOCIAL_SECRETS_FILE, "utf8")) as Record<string, string>;
        delete secrets[key];
        fs.writeFileSync(SOCIAL_SECRETS_FILE, JSON.stringify(secrets, null, 2), { mode: 0o600 });
      }
    } catch {
      // ignore secret cleanup error
    }
    const currentChan = storage.getSocialResponderConfig().channels[key as keyof ReturnType<typeof storage.getSocialResponderConfig>["channels"]];
    const updated = storage.updateConfig({
      social_responder: {
        channels: {
          [key]: {
            ...(currentChan || {
              enabled: false,
              auto_reply: false,
              rule: "",
              tone_override: "default",
            }),
            connected: false,
            account_handle: "",
            connected_handle: "Not Connected",
            credential_configured: false,
          },
        },
      },
    });
    res.json({ ok: true, config: updated.social_responder });
  });

  app.get("/api/social/messages", (req, res) => {
    const platform = String(req.query.platform || "");
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 60)));
    res.json({
      config: storage.getSocialResponderConfig(),
      messages: storage.listSocialMessages(platform, limit),
    });
  });

  app.delete("/api/social/messages", (_req, res) => {
    storage.clearSocialMessages();
    res.json({ cleared: true });
  });

  app.post("/api/social/incoming", async (req, res) => {
    const record = await processIncomingSocialMessage(storage, req.body || {});
    res.json({
      record,
      messages: storage.listSocialMessages("", 40),
    });
  });

  app.post("/api/social/webhook/:platform", async (req, res) => {
    const record = await processIncomingSocialMessage(storage, {
      ...(req.body || {}),
      platform: req.params.platform,
    });
    res.json({
      ok: true,
      platform: record.platform,
      reply_text: record.reply_text,
      status: record.status,
      record,
    });
  });

  app.get("/api/dependencies/status", async (_req, res) => {
    res.json({ dependencies: await probeHostDependencies() });
  });

  app.post("/api/dependencies/install", async (req, res) => {
    const id = String(req.body?.id || "");
    res.json(await triggerDependencyInstall(id));
  });

  app.get("/api/games/profiles", async (req, res) => {
    const hw = await readHardwareFitProfile();
    const presetRaw = String(req.query.preset || "");
    const preset =
      presetRaw === "Competitive Low/High-FPS" ||
      presetRaw === "Balanced Quality" ||
      presetRaw === "Ultra Ray-Tuned"
        ? presetRaw
        : undefined;
    res.json({ hardware: hw, profiles: buildGameOptimizationProfiles(hw, preset) });
  });

  app.post("/api/translate", async (req, res) => {
    const { text = "", target = "ary", source = "auto" } = (req.body || {}) as {
      text?: string;
      target?: "en" | "ary" | "fr" | "ar" | "es";
      source?: string;
    };
    res.json(await translateWithGoogleOrFallback({ text, target, source }));
  });

  // Multimodal Media Studio (Gemini Image + Omni Video Generation with deterministic offline fallbacks)
  let imageGenQuotaBlockedUntil = 0;
  app.post("/api/media/generate-image", async (req, res) => {
    const prompt = String(req.body?.prompt || "Futuristic hologram core schematic").trim();
    const aspectRatio = String(req.body?.aspectRatio || "16:9");
    const ai = getCloudAi();
    if (ai && Date.now() >= imageGenQuotaBlockedUntil) {
      try {
        const response = await ai.models.generateContent({
          model: "gemini-3.1-flash-lite-image",
          contents: prompt,
          config: {
            imageConfig: { aspectRatio },
          },
        });
        const parts = response.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          if (p.inlineData?.data) {
            res.json({
              mode: "gemini_image",
              model: "gemini-3.1-flash-lite-image",
              mimeType: p.inlineData.mimeType || "image/png",
              dataUrl: `data:${p.inlineData.mimeType || "image/png"};base64,${p.inlineData.data}`,
              prompt,
            });
            return;
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
          imageGenQuotaBlockedUntil = Date.now() + 30 * 60_000;
          console.warn("[MediaStudio] Cloud image quota unavailable — using local procedural renderer for 30m.");
        } else {
          console.warn("[MediaStudio] Gemini image fallback:", msg.slice(0, 140));
        }
      }
    }

    const safeLabel = prompt.replace(/[<>&"']/g, "").slice(0, 64);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
      <defs>
        <radialGradient id="g" cx="50%" cy="48%" r="55%">
          <stop offset="0%" stop-color="#00E5FF" stop-opacity="0.45"/>
          <stop offset="65%" stop-color="#031623" stop-opacity="0.96"/>
          <stop offset="100%" stop-color="#02080E" stop-opacity="1"/>
        </radialGradient>
      </defs>
      <rect width="960" height="540" fill="url(#g)"/>
      <g stroke="#00E5FF" stroke-opacity="0.22" fill="none">
        <circle cx="480" cy="260" r="175" stroke-dasharray="6 6"/>
        <circle cx="480" cy="260" r="130"/>
        <circle cx="480" cy="260" r="82" stroke="#38BDF8" stroke-width="2"/>
        <polygon points="480,95 620,175 620,345 480,425 340,345 340,175" stroke-opacity="0.5"/>
        <line x1="120" y1="260" x2="840" y2="260" stroke-opacity="0.14"/>
        <line x1="480" y1="40" x2="480" y2="480" stroke-opacity="0.14"/>
      </g>
      <text x="480" y="266" text-anchor="middle" fill="#E6FCFF" font-family="monospace" font-size="22" letter-spacing="6">JARVIS VISUAL SYNTH</text>
      <text x="480" y="476" text-anchor="middle" fill="#00E5FF" font-family="monospace" font-size="14">${safeLabel}</text>
      <text x="36" y="42" fill="#67E8F9" font-family="monospace" font-size="12">MODE: LOCAL PROCEDURAL RENDERER · ASPECT ${aspectRatio}</text>
    </svg>`;
    res.json({
      mode: "procedural_fallback",
      model: "local-svg-hologram-synth",
      mimeType: "image/svg+xml",
      dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`,
      prompt,
    });
  });

  app.post("/api/media/generate-video", async (req, res) => {
    const prompt = String(req.body?.prompt || "Orbital telemetry core flythrough").trim();
    const aspectRatio = String(req.body?.aspectRatio || "16:9");
    const ai = getCloudAi();
    if (ai) {
      try {
        const interaction = await ai.interactions.create({
          model: "gemini-omni-1.2-flash",
          input: prompt,
          background: false,
          store: false,
          stream: false,
          response_format: {
            type: "video",
            aspect_ratio: aspectRatio,
            duration: "5s",
            resolution: "720p",
          } as Record<string, unknown>,
        });
        const outputs = (interaction as { outputs?: Array<{ type?: string; data?: string; uri?: string; mime_type?: string }> }).outputs || [];
        const vid = outputs.find((o) => o.type === "video" || o.mime_type?.startsWith("video"));
        if (vid?.data) {
          res.json({
            mode: "gemini_omni_video",
            model: "gemini-omni-1.2-flash",
            mimeType: vid.mime_type || "video/mp4",
            videoDataUrl: `data:${vid.mime_type || "video/mp4"};base64,${vid.data}`,
            prompt,
          });
          return;
        }
      } catch (err) {
        console.warn("[MediaStudio] Gemini video fallback:", err instanceof Error ? err.message : String(err));
      }
    }

    res.json({
      mode: "procedural_fallback",
      model: "local-webm-storyboard-engine",
      prompt,
      aspectRatio,
      message: "Gemini Omni video unavailable or offline; synthesize & export real WebM animation directly via built-in HTML5 Canvas recorder.",
    });
  });

  let sttAuthBlockedUntil = 0;
  const sttModelCooldownUntil = new Map<string, number>();
  const ttsModelCooldownUntil = new Map<string, number>();

  // High-accuracy Server Audio Transcription (Gemini 3.5 Flash Lite + 3.5 Transcribe fallback)
  app.post("/api/audio/transcribe", async (req, res) => {
    const rawInput = String(req.body?.audioBase64 || "").trim();
    const rawAudioBase64 = rawInput.replace(/^data:[^;]+;base64,/i, "");
    const mimeType = String(req.body?.mimeType || "audio/wav").split(";")[0].trim() || "audio/wav";
    const language = String(req.body?.language || "en").trim();
    const manual = Boolean(req.body?.manual);

    if (!rawAudioBase64) {
      res.status(400).json({ error: "No audioBase64 payload provided.", text: "" });
      return;
    }

    const decodedBuf = Buffer.from(rawAudioBase64, "base64");
    if (decodedBuf.length < 240) {
      res.json({ text: "", empty: true, model: "vad-min-length" });
      return;
    }

    const wavRms = mimeType.includes("wav") ? computeWavPcmRms(decodedBuf) : null;
    const minGate = manual ? 0.000003 : 0.000008;
    if (wavRms !== null && wavRms < minGate) {
      res.json({ text: "", empty: true, model: "vad-silence-gate" });
      return;
    }

    let finalMimeType = mimeType;
    let audioBase64 = rawAudioBase64;
    if (wavRms !== null && wavRms < 0.18) {
      audioBase64 = normalizeQuietWavBuffer(decodedBuf).toString("base64");
    } else if (!mimeType.includes("wav")) {
      // Transcode compressed browser MediaRecorder clips (webm/ogg/mp4) to normalized 16kHz mono PCM WAV via ffmpeg
      try {
        const tmpIn = `/tmp/jarvis-stt-${crypto.randomUUID()}.bin`;
        const tmpOut = `/tmp/jarvis-stt-${crypto.randomUUID()}.wav`;
        fs.writeFileSync(tmpIn, decodedBuf);
        execFileSync(
          "ffmpeg",
          ["-y", "-loglevel", "error", "-i", tmpIn, "-ac", "1", "-ar", "16000", "-f", "wav", tmpOut],
          { timeout: 3500 }
        );
        const wavBuf = fs.readFileSync(tmpOut);
        fs.rmSync(tmpIn, { force: true });
        fs.rmSync(tmpOut, { force: true });
        if (wavBuf.length > 64) {
          audioBase64 = normalizeQuietWavBuffer(wavBuf).toString("base64");
          finalMimeType = "audio/wav";
        }
      } catch {
        // Keep original compressed clip if ffmpeg fails
      }
    }

    const ai = getCloudAi();
    const betaAi = getTtsAi();
    const nowMs = Date.now();
    const attempts: Array<{ client: GoogleGenAI; model: string }> = [
      ...(ai && (sttModelCooldownUntil.get("gemini-3.5-flash-lite") ?? 0) <= nowMs
        ? [{ client: ai, model: "gemini-3.5-flash-lite" }]
        : []),
      ...(betaAi && (sttModelCooldownUntil.get("gemini-3.5-transcribe") ?? 0) <= nowMs
        ? [{ client: betaAi, model: "gemini-3.5-transcribe" }]
        : []),
      ...(ai && (sttModelCooldownUntil.get("gemini-4-hydrogen") ?? 0) <= nowMs
        ? [{ client: ai, model: "gemini-4-hydrogen" }]
        : []),
    ];
    const cloudReady = Boolean(attempts.length > 0 && nowMs >= sttAuthBlockedUntil);

    if (!cloudReady) {
      // Attempt local loopback Whisper / Speaches / LocalAI endpoint if user runs one offline
      const cfg = storage.getConfig();
      const rawLocalUrl = (
        (cfg.providers.active_local_backend === "lm_studio"
          ? cfg.providers.lm_studio_base_url
          : cfg.providers.bionic_base_url) || "http://127.0.0.1:8080"
      )
        .trim()
        .replace(/\/+$/, "");
      try {
        const parsed = new URL(rawLocalUrl);
        if (
          (parsed.protocol === "http:" || parsed.protocol === "https:") &&
          (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1")
        ) {
          const ext = finalMimeType.includes("webm") ? "webm" : finalMimeType.includes("ogg") ? "ogg" : "wav";
          const uploadBytes = Buffer.from(audioBase64, "base64");
          const form = new FormData();
          form.append("file", new Blob([uploadBytes], { type: finalMimeType }), `voice.${ext}`);
          form.append("model", "whisper-1");
          form.append("language", language === "ary" ? "ar" : language);
          const localResp = await fetch(`${parsed.origin}/v1/audio/transcriptions`, {
            method: "POST",
            body: form,
            signal: AbortSignal.timeout(2200),
          });
          if (localResp.ok) {
            const localJson = (await localResp.json()) as { text?: string };
            const txt = String(localJson.text || "").trim();
            if (txt) {
              res.json({ text: txt, empty: false, model: "local-whisper-stt" });
              return;
            }
          }
        }
      } catch {
        // Local Whisper server not running; continue to local CLI check
      }
      // Also probe local whisper.cpp / whisper-cli binary if installed on Linux/macOS host
      if (finalMimeType.includes("wav")) {
        try {
          const bin = ["whisper-cli", "main"].find((b) => {
            try {
              execFileSync("which", [b], { stdio: "ignore", timeout: 800 });
              return true;
            } catch {
              return false;
            }
          });
          if (bin) {
            const tmpWav = `/tmp/jarvis-lcli-${crypto.randomUUID()}.wav`;
            fs.writeFileSync(tmpWav, Buffer.from(audioBase64, "base64"));
            const modelPath = [
              path.join(MODELS_DIR, "ggml-base.en.bin"),
              path.join(MODELS_DIR, "ggml-tiny.en.bin"),
            ].find((m) => fs.existsSync(m));
            if (modelPath) {
              const outTxt = execFileSync(bin, ["-m", modelPath, "-f", tmpWav, "-nt", "--no-prints"], {
                encoding: "utf8",
                timeout: 4500,
              }).trim();
              fs.rmSync(tmpWav, { force: true });
              if (outTxt) {
                res.json({ text: outTxt, empty: false, model: "local-whisper-cli" });
                return;
              }
            } else {
              fs.rmSync(tmpWav, { force: true });
            }
          }
        } catch {
          // Ignore local CLI error
        }
      }

      res.json({
        text: "",
        empty: true,
        fallback: "browser_speech",
        model: "browser-speech-required",
      });
      return;
    }

    const langHint =
      language === "ary"
        ? "Moroccan Darija (or French/English mix if spoken)"
        : language === "ar"
        ? "Arabic"
        : language === "fr"
        ? "French"
        : language === "es"
        ? "Spanish"
        : "English";

    let lastError = "";
    let anySucceededModel = "";

    for (let i = 0; i < attempts.length; i++) {
      const { client, model } = attempts[i];
      try {
        const response = await client.models.generateContent({
          model,
          contents: {
            parts: [
              {
                inlineData: {
                  mimeType: finalMimeType,
                  data: audioBase64,
                },
              },
              {
                text: `Transcribe verbatim EVERY spoken word in ${langHint} in exact spoken order. Do not skip, alter, summarize, or invent words. Return ONLY the transcript text with zero timestamps or commentary. If there is only silence or background noise with no speech, respond with [SILENCE].`,
              },
            ],
          },
          config: {
            abortSignal: AbortSignal.timeout(9500),
            ...(model === "gemini-3.5-flash-lite"
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }
              : model.startsWith("gemini-4-")
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : {}),
          },
        });
        anySucceededModel = model;
        const parts = response.candidates?.[0]?.content?.parts as
          | Array<{ text?: string; audioTranscription?: { text?: string } }>
          | undefined;
        const partText = (parts || [])
          .map((p) => p?.audioTranscription?.text || p?.text || "")
          .filter(Boolean)
          .join(" ")
          .trim();
        let transcript = partText || (!parts?.length ? String(response.text ?? "").trim() : "");
        transcript = transcript
          .replace(/[[<]\s*(?:silence|inaudible|blank_audio|no speech|noise|music|applause|laughter)\s*[\]>]/gi, "")
          .trim();
        if (/^(?:\[?\d{1,2}:\d{2}(?:\s*[-–]\s*\d{1,2}:\d{2})?\]?|silence|inaudible|blank_audio|no speech|noise|music)\.?$/i.test(transcript)) {
          transcript = "";
        }
        if (!transcript && i + 1 < attempts.length) {
          continue;
        }
        res.json({
          text: transcript,
          empty: transcript.length === 0,
          ...(transcript.length === 0 ? { fallback: "browser_speech" } : {}),
          model,
        });
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (/(?:permission_denied|api_key_invalid|401|403)/i.test(lastError)) {
          sttAuthBlockedUntil = Date.now() + 180_000;
          break;
        }
        if (/(?:404|not found)/i.test(lastError)) {
          sttModelCooldownUntil.set(model, Date.now() + 3600_000);
          continue;
        }
        if (/(?:429|resource_exhausted|quota)/i.test(lastError)) {
          sttModelCooldownUntil.set(model, Date.now() + 180_000);
          continue;
        }
        if (i + 1 < attempts.length) {
          continue;
        }
      }
    }

    res.json({
      text: "",
      empty: true,
      fallback: "browser_speech",
      ...(anySucceededModel
        ? { model: anySucceededModel }
        : {
            notice: lastError ? "cloud_stt_busy" : "cloud_stt_unavailable",
            model: "browser-speech-required",
          }),
    });
  });

  // Scoped CORS solely for external browser companion extension/userscript summarization & speech output
  app.options(["/api/summarize-text", "/api/audio/tts"], (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.status(204).end();
  });

  // Native JARVIS Voice Output (Human-like Male & Female Voices with Gemini TTS + espeak-ng WAV + browser speech fallback)
  app.post("/api/audio/tts", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const rawText = String(req.body?.text || "").trim();
    const changer = String(req.body?.changer || "normal");
    const requestedVoiceId = String(
      req.body?.voiceId || storage.getConfig().voice.piper_voice_model || "jarvis_british_male"
    ).trim();
    const voiceProfile = resolveVoiceProfile(requestedVoiceId);

    if (!rawText || /^\s*\{\s*"error"\s*:/.test(rawText)) {
      res.status(400).json({ error: "No speakable text provided." });
      return;
    }

    const cleanText = rawText
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/:\s*\{\s*"[^"]+"\s*:[\s\S]*\}$/g, ".")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*[-*•+]\s+/gm, "")
      .replace(/[`*_~|>]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 650);

    if (!cleanText) {
      res.status(400).json({ error: "No speakable text after sanitization." });
      return;
    }

    const synthesizeEspeakWav = (): string | null => {
      try {
        const voiceCode =
          voiceProfile.gender === "female"
            ? voiceProfile.accent.startsWith("British")
              ? "en-gb+f3"
              : "en-us+f3"
            : voiceProfile.accent.startsWith("British")
            ? "en-gb+m3"
            : "en-us+m3";
        const pitchVal =
          changer === "deep_jarvis"
            ? "36"
            : changer === "high_pitch"
            ? "66"
            : voiceProfile.gender === "female"
            ? "58"
            : "44";
        const speedVal = changer === "deep_jarvis" ? "155" : "168";
        const wavBuf = execFileSync(
          "espeak-ng",
          ["-v", voiceCode, "-p", pitchVal, "-s", speedVal, "--stdout", cleanText],
          { timeout: 6000, maxBuffer: 8 * 1024 * 1024 }
        );
        if (wavBuf && wavBuf.length > 44 && wavBuf.subarray(0, 4).toString("ascii") === "RIFF") {
          return wavBuf.toString("base64");
        }
      } catch {
        // espeak-ng not installed or failed
      }
      return null;
    };

    const tts = getTtsAi();
    if (!tts) {
      const localWavB64 = synthesizeEspeakWav();
      if (localWavB64) {
        res.json({
          audioDataUrl: `data:audio/wav;base64,${localWavB64}`,
          mimeType: "audio/wav",
          model: "espeak-ng-local",
          voiceId: voiceProfile.id,
          gender: voiceProfile.gender,
        });
        return;
      }
      res.json({
        fallback: "browser_speech",
        voiceId: voiceProfile.id,
        gender: voiceProfile.gender,
        model: "browser-speech-synthesis",
      });
      return;
    }

    const voiceName =
      changer === "cyber_synth"
        ? "Fenrir"
        : changer === "comms_radio"
        ? "Puck"
        : changer === "high_pitch"
        ? "Zephyr"
        : changer === "deep_jarvis"
        ? "Orus"
        : voiceProfile.geminiVoice;

    const nowMs = Date.now();
    const allTtsModels = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"];
    const ttsCandidates = allTtsModels.filter((m) => (ttsModelCooldownUntil.get(m) ?? 0) <= nowMs);
    if (!ttsCandidates.length) {
      const localWavB64 = synthesizeEspeakWav();
      if (localWavB64) {
        res.json({
          audioDataUrl: `data:audio/wav;base64,${localWavB64}`,
          mimeType: "audio/wav",
          model: "espeak-ng-local",
          voiceId: voiceProfile.id,
          gender: voiceProfile.gender,
        });
        return;
      }
      res.json({
        fallback: "browser_speech",
        reason: "quota_or_auth",
        voiceId: voiceProfile.id,
        gender: voiceProfile.gender,
        model: "browser-speech-cooldown",
      });
      return;
    }

    let ttsReason = "unavailable";
    for (const ttsModel of ttsCandidates) {
      const attemptTtsCall = async (includeMetadata: boolean) => {
        const part = includeMetadata
          ? ({
              text: cleanText,
              speechMetadata: { style: voiceProfile.stylePrompt },
            } as unknown as { text: string })
          : { text: cleanText };
        const response = await tts.models.generateContent({
          model: ttsModel,
          contents: [{ role: "user", parts: [part] }],
          config: {
            abortSignal: AbortSignal.timeout(15_000),
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            },
          },
        });
        const parts = response.candidates?.[0]?.content?.parts || [];
        return parts.find((p) => Boolean(p?.inlineData?.data))?.inlineData;
      };

      try {
        let inlinePart = await attemptTtsCall(true);
        if (!inlinePart?.data) {
          inlinePart = await attemptTtsCall(false);
        }
        if (inlinePart?.data) {
          const wavB64 = ensurePlayableWavBase64(inlinePart.data, inlinePart.mimeType);
          res.json({
            audioDataUrl: `data:audio/wav;base64,${wavB64}`,
            mimeType: "audio/wav",
            model: ttsModel,
            voiceName,
            voiceId: voiceProfile.id,
            gender: voiceProfile.gender,
          });
          return;
        }
        ttsModelCooldownUntil.set(ttsModel, Date.now() + 10_000);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/400|invalid_argument/i.test(msg)) {
          try {
            const plainPart = await attemptTtsCall(false);
            if (plainPart?.data) {
              const wavB64 = ensurePlayableWavBase64(plainPart.data, plainPart.mimeType);
              res.json({
                audioDataUrl: `data:audio/wav;base64,${wavB64}`,
                mimeType: "audio/wav",
                model: ttsModel,
                voiceName,
                voiceId: voiceProfile.id,
                gender: voiceProfile.gender,
              });
              return;
            }
          } catch {
            // continue to fallback
          }
        }
        if (/(?:permission_denied|api_key_invalid|401|403)/i.test(msg)) {
          for (const m of allTtsModels) ttsModelCooldownUntil.set(m, Date.now() + 180_000);
          ttsReason = "quota_or_auth";
          break;
        }
        if (/(?:429|resource_exhausted|quota|404|not found)/i.test(msg)) {
          ttsModelCooldownUntil.set(ttsModel, Date.now() + 300_000);
          ttsReason = "quota_or_auth";
          continue;
        }
        ttsModelCooldownUntil.set(ttsModel, Date.now() + 8_000);
        ttsReason = "transient_timeout";
      }
    }

    const localWavB64 = synthesizeEspeakWav();
    if (localWavB64) {
      res.json({
        audioDataUrl: `data:audio/wav;base64,${localWavB64}`,
        mimeType: "audio/wav",
        model: "espeak-ng-local",
        voiceId: voiceProfile.id,
        gender: voiceProfile.gender,
      });
      return;
    }

    res.json({
      fallback: "browser_speech",
      reason: ttsReason,
      voiceId: voiceProfile.id,
      gender: voiceProfile.gender,
      model: "browser-speech-synthesis",
    });
  });

  // Browser Text Summarization Helper (scoped CORS enabled for Browser Companion)
  app.post("/api/summarize-text", async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const rawText = String(req.body?.text || "").trim();
    if (!rawText) {
      res.status(400).json({ error: "No text provided for summarization." });
      return;
    }

    const ai = getCloudAi();
    if (ai) {
      try {
        const resp = await ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: `Summarize the following text clearly in plain natural language (3 concise points plus 1 brief takeaway, no clutter):\n\n${rawText.slice(0, 8000)}`,
        });
        const summary = (resp.text || "").trim();
        if (summary) {
          res.json({ summary, model: "gemini-4-hydrogen" });
          return;
        }
      } catch {
        // fall through to local fallback
      }
    }

    const sentences = rawText.split(/(?<=[.!?])\s+/).filter(Boolean);
    const summary = sentences.slice(0, 3).join(" ") || rawText.slice(0, 220);
    res.json({
      summary,
      model: "local-heuristic-summarizer",
    });
  });

  // Browser Companion Downloads (Userscript + Chrome MV3 Extension ZIP + Standalone Mini-Orb Popup)
  app.get("/api/browser-companion/mini-orb", (_req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(`<!doctype html>
<html>
<head><meta charset="utf-8"><title>JARVIS Floating Orb</title>
<style>
  body{margin:0;height:100vh;background:#09090b;color:#f4f4f5;font:12px/1.4 system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:14px;box-sizing:border-box;text-align:center;}
  .orb{width:64px;height:64px;border-radius:9999px;border:2px solid #ffffff;background:#111114;color:#ffffff;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 8px 24px rgba(0,0,0,0.5);}
  .btn{padding:6px 12px;border-radius:8px;border:1px solid rgba(255,255,255,0.22);background:#18181b;color:#f4f4f5;cursor:pointer;font-size:11px;}
  #st{color:#a1a1aa;font-size:11px;min-height:16px;}
</style></head>
<body>
  <button class="orb" id="voice-btn" title="Tap and speak to JARVIS">
    <svg width="32" height="32" viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="15" stroke="currentColor" stroke-width="2" stroke-dasharray="5 3"/><circle cx="20" cy="20" r="9" stroke="currentColor" stroke-width="2"/><circle cx="20" cy="20" r="3.5" fill="currentColor"/></svg>
  </button>
  <div id="st">Tap orb &amp; speak to JARVIS</div>
  <button class="btn" id="open-main">Open Main HUD</button>
  <script>
    const st = document.getElementById("st");
    function speak(t){if(!window.speechSynthesis)return;window.speechSynthesis.cancel();setTimeout(()=>{const u=new SpeechSynthesisUtterance(t);u.volume=1;speechSynthesis.speak(u);},40);}
    document.getElementById("open-main").onclick=()=>{if(window.opener&&!window.opener.closed){window.opener.focus();}else{window.open("/","_blank");}};
    document.getElementById("voice-btn").onclick=()=>{
      const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
      if(!SR){st.textContent="Speech API unavailable here";return;}
      const r=new SR();r.lang="en-US";st.textContent="Listening...";
      r.onresult=async(e)=>{
        const q=(e.results&&e.results[0]&&e.results[0][0]&&e.results[0][0].transcript)||"";
        if(!q.trim())return;
        st.textContent="Asking: "+q;
        const resp=await fetch("/api/summarize-text",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:q})});
        const d=await resp.json();
        const ans=d.summary||"Done.";
        st.textContent=ans.slice(0,90);
        speak(ans);
      };
      r.onerror=()=>{st.textContent="Allow mic access in popup";};
      r.start();
    };
  </script>
</body></html>`);
  });

  app.get("/api/browser-companion/userscript", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="jarvis-browser-companion.user.js"');
    res.send(buildUserscriptSource());
  });

  app.get("/api/browser-companion/chrome-extension.zip", (_req, res) => {
    const zipBuf = buildChromeExtensionZip();
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="jarvis-chrome-companion.zip"');
    res.send(zipBuf);
  });

  // Save or update Cloud API key at runtime (encrypted on disk)
  app.post("/api/config/api-key", (req, res) => {
    const rawKey = String(req.body?.apiKey ?? req.body?.api_key ?? "").trim();
    if (!isValidGeminiApiKey(rawKey)) {
      res.status(400).json({
        error: "Invalid API key format. Provide a valid Gemini API key (at least 24 characters).",
      });
      return;
    }
    process.env.GEMINI_API_KEY = rawKey;
    cachedKey = "";
    cachedCloudAi = null;
    cachedTtsAi = null;
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(
        RUNTIME_API_KEY_FILE,
        JSON.stringify({ encrypted: encryptVaultBlob(rawKey), updated_at: new Date().toISOString() }, null, 2),
        { mode: 0o600 }
      );
    } catch (err) {
      res.status(500).json({ error: `Failed to persist encrypted API key: ${String(err)}` });
      return;
    }
    const currentCfg = storage.getConfig();
    storage.updateConfig({
      providers: {
        ...currentCfg.providers,
        routing_mode:
          currentCfg.providers.routing_mode === "offline_only"
            ? "hybrid_auto"
            : currentCfg.providers.routing_mode,
        simulate_offline: false,
      },
    });
    router.invalidateStatusCache();
    res.json({
      saved: true,
      masked: `${rawKey.slice(0, 6)}...${rawKey.slice(-4)}`,
      routing_mode: storage.getConfig().providers.routing_mode,
    });
  });

  // Remove API Key / Go Fully Offline
  app.post("/api/config/clear-api-key", (_req, res) => {
    delete process.env.GEMINI_API_KEY;
    cachedKey = "";
    cachedCloudAi = null;
    cachedTtsAi = null;
    try {
      if (fs.existsSync(RUNTIME_API_KEY_FILE)) {
        fs.unlinkSync(RUNTIME_API_KEY_FILE);
      }
    } catch {
      // ignore unlink error
    }
    storage.updateConfig({
      providers: {
        ...storage.getConfig().providers,
        routing_mode: "offline_only",
        simulate_offline: true,
      },
    });
    router.invalidateStatusCache();
    res.json({ cleared: true, mode: "offline_only" });
  });

  const BUG_REPORTS_FILE = path.join(DATA_DIR, "bug-reports.json");

  app.get("/api/bugs/reports", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    try {
      const items = fs.existsSync(BUG_REPORTS_FILE)
        ? (JSON.parse(fs.readFileSync(BUG_REPORTS_FILE, "utf8")) as unknown[])
        : [];
      res.json({ reports: items });
    } catch {
      res.json({ reports: [] });
    }
  });

  app.post("/api/bugs/report", (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    const {
      title = "",
      target = "general",
      details = "",
      contact = "",
    } = (req.body || {}) as {
      title?: string;
      target?: string;
      details?: string;
      contact?: string;
    };
    const cleanTitle = String(title).trim();
    const cleanDetails = String(details).trim();
    if (!cleanTitle || !cleanDetails) {
      res.status(400).json({ error: "Please include both a bug summary and details." });
      return;
    }
    const entry = {
      id: `BUG-${Date.now().toString(36).toUpperCase()}`,
      target: String(target || "general").trim().slice(0, 60),
      title: cleanTitle.slice(0, 180),
      details: cleanDetails.slice(0, 4000),
      contact: String(contact || "").trim().slice(0, 120),
      created_at: new Date().toISOString(),
    };
    try {
      const existing: unknown[] = fs.existsSync(BUG_REPORTS_FILE)
        ? (JSON.parse(fs.readFileSync(BUG_REPORTS_FILE, "utf8")) as unknown[])
        : [];
      existing.unshift(entry);
      if (existing.length > 200) existing.length = 200;
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(BUG_REPORTS_FILE, JSON.stringify(existing, null, 2));
      res.json({ ok: true, report: entry });
    } catch (err) {
      res.status(500).json({ error: `Failed to save bug report: ${String(err)}` });
    }
  });

  const sendArtifactDownload = (
    res: express.Response,
    filePath: string,
    downloadName: string,
    contentType: string
  ) => {
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: `Requested package ${downloadName} is not available yet.` });
      return;
    }
    const stat = fs.statSync(filePath);
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", String(stat.size));
    res.setHeader("Content-Disposition", `attachment; filename="${downloadName}"`);
    const stream = fs.createReadStream(filePath);
    stream.on("error", (err) => {
      if (!res.headersSent) {
        res.status(500).json({ error: `Download stream failed: ${String(err)}` });
      } else {
        res.end();
      }
    });
    stream.pipe(res);
  };

  // Linux AppImage Builder & Artifact Download
  app.get("/api/packaging/appimage/info", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json(getAppImageInfo());
  });

  app.post("/api/packaging/appimage/build", (_req, res) => {
    try {
      res.json(buildLinuxAppImage());
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get(["/api/packaging/appimage/download", `/downloads/${APPIMAGE_FILENAME}`], (_req, res) => {
    try {
      if (!fs.existsSync(APPIMAGE_PATH)) {
        buildLinuxAppImage();
      }
      sendArtifactDownload(res, APPIMAGE_PATH, APPIMAGE_FILENAME, "application/octet-stream");
    } catch (err) {
      res.status(500).json({ error: `AppImage download failed: ${String(err)}` });
    }
  });

  // Windows Electron .exe Builder Bundle & Download
  app.get("/api/packaging/windows/info", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json(getWindowsBundleInfo());
  });

  app.post("/api/packaging/windows/build", (_req, res) => {
    try {
      res.json(buildWindowsBundle());
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get(["/api/packaging/windows/download", `/downloads/${WINDOWS_BUNDLE_FILENAME}`], (_req, res) => {
    try {
      if (!fs.existsSync(WINDOWS_BUNDLE_PATH)) {
        buildWindowsBundle();
      }
      sendArtifactDownload(res, WINDOWS_BUNDLE_PATH, WINDOWS_BUNDLE_FILENAME, "application/zip");
    } catch (err) {
      res.status(500).json({ error: `Windows bundle download failed: ${String(err)}` });
    }
  });

  // Android Native Mobile APK Builder & Download
  app.get("/api/packaging/android/info", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json(getAndroidApkInfo());
  });

  app.post("/api/packaging/android/build", (_req, res) => {
    try {
      res.json(buildAndroidApk());
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get(["/api/packaging/android/download", `/downloads/${APK_FILENAME}`], (_req, res) => {
    try {
      if (!fs.existsSync(APK_PATH)) {
        buildAndroidApk();
      }
      sendArtifactDownload(res, APK_PATH, APK_FILENAME, "application/vnd.android.package-archive");
    } catch (err) {
      res.status(500).json({ error: `Android APK download failed: ${String(err)}` });
    }
  });

  const collectSourceZipEntries = (): ZipEntryInput[] => {
    const root = process.cwd();
    const skipNames = new Set([
      "node_modules",
      ".git",
      "dist",
      "dist-linux",
      "dist-windows",
      "dist-android",
      ".jarvis-data",
      ".playwright-cli",
      ".aistudio",
      "__pycache__",
      ".pytest_cache",
      ".env",
      ".env.local",
      "jarvis-source-code.zip",
    ]);
    const entries: ZipEntryInput[] = [];
    const walk = (dir: string, relPrefix: string) => {
      if (!fs.existsSync(dir)) return;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skipNames.has(ent.name) || ent.name.endsWith(".pyc")) continue;
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        if (rel.startsWith("packaging/android/.build") || rel.startsWith("packaging/android/keystore")) {
          continue;
        }
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, rel);
        } else if (ent.isFile()) {
          entries.push({ name: rel, content: fs.readFileSync(full) });
        }
      }
    };
    walk(root, "");
    return entries;
  };

  const sanitizeHttpsGithubUrl = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") return "";
      if (parsed.username || parsed.password) {
        parsed.username = "";
        parsed.password = "";
      }
      return parsed.toString().replace(/\/+$/, "");
    } catch {
      return "";
    }
  };

  const gitRun = (root: string, args: string[], timeout = 15_000): string =>
    execFileSync("git", ["-c", `safe.directory=${root}`, ...args], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      timeout,
    });

  const readGitRepoStatus = () => {
    const root = process.cwd();
    const cfg = storage.getConfig();
    let gitInitialized = false;
    let branch = "main";
    let commitSha = "";
    let originUrl = "";
    try {
      branch = gitRun(root, ["rev-parse", "--abbrev-ref", "HEAD"]).trim() || "main";
      commitSha = gitRun(root, ["rev-parse", "HEAD"]).trim();
      gitInitialized = Boolean(commitSha);
      try {
        const rawOrigin = gitRun(root, ["remote", "get-url", "origin"]).trim();
        originUrl = sanitizeHttpsGithubUrl(rawOrigin.replace(/\.git$/i, ""));
      } catch {
        originUrl = "";
      }
    } catch {
      gitInitialized = false;
    }

    const winInfo = getWindowsBundleInfo();
    const linuxInfo = getAppImageInfo();
    const androidInfo = getAndroidApkInfo();
    const configuredUrl = sanitizeHttpsGithubUrl(cfg.ui.github_repo_url || "");
    return {
      license: "MIT",
      github_repo_url: originUrl || configuredUrl,
      private_visibility: true,
      git_initialized: gitInitialized,
      commit_sha: commitSha,
      branch,
      windows_size_kb: winInfo.exists ? Math.round(winInfo.size_bytes / 1024) : 0,
      linux_size_kb: linuxInfo.exists ? Math.round(linuxInfo.size_bytes / 1024) : 0,
      android_exists: androidInfo.exists,
      android_apk_size_kb: androidInfo.exists ? Math.round(androidInfo.size_bytes / 1024) : 0,
      has_server_token: Boolean(process.env.GITHUB_TOKEN?.trim()),
    };
  };

  app.get("/api/source-zip", (_req, res) => {
    const zipBuf = buildZipBuffer(collectSourceZipEntries());
    try {
      const publicDir = path.resolve(process.cwd(), "public");
      fs.mkdirSync(publicDir, { recursive: true });
      fs.writeFileSync(path.join(publicDir, "jarvis-source-code.zip"), zipBuf);
    } catch {
      // Ignore write error when mounted read-only (e.g. AppImage SquashFS mount)
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", 'attachment; filename="jarvis-source-code.zip"');
    res.send(zipBuf);
  });

  app.get("/api/repo/info", (_req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.json(readGitRepoStatus());
  });

  app.post("/api/github/register-private", async (req, res) => {
    const root = process.cwd();
    const rawRepoName = String(req.body?.repoName || "jarvis-mark-lvi").trim();
    const rawDesc = String(req.body?.description || "JARVIS MARK LVI — Hybrid Local/Cloud OS Assistant (MIT)").trim().slice(0, 200);
    const rawUrl = String(req.body?.githubRepoUrl || "").trim();

    if (!/^[A-Za-z0-9._-]{1,100}$/.test(rawRepoName)) {
      res.status(400).json({ error: "Repository name may contain only letters, digits, dots, underscores, and hyphens." });
      return;
    }

    let safeUrl = "";
    if (rawUrl) {
      safeUrl = sanitizeHttpsGithubUrl(rawUrl);
      if (!safeUrl || !safeUrl.startsWith("https://github.com/")) {
        res.status(400).json({ error: "GitHub Repository URL must be a valid https://github.com/... URL." });
        return;
      }
      storage.updateConfig({
        ui: {
          ...storage.getConfig().ui,
          github_repo_url: safeUrl,
          license: "MIT",
        },
      });
    }

    // Ensure local git repository is initialized on main with MIT commit
    try {
      const hasGit = fs.existsSync(path.join(root, ".git"));
      if (!hasGit) {
        gitRun(root, ["init", "-b", "main"]);
      }
      try {
        gitRun(root, ["config", "user.name"]);
      } catch {
        gitRun(root, ["config", "user.name", "JARVIS Project"]);
      }
      try {
        gitRun(root, ["config", "user.email"]);
      } catch {
        gitRun(root, ["config", "user.email", "jarvis@local.mit"]);
      }
      const statusOut = gitRun(root, ["status", "--porcelain"]).trim();
      if (statusOut || !readGitRepoStatus().git_initialized) {
        gitRun(root, ["add", "-A"]);
        gitRun(root, ["commit", "-m", "JARVIS MARK LVI (MIT License)"]);
      }
    } catch (gitErr) {
      res.status(500).json({ error: `Local git preparation failed: ${String(gitErr)}` });
      return;
    }

    const ghToken = process.env.GITHUB_TOKEN?.trim();
    const repoMeta = readGitRepoStatus();

    if (!ghToken) {
      res.json({
        ok: true,
        local_git_ready: repoMeta.git_initialized,
        remote_pushed: false,
        needs_token: true,
        license: "MIT",
        private_visibility: true,
        branch: repoMeta.branch,
        commit_sha: repoMeta.commit_sha,
        github_repo_url: safeUrl || repoMeta.github_repo_url,
        command: `gh repo create ${rawRepoName} --private --source=. --remote=origin --push`,
      });
      return;
    }

    try {
      const createResp = await fetch("https://api.github.com/user/repos", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "JARVIS-MARK-LVI",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: rawRepoName,
          description: rawDesc,
          private: true,
        }),
      });
      const createdJson = (await createResp.json()) as {
        html_url?: string;
        clone_url?: string;
        message?: string;
      };
      if (!createResp.ok && createResp.status !== 422) {
        res.status(502).json({ error: createdJson.message || `GitHub API returned HTTP ${createResp.status}` });
        return;
      }

      const finalHtmlUrl = sanitizeHttpsGithubUrl(createdJson.html_url || safeUrl || repoMeta.github_repo_url);
      const cloneUrl = sanitizeHttpsGithubUrl(createdJson.clone_url || (finalHtmlUrl ? `${finalHtmlUrl}.git` : ""));
      if (finalHtmlUrl) {
        storage.updateConfig({
          ui: { ...storage.getConfig().ui, github_repo_url: finalHtmlUrl, license: "MIT" },
        });
      }

      if (cloneUrl) {
        const remotes = gitRun(root, ["remote"]);
        if (remotes.split(/\r?\n/).includes("origin")) {
          gitRun(root, ["remote", "set-url", "origin", cloneUrl]);
        } else {
          gitRun(root, ["remote", "add", "origin", cloneUrl]);
        }
        const basicCred = Buffer.from(`x-access-token:${ghToken}`, "utf8").toString("base64");
        gitRun(
          root,
          ["-c", `http.extraheader=AUTHORIZATION: basic ${basicCred}`, "push", "-u", "origin", repoMeta.branch || "main"],
          30_000
        );
      }

      res.json({
        ok: true,
        local_git_ready: true,
        remote_pushed: Boolean(cloneUrl),
        needs_token: false,
        license: "MIT",
        private_visibility: true,
        branch: repoMeta.branch,
        commit_sha: repoMeta.commit_sha,
        github_repo_url: finalHtmlUrl,
      });
    } catch {
      res.status(502).json({ error: "GitHub API request or git push failed. Verify server GITHUB_TOKEN permissions (repo scope)." });
    }
  });

  // Project Hologram Blueprints (remains empty until user prompts in chat or triggers generation)
  app.get("/api/hologram", (_req, res) => {
    res.json({ blueprint: storage.getLatestHologram() });
  });

  app.delete("/api/hologram", (_req, res) => {
    storage.clearHolograms();
    res.json({ cleared: true });
  });

  app.post("/api/hologram/generate", (req, res) => {
    const subject = String(req.body?.subject || "").trim();
    const bp = buildProjectHologramBlueprint({
      subject,
      projectSummary: storage.getProjectSummary(),
      workspaceFiles: listWorkspaceFiles(3),
      accentColor: storage.getConfig().ui.accent_color,
    });
    storage.saveHologram(bp);
    res.json({ blueprint: bp });
  });

  app.put("/api/hologram", (req, res) => {
    const bp = req.body?.blueprint as HologramBlueprint | undefined;
    if (!bp || !bp.id || !Array.isArray(bp.parts)) {
      res.status(400).json({ error: "Invalid hologram blueprint payload." });
      return;
    }
    res.json({ blueprint: storage.saveHologram(bp) });
  });

  // Encrypted Vault Export / Backup Snapshot (for Google Drive Sync)
  app.post("/api/sync/export", (req, res) => {
    const encrypt = req.body?.encrypt === true;
    const bundle = storage.exportBackupBundle(encrypt);
    const now = new Date().toISOString();
    storage.updateConfig({ cloud_sync: { last_sync_iso: now } });
    res.json({ timestamp: now, ...bundle });
  });

  app.post("/api/sync/import", (req, res) => {
    try {
      const stats = storage.importSyncBundle(req.body || {});
      const now = new Date().toISOString();
      storage.updateConfig({ cloud_sync: { last_sync_iso: now } });
      res.json({ imported_at: now, ...stats });
    } catch (err) {
      res.status(400).json({ error: String(err) });
    }
  });

  // Global Map / God's Eye Geocoding & Reverse Geocoding (Nominatim + full 34k offline world gazetteer)

  // Offline Cached Satellite / Tactical Map Tiles & Precache API
  app.get("/api/map/tile/:style/:z/:x/:y", async (req, res) => {
    const style = sanitizeMapStyle(String(req.params.style || "satellite"));
    const z = Number.parseInt(String(req.params.z || "0"), 10);
    const x = Number.parseInt(String(req.params.x || "0"), 10);
    const y = Number.parseInt(String(req.params.y || "0").replace(/\.\w+$/, ""), 10);
    if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y) || z < 0 || z > 18) {
      res.status(400).json({ error: "Invalid tile coordinates." });
      return;
    }

    const cfg = storage.getConfig();
    const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";
    try {
      const tile = await getOrRenderMapTile({
        style,
        z,
        x,
        y,
        allowOnlineFetch: allowOnline,
      });
      res.setHeader("Content-Type", tile.mimeType);
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-Jarvis-Map-Source", tile.source);
      res.send(tile.buffer);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get("/api/map/tile-bmp/:style/:z/:x/:y", async (req, res) => {
    const style = sanitizeMapStyle(String(req.params.style || "satellite"));
    const z = Number.parseInt(String(req.params.z || "0"), 10);
    const x = Number.parseInt(String(req.params.x || "0"), 10);
    const y = Number.parseInt(String(req.params.y || "0").replace(/\.\w+$/, ""), 10);
    if (!Number.isFinite(z) || !Number.isFinite(x) || !Number.isFinite(y) || z < 0 || z > 18) {
      res.status(400).json({ error: "Invalid tile coordinates." });
      return;
    }
    const cfg = storage.getConfig();
    const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";
    try {
      const tile = await getOrRenderMapTile({
        style,
        z,
        x,
        y,
        allowOnlineFetch: allowOnline,
      });
      const bmp = tileBufferToBmp32(tile.buffer);
      if (!bmp) {
        res.status(422).json({ error: "Failed to decode tile image to BGRA BMP." });
        return;
      }
      res.setHeader("Content-Type", "image/bmp");
      res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      res.setHeader("X-Jarvis-Map-Source", tile.source);
      res.send(bmp);
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get("/api/map/cache-status", (_req, res) => {
    res.json(getMapCacheStats());
  });

  app.post("/api/map/precache", async (req, res) => {
    const lat = Number(req.body?.lat ?? 31.8);
    const lon = Number(req.body?.lon ?? -6.5);
    const style = sanitizeMapStyle(String(req.body?.style || "satellite"));
    const minZoom = Number(req.body?.minZoom ?? 3);
    const maxZoom = Number(req.body?.maxZoom ?? 12);
    const radiusTiles = Number(req.body?.radiusTiles ?? 2);
    const includeGlobalBase = req.body?.includeGlobalBase !== false;
    const includeLabels = req.body?.includeLabels !== false;

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      res.status(400).json({ error: "Invalid lat/lon for map precache." });
      return;
    }

    const cfg = storage.getConfig();
    const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";
    try {
      const result = await precacheSatelliteArea({
        lat,
        lon,
        style,
        minZoom,
        maxZoom,
        radiusTiles,
        includeGlobalBase,
        includeLabels,
        allowOnlineFetch: allowOnline,
      });
      res.json({
        ok: true,
        ...result,
        stats: getMapCacheStats(),
      });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.get("/api/geocode/search", async (req, res) => {
    const q = String(req.query.q || "").trim().slice(0, 120);
    if (!q) {
      res.json({ results: [] });
      return;
    }
    const cfg = storage.getConfig();
    const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";

    // Unified coordinate parser: supports decimal, cardinal N/S/E/W, tagged lat/lon, and DMS directly
    const parsedCoords = parseCoordinatesQuery(q);
    if (parsedCoords) {
      let placeName = parsedCoords.label;
      let displayName = `Coordinates ${parsedCoords.label}`;
      let region = "GPS Coordinates";
      let tier: "continent" | "country" | "city" | "village" = "city";
      const cachedRev = getCachedGeocodeReverse(parsedCoords.lat, parsedCoords.lon);
      if (cachedRev) {
        placeName = `${cachedRev.name} (${parsedCoords.label})`;
        displayName = cachedRev.displayName || displayName;
        region = cachedRev.region;
        tier = cachedRev.tier;
      } else if (allowOnline) {
        try {
          const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${parsedCoords.lat.toFixed(5)}&lon=${parsedCoords.lon.toFixed(5)}&zoom=14&addressdetails=1`;
          const upstream = await fetch(url, {
            headers: { "User-Agent": "JARVIS-MARK-LVI/1.0", Accept: "application/json" },
            signal: AbortSignal.timeout(2200),
          });
          if (upstream.ok) {
            const r = (await upstream.json()) as {
              display_name?: string;
              name?: string;
              address?: Record<string, string>;
            };
            const addr = r.address || {};
            const resolved =
              r.name ||
              addr.road ||
              addr.village ||
              addr.town ||
              addr.suburb ||
              addr.city ||
              addr.country;
            if (resolved) {
              placeName = `${resolved} (${parsedCoords.label})`;
              displayName = r.display_name || placeName;
              region = [addr.state, addr.country].filter(Boolean).join(", ") || region;
              saveCachedGeocodeReverse(parsedCoords.lat, parsedCoords.lon, {
                id: `rev-${parsedCoords.lat.toFixed(3)}-${parsedCoords.lon.toFixed(3)}`,
                name: resolved,
                displayName,
                lat: parsedCoords.lat,
                lon: parsedCoords.lon,
                region,
                tier,
              });
            }
          }
        } catch {
          // Offline nearest gazetteer fallback below
        }
      }
      if (placeName === parsedCoords.label) {
        const rev = reverseOfflineGazetteer(parsedCoords.lat, parsedCoords.lon);
        if (rev.distDeg < 4.5) {
          placeName = `${rev.place.name} (${parsedCoords.label})`;
          region = rev.place.region;
        }
      }
      res.json({
        results: [
          {
            id: `coord-${parsedCoords.lat.toFixed(5)}-${parsedCoords.lon.toFixed(5)}`,
            name: placeName,
            displayName,
            lat: parsedCoords.lat,
            lon: parsedCoords.lon,
            region,
            tier,
          },
        ],
        source: "coordinates",
      });
      return;
    }

    if (allowOnline) {
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&addressdetails=1&q=${encodeURIComponent(q)}`;
        const upstream = await fetch(url, {
          headers: { "User-Agent": "JARVIS-MARK-LVI/1.0", Accept: "application/json" },
          signal: AbortSignal.timeout(2800),
        });
        if (upstream.ok) {
          const rows = (await upstream.json()) as Array<{
            place_id?: number;
            display_name?: string;
            name?: string;
            lat?: string;
            lon?: string;
            type?: string;
            addresstype?: string;
            address?: Record<string, string>;
          }>;
          const results: OfflinePlaceRecord[] = rows
            .map((r) => {
              const lat = Number(r.lat);
              const lon = Number(r.lon);
              if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
              const shortName =
                r.name ||
                r.address?.village ||
                r.address?.town ||
                r.address?.city ||
                r.address?.country ||
                String(r.display_name || q).split(",")[0].trim();
              const region =
                [r.address?.state, r.address?.country].filter(Boolean).join(", ") ||
                String(r.display_name || "");
              const kind = (r.addresstype || r.type || "").toLowerCase();
              const tier: "continent" | "country" | "city" | "village" =
                kind === "continent"
                  ? "continent"
                  : kind === "country"
                  ? "country"
                  : /village|hamlet|town|suburb/.test(kind)
                  ? "village"
                  : "city";
              return {
                id: `nom-${r.place_id || `${lat.toFixed(3)}_${lon.toFixed(3)}`}`,
                name: shortName,
                displayName: r.display_name || shortName,
                lat,
                lon,
                region,
                tier,
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x));
          if (results.length > 0) {
            saveCachedGeocodeSearch(q, results);
            res.json({ results, source: "nominatim" });
            return;
          }
        }
      } catch {
        // Fallback smoothly to disk geocode cache & built-in offline gazetteer
      }
    }

    const cachedSearch = getCachedGeocodeSearch(q);
    if (cachedSearch && cachedSearch.length > 0) {
      res.json({ results: cachedSearch, source: "disk_cache" });
      return;
    }

    const offline = searchOfflineGazetteer(q, 8);
    res.json({ results: offline, source: "offline_gazetteer" });
  });

  app.get("/api/geocode/reverse", async (req, res) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      res.status(400).json({ error: "Invalid lat/lon coordinates." });
      return;
    }

    const cfg = storage.getConfig();
    if (!cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only") {
      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&zoom=14&addressdetails=1`;
        const upstream = await fetch(url, {
          headers: { "User-Agent": "JARVIS-MARK-LVI/1.0", Accept: "application/json" },
          signal: AbortSignal.timeout(2800),
        });
        if (upstream.ok) {
          const r = (await upstream.json()) as {
            display_name?: string;
            name?: string;
            address?: Record<string, string>;
          };
          if (r && (r.display_name || r.name || r.address)) {
            const addr = r.address || {};
            const name =
              r.name ||
              addr.village ||
              addr.town ||
              addr.suburb ||
              addr.city ||
              addr.state ||
              addr.country ||
              `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
            const region = [addr.state, addr.country].filter(Boolean).join(", ") || r.display_name || "Earth Surface";
            const tier: "country" | "city" | "village" =
              addr.village || addr.town || addr.suburb ? "village" : addr.city ? "city" : "country";
            const place: OfflinePlaceRecord = {
              id: `rev-${lat.toFixed(3)}-${lon.toFixed(3)}`,
              name,
              displayName: r.display_name || name,
              lat,
              lon,
              region,
              tier,
            };
            saveCachedGeocodeReverse(lat, lon, place);
            res.json({ place, source: "nominatim" });
            return;
          }
        }
      } catch {
        // Offline reverse lookup below
      }
    }

    const cachedRev = getCachedGeocodeReverse(lat, lon);
    if (cachedRev) {
      res.json({ place: cachedRev, source: "disk_cache" });
      return;
    }

    const rev = reverseOfflineGazetteer(lat, lon);
    res.json({
      place: rev.place,
      source: "offline_gazetteer",
    });
  });

  // Vite middleware for dev, static serving for production (with standalone /website HTTPS page)
  if (process.env.NODE_ENV !== "production") {
    if (!process.env.DISABLE_HMR) {
      process.env.DISABLE_HMR = "true";
    }
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false, watch: null },
      appType: "spa",
    });

    if (process.env.DISABLE_HMR === "true") {
      let cachedNoHmrClient: string | null = null;
      app.get("/@vite/client", async (_req, res, next) => {
        try {
          if (!cachedNoHmrClient) {
            const transformed = await vite.transformRequest("/@vite/client");
            if (transformed?.code) {
              cachedNoHmrClient = transformed.code
                .replace(
                  /transport\.connect\(createHMRHandler\(handleMessage\)\);?/g,
                  "/* HMR disabled: WebSocket connect suppressed */"
                )
                .replace(
                  /setupForwardConsoleHandler\(transport,\s*forwardConsole\);?/g,
                  "/* HMR disabled: console forwarding suppressed */"
                );
            }
          }
          if (cachedNoHmrClient) {
            res
              .status(200)
              .setHeader("Content-Type", "application/javascript; charset=utf-8")
              .setHeader("Cache-Control", "no-store")
              .end(cachedNoHmrClient);
            return;
          }
          next();
        } catch (err) {
          next(err);
        }
      });
    }

    app.get(["/website", "/website/", "/website.html"], async (req, res, next) => {
      try {
        const templatePath = path.resolve(process.cwd(), "website.html");
        const rawHtml = fs.readFileSync(templatePath, "utf8");
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).setHeader("Content-Type", "text/html").end(html);
      } catch (err) {
        next(err);
      }
    });

    app.use(vite.middlewares);
  } else {
    app.get(["/website", "/website/", "/website.html"], (_req, res) => {
      res.sendFile(path.resolve(process.cwd(), "dist", "website.html"));
    });
    app.use(express.static(path.resolve(process.cwd(), "dist")));
  }

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : "Internal server error";
    if (!res.headersSent) {
      res.status(500).json({ error: message });
    }
  });

  const listenPort = Number(process.env.PORT) || 3000;
  app.listen(listenPort, "0.0.0.0", () => {
    console.log(`JARVIS server listening on http://localhost:${listenPort}`);
    // Pre-warm offline global base map tiles (z=0..2 satellite + labels) asynchronously so offline zoom works immediately
    setTimeout(() => {
      const cfg = storage.getConfig();
      const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";
      void precacheSatelliteArea({
        lat: 31.8,
        lon: -6.5,
        style: "satellite",
        minZoom: 0,
        maxZoom: 2,
        radiusTiles: 0,
        includeGlobalBase: true,
        includeLabels: true,
        allowOnlineFetch: allowOnline,
      }).catch(() => {});
    }, 800);
  });
}

process.on("unhandledRejection", (reason) => {
  console.error("[JARVIS] Unhandled rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[JARVIS] Uncaught exception:", err);
});

startServer().catch((err) => {
  console.error("Failed to start JARVIS server:", err);
  process.exit(1);
});
