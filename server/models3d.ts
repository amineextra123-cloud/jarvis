import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { generateBlenderPythonScript, parseBlendHeaderAndBlocks, type BlendFileHeaderInfo } from "../src/lib/blendParser.ts";
import { DATA_DIR } from "./storage.ts";
import { WORKSPACE_ROOT } from "./telemetry.ts";

const execFileAsync = promisify(execFile);

export const MODELS_3D_DIR = path.join(DATA_DIR, "models3d");
export const MODEL_3D_EXTS = new Set([
  ".blend",
  ".glb",
  ".gltf",
  ".obj",
  ".stl",
  ".ply",
  ".fbx",
  ".dae",
  ".3mf",
  ".amf",
  ".3ds",
  ".lwo",
  ".pcd",
  ".kmz",
  ".md2",
  ".off",
  ".gcode",
  ".pdb",
  ".svg",
  ".bvh",
  ".splat",
  ".ksplat",
  ".spz",
]);
export const MAX_UPLOAD_3D_BYTES = 50 * 1024 * 1024;
const HOME_ROOT = os.homedir();

fs.mkdirSync(MODELS_3D_DIR, { recursive: true });

export interface ConnectedFolderFile {
  name: string;
  relPath: string;
  ext: string;
  size_bytes: number;
  is_3d: boolean;
  blend_info?: BlendFileHeaderInfo;
}

/**
 * Confinement guard ensuring connected folders stay strictly inside WORKSPACE_ROOT or os.homedir(),
 * blocking sensitive dotfiles (.ssh, .gnupg, .env, .vault).
 */
export function resolveSafeConnectedFolder(inputPath?: string): string {
  const raw = (inputPath || ".").trim() || ".";
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(WORKSPACE_ROOT, raw);
  const inWorkspace = resolved === WORKSPACE_ROOT || resolved.startsWith(WORKSPACE_ROOT + path.sep);
  const inHome = resolved === HOME_ROOT || resolved.startsWith(HOME_ROOT + path.sep);
  if (!inWorkspace && !inHome) {
    throw new Error("Connected folder must be inside workspace or user home directory.");
  }
  const norm = resolved.replace(/\\/g, "/").toLowerCase();
  if (/\/(\.ssh|\.gnupg|\.aws|\.kube)(\/|$)/.test(norm)) {
    throw new Error("Restricted credential directory cannot be mounted.");
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    return WORKSPACE_ROOT;
  }
  return resolved;
}

export function resolveSafeConnectedFile(folderRoot: string, relFile: string): string {
  const cleaned = relFile.replace(/^[/\\]+/, "");
  if (cleaned.includes("..") || path.isAbsolute(relFile)) {
    throw new Error("Invalid relative file path.");
  }
  const resolved = path.resolve(folderRoot, cleaned);
  if (resolved !== folderRoot && !resolved.startsWith(folderRoot + path.sep)) {
    throw new Error("Access denied outside connected folder.");
  }
  if (/(\.env|\.vault\.key)/i.test(path.basename(resolved))) {
    throw new Error("Restricted credential file.");
  }
  return resolved;
}

const CLIENT_FOLDER_MANIFEST = path.join(DATA_DIR, "client_folder_manifest.json");

export function saveClientConnectedFolderManifest(payload: {
  folderName: string;
  files: Array<{ name: string; relPath: string; size_bytes: number }>;
}) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const normalized: ConnectedFolderFile[] = (payload.files || []).slice(0, 300).map((f) => {
    const ext = path.extname(f.name).toLowerCase();
    return {
      name: String(f.name || "file"),
      relPath: String(f.relPath || f.name || "file"),
      ext,
      size_bytes: Number(f.size_bytes || 0),
      is_3d: MODEL_3D_EXTS.has(ext),
    };
  });
  const doc = {
    folder: `browser://${String(payload.folderName || "Connected Folder")}`,
    updated_at: new Date().toISOString(),
    files: normalized,
  };
  fs.writeFileSync(CLIENT_FOLDER_MANIFEST, JSON.stringify(doc, null, 2), "utf8");
  return {
    folder: doc.folder,
    files: normalized,
    models3d: normalized.filter((f) => f.is_3d),
  };
}

