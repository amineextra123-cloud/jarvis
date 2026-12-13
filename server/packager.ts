import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { WORKSPACE_ROOT } from "./telemetry.ts";
import { buildZipBuffer, type ZipEntryInput } from "./zipBuilder.ts";

export const DIST_LINUX_DIR = path.join(WORKSPACE_ROOT, "dist-linux");
export const APPIMAGE_FILENAME = "JARVIS-MARK-LVI-x86_64.AppImage";
export const APPIMAGE_PATH = path.join(DIST_LINUX_DIR, APPIMAGE_FILENAME);

export const DIST_WINDOWS_DIR = path.join(WORKSPACE_ROOT, "dist-windows");
export const WINDOWS_BUNDLE_FILENAME = "JARVIS-MARK-LVI-Windows-Bundle.zip";
export const WINDOWS_BUNDLE_PATH = path.join(DIST_WINDOWS_DIR, WINDOWS_BUNDLE_FILENAME);

export interface AppImageBuildInfo {
  exists: boolean;
  filename: string;
  path: string;
  size_bytes: number;
  sha256: string;
  built_at: string;
  arch: string;
  packaging_files: string[];
}

export interface WindowsBundleInfo {
  exists: boolean;
  filename: string;
  path: string;
  size_bytes: number;
  sha256: string;
  built_at: string;
  host_os: string;
  targets: string[];
  packaging_files: string[];
  note: string;
}

export function getAppImageInfo(): AppImageBuildInfo {
  const pkgFiles = [
    "packaging/linux/AppRun",
    "packaging/linux/jarvis.desktop",
    "packaging/linux/native_window.py",
    "packaging/linux/build_appimage.sh",
  ].filter((f) => fs.existsSync(path.join(WORKSPACE_ROOT, f)));

  if (!fs.existsSync(APPIMAGE_PATH)) {
    return {
      exists: false,
      filename: APPIMAGE_FILENAME,
      path: APPIMAGE_PATH,
      size_bytes: 0,
      sha256: "",
      built_at: "",
      arch: "x86_64",
      packaging_files: pkgFiles,
    };
  }
  const st = fs.statSync(APPIMAGE_PATH);
  const hash = crypto.createHash("sha256").update(fs.readFileSync(APPIMAGE_PATH)).digest("hex");
  return {
    exists: true,
    filename: APPIMAGE_FILENAME,
    path: APPIMAGE_PATH,
    size_bytes: st.size,
    sha256: hash,
    built_at: st.mtime.toISOString(),
    arch: "x86_64",
    packaging_files: pkgFiles,
  };
}

/**
 * Packages the live workspace (AppRun + desktop + Python Qt shell + standalone dist/ & dist-server/)
 * into a genuine runnable Type-2 ELF Linux AppImage (`JARVIS-MARK-LVI-x86_64.AppImage`).
 */
export function buildLinuxAppImage(): AppImageBuildInfo {
  fs.mkdirSync(DIST_LINUX_DIR, { recursive: true });
  const script = path.join(WORKSPACE_ROOT, "packaging", "linux", "build_appimage.sh");

  if (fs.existsSync(script)) {
    fs.chmodSync(script, 0o755);
    execFileSync("bash", [script], { cwd: WORKSPACE_ROOT, timeout: 120_000, stdio: "pipe" });
    if (fs.existsSync(APPIMAGE_PATH) && fs.statSync(APPIMAGE_PATH).size > 100_000) {
      return getAppImageInfo();
    }
  }

  // Deterministic Node fallback using runtime-x86_64 + mksquashfs
  const appDir = path.join(DIST_LINUX_DIR, "JARVIS.AppDir");
  const shareDir = path.join(appDir, "usr", "share", "jarvis");
  const iconDir = path.join(appDir, "usr", "share", "icons", "hicolor", "256x256", "apps");
  const runtimeBin = path.join(WORKSPACE_ROOT, "packaging", "linux", "runtime-x86_64");
  const squashTmp = path.join(DIST_LINUX_DIR, "jarvis.squashfs");

  fs.rmSync(appDir, { recursive: true, force: true });
  fs.rmSync(squashTmp, { force: true });
  fs.mkdirSync(shareDir, { recursive: true });
  fs.mkdirSync(iconDir, { recursive: true });

  const copyItems = [
    "dist",
    "dist-server",
    "src",
    "server",
    "jarvis_core",
    "public",
    "packaging",
    "server.ts",
    "package.json",
    "pyproject.toml",
    "LICENSE",
    "index.html",
    "website.html",
    "vite.config.ts",
    "tsconfig.json",
    "metadata.json",
  ];
  for (const item of copyItems) {
    const srcPath = path.join(WORKSPACE_ROOT, item);
    if (fs.existsSync(srcPath)) {
      fs.cpSync(srcPath, path.join(shareDir, item), { recursive: true });
    }
  }

  const mediapipeWasmSrc = path.join(WORKSPACE_ROOT, "node_modules", "@mediapipe", "tasks-vision", "wasm");
  if (fs.existsSync(mediapipeWasmSrc)) {
    const wasmDest = path.join(shareDir, "public", "wasm", "mediapipe");
    fs.mkdirSync(wasmDest, { recursive: true });
    fs.cpSync(mediapipeWasmSrc, wasmDest, { recursive: true });
  }

  const appRunSrc = path.join(WORKSPACE_ROOT, "packaging", "linux", "AppRun");
  const desktopSrc = path.join(WORKSPACE_ROOT, "packaging", "linux", "jarvis.desktop");
  const appRunContent = fs.readFileSync(appRunSrc, "utf8");
  const desktopContent = fs.readFileSync(desktopSrc, "utf8");

  fs.writeFileSync(path.join(appDir, "AppRun"), appRunContent, { mode: 0o755 });
  fs.writeFileSync(path.join(appDir, "jarvis.desktop"), desktopContent, { mode: 0o644 });

  const iconSrc = path.join(WORKSPACE_ROOT, "public", "assets", "aistudio", "29493017_89686308.png");
  if (fs.existsSync(iconSrc)) {
    fs.copyFileSync(iconSrc, path.join(appDir, "jarvis.png"));
    fs.copyFileSync(iconSrc, path.join(appDir, ".DirIcon"));
    fs.copyFileSync(iconSrc, path.join(iconDir, "jarvis.png"));
  }

  if (!fs.existsSync(runtimeBin)) {
    throw new Error("Missing packaging/linux/runtime-x86_64 binary required for Type-2 ELF AppImage.");
  }
  execFileSync("mksquashfs", [appDir, squashTmp, "-root-owned", "-noappend", "-comp", "gzip", "-quiet"], {
    timeout: 60_000,
  });
  const runtimeBytes = fs.readFileSync(runtimeBin);
  const squashBytes = fs.readFileSync(squashTmp);
  fs.rmSync(squashTmp, { force: true });
  fs.writeFileSync(APPIMAGE_PATH, Buffer.concat([runtimeBytes, squashBytes]), { mode: 0o755 });
  return getAppImageInfo();
}

