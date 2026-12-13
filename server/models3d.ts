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
const MODEL_3D_EXTS = new Set([".blend", ".glb", ".gltf", ".obj", ".stl", ".fbx", ".ply"]);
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
          if (ext === ".blend") {
            const fd = fs.openSync(full, "r");
            const buf = Buffer.alloc(Math.min(st.size, 65536));
            fs.readSync(fd, buf, 0, buf.length, 0);
            fs.closeSync(fd);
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