export function scanConnectedFolder(folderPath?: string): {
  folder: string;
  files: ConnectedFolderFile[];
  models3d: ConnectedFolderFile[];
} {
  if (folderPath && folderPath.startsWith("browser://") && fs.existsSync(CLIENT_FOLDER_MANIFEST)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CLIENT_FOLDER_MANIFEST, "utf8")) as {
        folder?: string;
        files?: ConnectedFolderFile[];
      };
      const files = parsed.files || [];
      return {
        folder: parsed.folder || folderPath,
        files,
        models3d: files.filter((f) => f.is_3d),
      };
    } catch {
      // Fall through to filesystem scan
    }
  }

  const root = resolveSafeConnectedFolder(folderPath);
  const skip = new Set(["node_modules", ".git", "dist", ".playwright-cli"]);
  const files: ConnectedFolderFile[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || files.length >= 160) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (skip.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          const ext = path.extname(ent.name).toLowerCase();
          const is3d = MODEL_3D_EXTS.has(ext);
          const relPath = path.relative(root, full);
          let blendInfo: BlendFileHeaderInfo | undefined;
          if (ext === ".blend" && st.size <= 16 * 1024 * 1024) {
            const buf = fs.readFileSync(full);
            blendInfo = parseBlendHeaderAndBlocks(new Uint8Array(buf));
          }
          files.push({
            name: ent.name,
            relPath,
            ext,
            size_bytes: st.size,
            is_3d: is3d,
            blend_info: blendInfo,
          });
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  walk(root, 0);

  // Also ensure any created 3D models in .jarvis-data/models3d are surfaced seamlessly
  if (fs.existsSync(MODELS_3D_DIR)) {
    for (const f of fs.readdirSync(MODELS_3D_DIR)) {
      const full = path.join(MODELS_3D_DIR, f);
      const ext = path.extname(f).toLowerCase();
      if (fs.statSync(full).isFile() && MODEL_3D_EXTS.has(ext)) {
        const relPath = `.jarvis-data/models3d/${f}`;
        if (!files.some((existing) => existing.name === f)) {
          files.unshift({
            name: f,
            relPath,
            ext,
            size_bytes: fs.statSync(full).size,
            is_3d: true,
          });
        }
      }
    }
  }

  return {
    folder: root,
    files,
    models3d: files.filter((f) => f.is_3d),
  };
}

import type { HologramPart, HologramShape, Studio3DSceneState } from "../src/types/jarvis.ts";

export const STUDIO_SCENE_PATH = path.join(MODELS_3D_DIR, "studio_scene.json");

const DEFAULT_STUDIO_PARTS: HologramPart[] = [
  {
    id: "st-chassis",
    name: "Main Core Housing",
    subsystem: "chassis",
    description: "Primary structural assembly",
    shape: "cylinder",
    dimensions: [1.1, 0.7, 1.1],
    basePosition: [0, 0, 0],
    baseRotation: [0, 0, 0],
    explodeVector: [0, -0.8, 0],
    color: "#38bdf8",
    wireframeColor: "#bae6fd",
    metalness: 0.75,
    roughness: 0.25,
    opacity: 0.9,
    telemetryLabel: "VOLUME",
    telemetryValue: "100%",
    visible: true,
    scale: 1,
  },
  {
    id: "st-ring",
    name: "Accelerator Ring",
    subsystem: "propulsion",
    description: "Harmonic containment torus",
    shape: "torus",
    dimensions: [1.45, 0.16, 1.45],
    basePosition: [0, 0.6, 0],
    baseRotation: [Math.PI / 2, 0, 0],
    explodeVector: [0, 1.4, 0],
    color: "#00e5ff",
    wireframeColor: "#a5f3fc",
    metalness: 0.85,
    roughness: 0.18,
    opacity: 0.92,
    telemetryLabel: "COIL",
    telemetryValue: "84kG",
    visible: true,
    scale: 1,
  },
];