export function getWindowsBundleInfo(): WindowsBundleInfo {
  const pkgFiles = [
    "packaging/windows/package.json",
    "packaging/windows/main.js",
    "packaging/windows/build_windows_exe.ps1",
    "packaging/windows/build_windows_exe.bat",
    "packaging/windows/README-WINDOWS.md",
  ].filter((f) => fs.existsSync(path.join(WORKSPACE_ROOT, f)));

  const baseNote =
    "Linux host prepares the complete Electron + electron-builder bundle (NSIS installer .exe + Portable .exe with Windows Tray background mode). Extract on Windows and run build_windows_exe.bat.";

  if (!fs.existsSync(WINDOWS_BUNDLE_PATH)) {
    return {
      exists: false,
      filename: WINDOWS_BUNDLE_FILENAME,
      path: WINDOWS_BUNDLE_PATH,
      size_bytes: 0,
      sha256: "",
      built_at: "",
      host_os: `${process.platform}/${process.arch}`,
      targets: ["NSIS Setup .exe (x64)", "Portable Standalone .exe (x64)"],
      packaging_files: pkgFiles,
      note: baseNote,
    };
  }
  const st = fs.statSync(WINDOWS_BUNDLE_PATH);
  const hash = crypto.createHash("sha256").update(fs.readFileSync(WINDOWS_BUNDLE_PATH)).digest("hex");
  return {
    exists: true,
    filename: WINDOWS_BUNDLE_FILENAME,
    path: WINDOWS_BUNDLE_PATH,
    size_bytes: st.size,
    sha256: hash,
    built_at: st.mtime.toISOString(),
    host_os: `${process.platform}/${process.arch}`,
    targets: ["NSIS Setup .exe (x64)", "Portable Standalone .exe (x64)"],
    packaging_files: pkgFiles,
    note: baseNote,
  };
}

function collectFilesRecursive(
  dir: string,
  zipPrefix: string,
  entries: ZipEntryInput[],
  ignoreNames: Set<string>
): void {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ignoreNames.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const zipName = zipPrefix ? `${zipPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      collectFilesRecursive(full, zipName, entries, ignoreNames);
    } else if (entry.isFile()) {
      entries.push({ name: zipName, content: fs.readFileSync(full) });
    }
  }
}

/**
 * Packages the complete Windows Electron + electron-builder `.exe` workspace (`JARVIS-MARK-LVI-Windows-Bundle.zip`)
 * containing the Electron main process with Windows Tray persistence, NSIS/Portable build scripts, and app payload.
 */
export function buildWindowsBundle(): WindowsBundleInfo {
  fs.mkdirSync(DIST_WINDOWS_DIR, { recursive: true });
  const entries: ZipEntryInput[] = [];
  const winDir = path.join(WORKSPACE_ROOT, "packaging", "windows");
  collectFilesRecursive(winDir, "", entries, new Set(["node_modules", "dist", ".git"]));

  const ignoreApp = new Set([
    "node_modules",
    ".git",
    "dist-linux",
    "dist-windows",
    ".jarvis-data",
    ".playwright-cli",
    ".env",
    "__pycache__",
    ".pytest_cache",
    "jarvis-source-code.zip",
  ]);
  for (const item of ["src", "server", "jarvis_core", "public", "packaging"]) {
    collectFilesRecursive(path.join(WORKSPACE_ROOT, item), `app/${item}`, entries, ignoreApp);
  }
  for (const file of [
    "server.ts",
    "package.json",
    "pyproject.toml",
    "LICENSE",
    "index.html",
    "website.html",
    "vite.config.ts",
    "tsconfig.json",
    "metadata.json",
  ]) {
    const fp = path.join(WORKSPACE_ROOT, file);
    if (fs.existsSync(fp)) {
      entries.push({ name: `app/${file}`, content: fs.readFileSync(fp) });
    }
  }

  const zipBuf = buildZipBuffer(entries);
  fs.writeFileSync(WINDOWS_BUNDLE_PATH, zipBuf);
  return getWindowsBundleInfo();
}