export function getStudioScene(): Studio3DSceneState {
  fs.mkdirSync(MODELS_3D_DIR, { recursive: true });
  if (fs.existsSync(STUDIO_SCENE_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(STUDIO_SCENE_PATH, "utf8")) as Studio3DSceneState;
      if (parsed && Array.isArray(parsed.parts)) {
        return {
          id: parsed.id || "studio-default",
          title: parsed.title || "jarvis_parametric_model",
          wireframe_only: Boolean(parsed.wireframe_only),
          parts: parsed.parts,
          updated_at: parsed.updated_at || new Date().toISOString(),
        };
      }
    } catch {
      // fall through
    }
  }
  const initial: Studio3DSceneState = {
    id: "studio-default",
    title: "jarvis_parametric_model",
    wireframe_only: false,
    parts: structuredClone(DEFAULT_STUDIO_PARTS),
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(STUDIO_SCENE_PATH, JSON.stringify(initial, null, 2), "utf8");
  return initial;
}

export function saveStudioScene(next: Partial<Studio3DSceneState>): Studio3DSceneState {
  const prev = getStudioScene();
  const updated: Studio3DSceneState = {
    id: next.id || prev.id || "studio-default",
    title: typeof next.title === "string" && next.title.trim() ? next.title.trim() : prev.title,
    wireframe_only: typeof next.wireframe_only === "boolean" ? next.wireframe_only : prev.wireframe_only,
    parts: Array.isArray(next.parts) ? next.parts : prev.parts,
    updated_at: new Date().toISOString(),
  };
  fs.mkdirSync(MODELS_3D_DIR, { recursive: true });
  fs.writeFileSync(STUDIO_SCENE_PATH, JSON.stringify(updated, null, 2), "utf8");
  return updated;
}

export function clearStudioScene(title = "empty_studio_scene"): Studio3DSceneState {
  return saveStudioScene({ title, parts: [], wireframe_only: false });
}

function normalizeColorHex(raw?: string): string {
  const val = String(raw || "").trim().toLowerCase();
  const map: Record<string, string> = {
    cyan: "#00e5ff",
    blue: "#38bdf8",
    red: "#ef4444",
    crimson: "#f43f5e",
    gold: "#f59e0b",
    amber: "#f59e0b",
    yellow: "#eab308",
    green: "#10b981",
    emerald: "#10b981",
    purple: "#a855f7",
    violet: "#8b5cf6",
    white: "#ffffff",
    silver: "#cbd5e1",
    black: "#18181b",
  };
  if (/^#[0-9a-f]{3,8}$/i.test(val)) return val;
  return map[val] || "#38bdf8";
}

export function modifyStudioScene(args: {
  action: "clear_all" | "add_part" | "modify_part" | "remove_part" | "set_wireframe" | "rename_scene";
  title?: string;
  wireframe_only?: boolean;
  part_id?: string;
  part_name?: string;
  shape?: HologramShape;
  color?: string;
  position?: [number, number, number];
  rotation?: [number, number, number];
  dimensions?: [number, number, number];
  scale?: number;
  opacity?: number;
  visible?: boolean;
}): { scene: Studio3DSceneState; message: string } {
  const cur = getStudioScene();

  if (args.action === "clear_all") {
    const cleared = clearStudioScene(args.title || cur.title);
    return {
      scene: cleared,
      message: "Cleared every object from the 3D & Blender Studio scene.",
    };
  }

  if (args.action === "set_wireframe") {
    const next = saveStudioScene({ wireframe_only: Boolean(args.wireframe_only) });
    return {
      scene: next,
      message: `3D Studio wireframe mode ${next.wireframe_only ? "enabled" : "disabled"}.`,
    };
  }

  if (args.action === "rename_scene" && args.title) {
    const next = saveStudioScene({ title: args.title.trim() });
    return { scene: next, message: `Renamed 3D Studio model to ${next.title}.` };
  }

  if (args.action === "add_part") {
    const shape: HologramShape = args.shape || "box";
    const name = (args.part_name || `${shape.toUpperCase()} ${cur.parts.length + 1}`).trim();
    const color = normalizeColorHex(args.color);
    const dims: [number, number, number] =
      Array.isArray(args.dimensions) && args.dimensions.length === 3
        ? [Number(args.dimensions[0]) || 1, Number(args.dimensions[1]) || 1, Number(args.dimensions[2]) || 1]
        : shape === "torus"
        ? [1.25, 0.16, 1.25]
        : [1.0, 1.0, 1.0];
    const pos: [number, number, number] =
      Array.isArray(args.position) && args.position.length === 3
        ? [Number(args.position[0]) || 0, Number(args.position[1]) || 0, Number(args.position[2]) || 0]
        : [0, cur.parts.length === 0 ? 0 : Number((cur.parts.length * 0.45).toFixed(2)), 0];
    const rot: [number, number, number] =
      Array.isArray(args.rotation) && args.rotation.length === 3
        ? [Number(args.rotation[0]) || 0, Number(args.rotation[1]) || 0, Number(args.rotation[2]) || 0]
        : [0, 0, 0];

    const newPart: HologramPart = {
      id: `st-${Date.now().toString(36)}-${Math.floor(Math.random() * 999)}`,
      name,
      subsystem: "jarvis_studio",
      description: `Added by JARVIS (${shape})`,
      shape,
      dimensions: dims,
      basePosition: pos,
      baseRotation: rot,
      explodeVector: [0, 0.85, 0],
      color,
      wireframeColor: "#ffffff",
      metalness: 0.72,
      roughness: 0.26,
      opacity: typeof args.opacity === "number" ? Math.max(0.1, Math.min(1, args.opacity)) : 0.92,
      telemetryLabel: shape.toUpperCase(),
      telemetryValue: "LIVE",
      visible: args.visible !== false,
      scale: typeof args.scale === "number" ? Math.max(0.2, Math.min(4, args.scale)) : 1,
    };
    const next = saveStudioScene({
      ...(args.title ? { title: args.title } : {}),
      parts: [...cur.parts, newPart],
    });
    return {
      scene: next,
      message: `Added ${newPart.name} (${newPart.shape}, ${newPart.color}) to 3D Studio (${next.parts.length} parts total).`,
    };
  }

  const targetMatch = (p: HologramPart) => {
    if (args.part_id && p.id === args.part_id) return true;
    if (args.part_name && p.name.toLowerCase().includes(args.part_name.toLowerCase())) return true;
    return false;
  };

  if (args.action === "remove_part") {
    const filtered = cur.parts.filter((p) => !targetMatch(p));
    if (filtered.length === cur.parts.length && cur.parts.length > 0 && !args.part_id && !args.part_name) {
      filtered.pop();
    }
    const next = saveStudioScene({ parts: filtered });
    return {
      scene: next,
      message: `Removed object from 3D Studio (${next.parts.length} remaining).`,
    };
  }

  // modify_part
  let modifiedCount = 0;
  const updatedParts = cur.parts.map((p, idx) => {
    const matches =
      args.part_id || args.part_name ? targetMatch(p) : idx === 0 || idx === cur.parts.length - 1;
    if (!matches) return p;
    modifiedCount += 1;
    return {
      ...p,
      ...(args.shape ? { shape: args.shape } : {}),
      ...(args.color ? { color: normalizeColorHex(args.color) } : {}),
      ...(Array.isArray(args.position) && args.position.length === 3
        ? { basePosition: [Number(args.position[0]) || 0, Number(args.position[1]) || 0, Number(args.position[2]) || 0] as [number, number, number] }
        : {}),
      ...(Array.isArray(args.rotation) && args.rotation.length === 3
        ? { baseRotation: [Number(args.rotation[0]) || 0, Number(args.rotation[1]) || 0, Number(args.rotation[2]) || 0] as [number, number, number] }
        : {}),
      ...(Array.isArray(args.dimensions) && args.dimensions.length === 3
        ? { dimensions: [Number(args.dimensions[0]) || 1, Number(args.dimensions[1]) || 1, Number(args.dimensions[2]) || 1] as [number, number, number] }
        : {}),
      ...(typeof args.scale === "number" ? { scale: Math.max(0.2, Math.min(4, args.scale)) } : {}),
      ...(typeof args.opacity === "number" ? { opacity: Math.max(0.1, Math.min(1, args.opacity)) } : {}),
      ...(typeof args.visible === "boolean" ? { visible: args.visible } : {}),
    };
  });
  const next = saveStudioScene({ parts: updatedParts });
  return {
    scene: next,
    message:
      modifiedCount > 0
        ? `Modified ${modifiedCount} object(s) in 3D Studio.`
        : "No matching part found in 3D Studio.",
  };
}

export function deleteStudioAssetFile(relOrName: string): { deleted: boolean; name: string } {
  const safeBase = path.basename(String(relOrName || "").trim());
  if (!safeBase || safeBase === "studio_scene.json") {
    return { deleted: false, name: safeBase };
  }
  const target = path.join(MODELS_3D_DIR, safeBase);
  if (fs.existsSync(target) && fs.statSync(target).isFile()) {
    fs.unlinkSync(target);
    return { deleted: true, name: safeBase };
  }
  return { deleted: false, name: safeBase };
}

export async function generateBlenderAssetOnDisk(opts: {
  name: string;
  parts: Array<{
    name: string;
    shape: string;
    dimensions: [number, number, number];
    position: [number, number, number];
    rotation: [number, number, number];
    color: string;
  }>;
}): Promise<{
  script_path: string;
  script_content: string;
  blender_cli_available: boolean;
  rendered_blend_path?: string;
}> {
  fs.mkdirSync(MODELS_3D_DIR, { recursive: true });
  const safeName = opts.name.replace(/[^a-zA-Z0-9_-]/g, "_") || "jarvis_model";
  const scriptContent = generateBlenderPythonScript({ name: safeName, parts: opts.parts });
  const scriptPath = path.join(MODELS_3D_DIR, `${safeName}.bpy.py`);
  fs.writeFileSync(scriptPath, scriptContent, "utf8");

  let blenderAvailable = false;
  let renderedPath: string | undefined;
  try {
    const { stdout } = await execFileAsync("which", ["blender"], { timeout: 500 });
    if (stdout.trim()) {
      blenderAvailable = true;
      const outBlend = path.join(MODELS_3D_DIR, `${safeName}.blend`);
      const runnerPy = `${scriptContent}\nbpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(outBlend)})\n`;
      const runnerPath = path.join(MODELS_3D_DIR, `${safeName}.save.py`);
      fs.writeFileSync(runnerPath, runnerPy, "utf8");
      await execFileAsync("blender", ["--background", "--python", runnerPath], { timeout: 12_000 });
      if (fs.existsSync(outBlend)) renderedPath = outBlend;
    }
  } catch {
    // Blender CLI optional; studio viewer + GLTFExporter handle WebGL & GLB export natively
  }

  return {
    script_path: scriptPath,
    script_content: scriptContent,
    blender_cli_available: blenderAvailable,
    rendered_blend_path: renderedPath,
  };
}

export async function convertBlendToGlbIfAvailable(blendPath: string): Promise<{
  converted: boolean;
  blender_cli_available: boolean;
  glb_name?: string;
  glb_rel?: string;
  glb_url?: string;
  reason?: string;
}> {
  if (!fs.existsSync(blendPath) || !fs.statSync(blendPath).isFile()) {
    return { converted: false, blender_cli_available: false, reason: "Source .blend file not found." };
  }
  let blenderBin = "";
  try {
    const { stdout } = await execFileAsync("which", ["blender"], { timeout: 600 });
    blenderBin = stdout.trim();
  } catch {
    blenderBin = "";
  }
  if (!blenderBin) {
    return {
      converted: false,
      blender_cli_available: false,
      reason: "Decoded natively via built-in SDNA Blender mesh engine (no Blender CLI required).",
    };
  }

  fs.mkdirSync(MODELS_3D_DIR, { recursive: true });
  const baseName = path.basename(blendPath, path.extname(blendPath)).replace(/[^a-zA-Z0-9_-]/g, "_") || "blend_export";
  const glbName = `${baseName}_converted.glb`;
  const outGlb = path.join(MODELS_3D_DIR, glbName);
  const pyExpr = `import bpy; bpy.ops.export_scene.gltf(filepath=${JSON.stringify(outGlb)}, export_format='GLB')`;

  try {
    await execFileAsync(blenderBin, ["--background", blendPath, "--python-expr", pyExpr], { timeout: 45_000 });
    if (fs.existsSync(outGlb) && fs.statSync(outGlb).size > 0) {
      const glbRel = `.jarvis-data/models3d/${glbName}`;
      return {
        converted: true,
        blender_cli_available: true,
        glb_name: glbName,
        glb_rel: glbRel,
        glb_url: `/api/models3d/file?rel=${encodeURIComponent(glbRel)}`,
      };
    }
    return {
      converted: false,
      blender_cli_available: true,
      reason: "Blender ran but did not produce a GLB output file.",
    };
  } catch (err) {
    return {
      converted: false,
      blender_cli_available: true,
      reason: `Blender conversion error: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function saveUploaded3DAsset(
  filename: string,
  buffer: Buffer
): Promise<{
  name: string;
  ext: string;
  rel: string;
  url: string;
  size_bytes: number;
  blend_info?: BlendFileHeaderInfo;
  converted_from_blend: boolean;
  blender_cli_available: boolean;
  conversion_note?: string;
}> {
  fs.mkdirSync(MODELS_3D_DIR, { recursive: true });
  const rawBase = path.basename(String(filename || "model.glb").trim());
  const ext = path.extname(rawBase).toLowerCase();
  if (!MODEL_3D_EXTS.has(ext)) {
    throw new Error(`Unsupported 3D format: ${ext || "unknown"}`);
  }
  if (buffer.length <= 0) {
    throw new Error("Uploaded 3D file is empty.");
  }
  if (buffer.length > MAX_UPLOAD_3D_BYTES) {
    throw new Error(`File exceeds max upload limit of ${Math.round(MAX_UPLOAD_3D_BYTES / (1024 * 1024))} MB.`);
  }

  const stem = path
    .basename(rawBase, ext)
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 80) || "model";
  const safeName = `${stem}${ext}`;
  const destPath = path.join(MODELS_3D_DIR, safeName);
  fs.writeFileSync(destPath, buffer);

  const rel = `.jarvis-data/models3d/${safeName}`;
  const url = `/api/models3d/file?rel=${encodeURIComponent(rel)}`;

  let blendInfo: BlendFileHeaderInfo | undefined;
  let convertedFromBlend = false;
  let blenderCliAvailable = false;
  let conversionNote: string | undefined;

  if (ext === ".blend") {
    // Parse full buffer so zstd decompression and trailing DNA1 SDNA table decode accurately
    blendInfo = parseBlendHeaderAndBlocks(new Uint8Array(buffer));
    const conv = await convertBlendToGlbIfAvailable(destPath);
    blenderCliAvailable = conv.blender_cli_available;
    if (conv.converted && conv.glb_url && conv.glb_rel && conv.glb_name) {
      convertedFromBlend = true;
      return {
        name: safeName,
        ext,
        rel: conv.glb_rel,
        url: conv.glb_url,
        size_bytes: buffer.length,
        blend_info: blendInfo,
        converted_from_blend: true,
        blender_cli_available: true,
        conversion_note: `Converted ${safeName} → ${conv.glb_name} via Blender CLI.`,
      };
    }
    conversionNote = conv.reason;
  }

  return {
    name: safeName,
    ext,
    rel,
    url,
    size_bytes: buffer.length,
    blend_info: blendInfo,
    converted_from_blend: convertedFromBlend,
    blender_cli_available: blenderCliAvailable,
    conversion_note: conversionNote,
  };
}

