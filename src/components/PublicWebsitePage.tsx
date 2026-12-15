import { useCallback, useEffect, useState, type MouseEvent } from "react";
import {
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  Download,
  ExternalLink,
  FolderGit2,
  Globe,
  HardDrive,
  Lock,
  Mic,
  Monitor,
  Moon,
  Package,
  Scale,
  Shield,
  Smartphone,
  Sun,
  Terminal,
} from "lucide-react";
import { getHudTheme } from "../lib/themes";
import type { JarvisConfig } from "../types/jarvis";
import heroRenderImg from "../assets/images/jarvis_monochrome_hero_1796898293024.jpg";
import archNodesImg from "../assets/images/jarvis_architecture_nodes_1796898296211.jpg";

const MIRROR_ORIGIN = "https://ais-pre-vfbrbexnyg6wywymj2fs2x-835865545199.europe-west2.run.app";

async function probeHealthOrigin(baseOrigin: string): Promise<boolean> {
  try {
    const res = await fetch(`${baseOrigin}/api/health`, {
      method: "GET",
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface RepoInfo {
  license: string;
  github_repo_url: string;
  private_visibility: boolean;
  git_initialized: boolean;
  commit_sha: string;
  branch: string;
  windows_size_kb: number;
  linux_size_kb: number;
  android_exists?: boolean;
  android_apk_size_kb?: number;
  has_server_token: boolean;
}

export function PublicWebsitePage() {
  // Default ALWAYS starts in Pure Black & White dark mode; corner button toggles to Daylight Monochrome and back
  const [lightMode, setLightMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return window.localStorage.getItem("jarvis_website_light") === "1";
  });

  const [config, setConfig] = useState<JarvisConfig | null>(null);
  const [repoInfo, setRepoInfo] = useState<RepoInfo | null>(null);
  const [buildingTarget, setBuildingTarget] = useState<"linux" | "windows" | "android" | null>(null);
  const [downloadBase, setDownloadBase] = useState<string>("");
  const [mirrorStatus, setMirrorStatus] = useState<"checking" | "primary" | "mirror" | "offline">("checking");
  const [downloadNotice, setDownloadNotice] = useState<string | null>(null);

  const theme = getHudTheme(lightMode ? "minimal_light_paper" : "pure_black_and_white");
  const primaryBtnText = lightMode ? "#FFFFFF" : "#000000";

  useEffect(() => {
    document.documentElement.classList.toggle("dark", !lightMode);
    document.documentElement.style.backgroundColor = theme.bgBase;
    document.body.style.backgroundColor = theme.bgBase;
    document.body.style.color = theme.textPrimary;
    try {
      window.localStorage.setItem("jarvis_website_light", lightMode ? "1" : "0");
    } catch {
      // ignore storage errors
    }
  }, [lightMode, theme.bgBase, theme.textPrimary]);

  const resolveActiveBase = useCallback(async (): Promise<string | null> => {
    if (await probeHealthOrigin("")) {
      setDownloadBase("");
      setMirrorStatus("primary");
      return "";
    }
    if (await probeHealthOrigin(MIRROR_ORIGIN)) {
      setDownloadBase(MIRROR_ORIGIN);
      setMirrorStatus("mirror");
      return MIRROR_ORIGIN;
    }
    setMirrorStatus("offline");
    return null;
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const activeBase = await resolveActiveBase();
        const prefix = activeBase ?? "";
        const [cfgR, repoR] = await Promise.all([
          fetch(`${prefix}/api/config`),
          fetch(`${prefix}/api/repo/info`),
        ]);
        if (!alive) return;
        if (cfgR.ok) setConfig((await cfgR.json()) as JarvisConfig);
        if (repoR.ok) setRepoInfo((await repoR.json()) as RepoInfo);
      } catch {
        // Fallback smoothly with static showcase copy
      }
    })();
    return () => {
      alive = false;
    };
  }, [resolveActiveBase]);

  const refreshRepoInfo = async (prefixOverride?: string) => {
    try {
      const prefix = prefixOverride ?? downloadBase;
      const r = await fetch(`${prefix}/api/repo/info`);
      if (r.ok) setRepoInfo((await r.json()) as RepoInfo);
    } catch {
      // ignore
    }
  };

  const handleBuildPackage = async (target: "linux" | "windows" | "android") => {
    setBuildingTarget(target);
    setDownloadNotice(null);
    try {
      const activeBase = await resolveActiveBase();
      if (activeBase === null) {
        setDownloadNotice("Both primary and 24/7 mirror servers are temporarily restarting. Retrying automatically...");
        return;
      }
      const endpoint =
        target === "linux"
          ? "/api/packaging/appimage/build"
          : target === "windows"
          ? "/api/packaging/windows/build"
          : "/api/packaging/android/build";
      await fetch(`${activeBase}${endpoint}`, { method: "POST" });
      await refreshRepoInfo(activeBase);
    } finally {
      setBuildingTarget(null);
    }
  };

  const handleVerifiedDownload = async (
    event: MouseEvent<HTMLAnchorElement>,
    apiPath: string,
    filename: string
  ) => {
    event.preventDefault();
    setDownloadNotice(null);
    const activeBase = await resolveActiveBase();
    if (activeBase === null) {
      setDownloadNotice(
        "Download server is waking up. Please retry in a few seconds or launch from the live published URL."
      );
      return;
    }
    const resolvedUrl = `${activeBase}${apiPath}`;
    const link = document.createElement("a");
    link.href = resolvedUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const githubUrl =
    repoInfo?.github_repo_url?.trim() ||
    config?.ui.github_repo_url?.trim() ||
    "https://github.com/new?name=jarvis-mark-lvi&visibility=private";

  return (
    <div
      data-testid="public-website-root"
      data-theme-mode={lightMode ? "light" : "dark"}
      className="min-h-screen w-full transition-colors duration-200"
      style={{ backgroundColor: theme.bgBase, color: theme.textPrimary }}
    >
      {/* 3-Zone Editorial Navigation */}
      <header
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{ backgroundColor: `${theme.bgPanel}eb`, borderColor: theme.border }}
      >
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <a href="#top" className="flex items-center gap-3 shrink-0">
            <span
              className="w-8 h-8 rounded-md border flex items-center justify-center font-display text-xs font-bold"
              style={{
                borderColor: theme.borderStrong,
                backgroundColor: theme.bgCard,
                color: theme.accent,
              }}
            >
              J
            </span>
            <span
              className="font-display text-sm font-bold tracking-[0.26em] whitespace-nowrap"
              style={{ color: theme.textPrimary }}
            >
              JARVIS MARK LVI
            </span>
          </a>

          <nav className="hidden md:flex items-center gap-8 text-xs font-medium" style={{ color: theme.textMuted }}>
            <a href="#architecture" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Architecture
            </a>
            <a href="#downloads" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Windows & Linux
            </a>
            <a href="#source-mit" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              MIT & GitHub
            </a>
            <a href="#telemetry" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Core Specs
            </a>
          </nav>

          <a
            href="/"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold shrink-0 whitespace-nowrap transition-opacity hover:opacity-90"
            style={{ backgroundColor: theme.accent, color: primaryBtnText }}
          >
            Open Live HUD
            <ArrowUpRight className="w-3.5 h-3.5" />
          </a>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="max-w-7xl mx-auto px-6 pt-14 pb-20 border-b" style={{ borderColor: theme.border }}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-6 space-y-6">
            <div className="text-xs font-mono uppercase tracking-[0.22em]" style={{ color: theme.textMuted }}>
              Sovereign Desktop AI · Linux AppImage & Windows x64 · MIT License
            </div>
            <h1
              className="font-display text-4xl sm:text-5xl lg:text-[3.4rem] font-bold leading-[1.06] tracking-tight"
              style={{ color: theme.textPrimary }}
            >
              Private Intelligence. Native OS Control. Zero Noise.
            </h1>
            <p className="text-base sm:text-lg leading-relaxed max-w-xl" style={{ color: theme.textMuted }}>
              Built for uninterrupted voice dialogue, local GGUF inference, isolated sandbox scripting, and silent system-tray operation across Linux and Windows.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <a
                href="#downloads"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-md text-xs font-semibold transition-opacity hover:opacity-90"
                style={{ backgroundColor: theme.accent, color: primaryBtnText }}
              >
                <Download className="w-4 h-4" />
                Download Installers
              </a>
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="website-open-github-btn"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-md border text-xs font-semibold transition-colors hover:opacity-85"
                style={{
                  borderColor: theme.borderStrong,
                  backgroundColor: theme.bgCard,
                  color: theme.textPrimary,
                }}
              >
                <FolderGit2 className="w-4 h-4" />
                Open GitHub Page
                <ExternalLink className="w-3.5 h-3.5 opacity-70" />
              </a>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div
              className="rounded-xl border overflow-hidden"
              style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgPanel }}
            >
              <img
                src={heroRenderImg}
                alt="JARVIS MARK LVI Geodesic Acoustic Core Monochrome Render"
                className="w-full h-[320px] sm:h-[380px] object-cover block"
              />
              <div
                className="px-5 py-3.5 border-t flex items-center justify-between text-xs font-mono"
                style={{ borderColor: theme.border, backgroundColor: theme.bgPanel }}
              >
                <span style={{ color: theme.textPrimary }}>MARK LVI ACOUSTIC GEODESIC CORE</span>
                <span style={{ color: theme.textMuted }}>
                  {lightMode ? "DAYLIGHT MONOCHROME" : "PURE BLACK & WHITE"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Asymmetric Bento Engineering Grid */}
      <section
        id="architecture"
        className="max-w-7xl mx-auto px-6 py-20 border-b space-y-12"
        style={{ borderColor: theme.border }}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-end">
          <div className="lg:col-span-7 space-y-2">
            <div className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.textMuted }}>
              Phase 1 Core & Cognitive Engine
            </div>
            <h2 className="font-display text-3xl sm:text-4xl font-bold tracking-tight" style={{ color: theme.textPrimary }}>
              Unified Python core and Node runtime built identically for Linux and Windows.
            </h2>
          </div>
          <div className="lg:col-span-5 text-sm leading-relaxed" style={{ color: theme.textMuted }}>
            Three-tier inference switches seamlessly between deterministic Fast-Path reflexes, local GGUF endpoints, and Gemini cloud reasoning under a strict T0–T3 security matrix.
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Wide visual feature card */}
          <div
            className="lg:col-span-2 rounded-xl border overflow-hidden flex flex-col justify-between"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <img
              src={archNodesImg}
              alt="JARVIS Three-Tier Cognitive Router and Security Matrix Architecture"
              className="w-full h-60 object-cover border-b block"
              style={{ borderColor: theme.border }}
            />
            <div className="p-6 space-y-3">
              <div className="flex items-center gap-2 font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
                <Cpu className="w-5 h-5" />
                3-Tier Cognitive Router + Hermes Tool Extraction
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Explicitly honors Offline Only, Hybrid Automatic, and Online Priority routing. Local models run via strict loopback SSRF guards while preserving SQLite WAL conversation and long-term memory across restarts.
              </p>
            </div>
          </div>

          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-6"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <Mic className="w-6 h-6" style={{ color: theme.accent }} />
              <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
                Always-On 16kHz Voice Capture
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                AudioWorklet PCM capture paired with Analyser-driven MediaRecorder backup ensures every spoken command is normalized, transcribed, and dispatched immediately—paired with natural full-volume speech synthesis.
              </p>
            </div>
            <div className="border-t pt-4 font-mono text-xs space-y-1" style={{ borderColor: theme.border, color: theme.textMuted }}>
              <div>16 kHz RIFF WAV + WebM Dual Capture</div>
              <div>Adaptive Frequency & RMS Gate</div>
            </div>
          </div>

          <div
            className="rounded-xl border p-6 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Terminal className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Sandbox & Host OS Terminal
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Run isolated utilities in JARVIS&apos;s sandbox or inspect host files safely across POSIX and Windows NTFS paths, with Alternate Data Streams, UNC shares, and path traversal blocked at both TypeScript and Python layers.
            </p>
          </div>

          <div
            className="rounded-xl border p-6 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Shield className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Steam-Style Tray & Floating Orb
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Closing the desktop window hides JARVIS cleanly in the system tray while pinning a draggable quick orb for voice webpage summarization and incoming message auto-replies.
            </p>
          </div>

          <div
            className="rounded-xl border p-6 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Package className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Cloud Code Plugins & MCP
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Drag any folder or skill archive into Settings to register SKILL.md directives, slash commands, and MCP server tools dynamically without manual JSON wiring.
            </p>
          </div>
        </div>
      </section>

      {/* Windows, Linux & Browser Companion Downloads */}
      <section
        id="downloads"
        className="max-w-7xl mx-auto px-6 py-20 border-b space-y-10"
        style={{ borderColor: theme.border }}
      >
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2 max-w-2xl">
            <div className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.textMuted }}>
              Installers & Distribution
            </div>
            <h2 className="font-display text-3xl font-bold tracking-tight" style={{ color: theme.textPrimary }}>
              Desktop builds for Windows, Linux, Android, and browser overlay.
            </h2>
          </div>
          <div
            data-testid="download-mirror-status"
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border text-xs font-mono"
            style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              {mirrorStatus === "primary"
                ? "24/7 Primary & Mirror Online"
                : mirrorStatus === "mirror"
                ? "24/7 Cloud Mirror Active"
                : mirrorStatus === "offline"
                ? "Download Servers Reconnecting..."
                : "Verifying 24/7 Download Mirror..."}
            </span>
          </div>
        </div>

        {downloadNotice && (
          <div
            className="rounded-lg border px-4 py-3 text-xs font-mono"
            style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
          >
            {downloadNotice}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold">
                  <Monitor className="w-5 h-5" />
                  Windows x64 (.exe Builder Bundle)
                </span>
                <span className="font-mono text-xs tabular-nums" style={{ color: theme.textMuted }}>
                  {repoInfo?.windows_size_kb ? `${repoInfo.windows_size_kb} KB` : "Electron NSIS + Portable"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Includes Electron desktop wrapper, tray persistence, global shortcut binding, and <code className="font-mono">build_windows_exe.bat</code> for compiling native NSIS Setup & Portable executables.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={`${downloadBase}/api/packaging/windows/download`}
                download="JARVIS-MARK-LVI-Windows-Bundle.zip"
                data-testid="download-windows-btn"
                onClick={(e) => void handleVerifiedDownload(e, "/api/packaging/windows/download", "JARVIS-MARK-LVI-Windows-Bundle.zip")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnText }}
              >
                <Download className="w-3.5 h-3.5" />
                Download Windows Bundle
              </a>
              <button
                type="button"
                onClick={() => void handleBuildPackage("windows")}
                disabled={buildingTarget === "windows"}
                className="px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
              >
                {buildingTarget === "windows" ? "Building..." : "Rebuild Package"}
              </button>
            </div>
          </div>

          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold">
                  <HardDrive className="w-5 h-5" />
                  Linux x86_64 (.AppImage)
                </span>
                <span className="font-mono text-xs tabular-nums" style={{ color: theme.textMuted }}>
                  {repoInfo?.linux_size_kb ? `${repoInfo.linux_size_kb} KB` : "Self-Contained Run"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Portable Linux <code className="font-mono">.AppImage</code> pairing the local Express engine with PySide6 QtWebEngine system tray integration and <code className="font-mono">--background</code> mode.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={`${downloadBase}/api/packaging/appimage/download`}
                download="JARVIS-MARK-LVI-x86_64.AppImage"
                data-testid="download-appimage-btn"
                onClick={(e) => void handleVerifiedDownload(e, "/api/packaging/appimage/download", "JARVIS-MARK-LVI-x86_64.AppImage")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnText }}
              >
                <Download className="w-3.5 h-3.5" />
                Download .AppImage
              </a>
              <button
                type="button"
                onClick={() => void handleBuildPackage("linux")}
                disabled={buildingTarget === "linux"}
                className="px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
              >
                {buildingTarget === "linux" ? "Building..." : "Rebuild Package"}
              </button>
            </div>
          </div>

          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold">
                  <Smartphone className="w-5 h-5" />
                  Android Mobile (.apk)
                </span>
                <span className="font-mono text-[11px] tabular-nums" style={{ color: theme.textMuted }}>
                  {repoInfo?.android_apk_size_kb ? `${repoInfo.android_apk_size_kb} KB Signed APK` : "API 24–34"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Signed native Android <code className="font-mono">.apk</code> featuring a persistent foreground wake-lock service, boot auto-start, notification listener bridge, floating overlay orb, and All-Files storage permission.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href={`${downloadBase}/api/packaging/android/download`}
                download="JARVIS-MARK-LVI.apk"
                data-testid="download-apk-btn"
                onClick={(e) => void handleVerifiedDownload(e, "/api/packaging/android/download", "JARVIS-MARK-LVI.apk")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnText }}
              >
                <Download className="w-3.5 h-3.5" />
                Download Android .APK
              </a>
              <button
                type="button"
                onClick={() => void handleBuildPackage("android")}
                disabled={buildingTarget === "android"}
                className="px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
              >
                {buildingTarget === "android" ? "Building..." : "Rebuild .APK"}
              </button>
            </div>
          </div>

          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1.5 max-w-2xl">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold">
                  <Globe className="w-5 h-5" />
                  Browser Companion Overlay (Chrome Extension & Userscript)
                </span>
                <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                  Condense long articles from any browser tab or invoke voice summarization hands-free across Chrome, Edge, Brave, and Tampermonkey.
                </p>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <a
                  href={`${downloadBase}/api/browser-companion/chrome-extension.zip`}
                  download="jarvis-chrome-companion.zip"
                  onClick={(e) => void handleVerifiedDownload(e, "/api/browser-companion/chrome-extension.zip", "jarvis-chrome-companion.zip")}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                  style={{ backgroundColor: theme.accent, color: primaryBtnText }}
                >
                  <Download className="w-3.5 h-3.5" />
                  Chrome / Edge (.zip)
                </a>
                <a
                  href={`${downloadBase}/api/browser-companion/userscript`}
                  download="jarvis-browser-companion.user.js"
                  onClick={(e) => void handleVerifiedDownload(e, "/api/browser-companion/userscript", "jarvis-browser-companion.user.js")}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                  style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
                >
                  <Download className="w-3.5 h-3.5" />
                  Userscript (.user.js)
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Private GitHub Registration, MIT License & Complete Source Code */}
      <section
        id="source-mit"
        className="max-w-7xl mx-auto px-6 py-20 border-b space-y-8"
        style={{ borderColor: theme.border }}
      >
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-7 space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.textMuted }}>
              <Lock className="w-3.5 h-3.5" />
              Private Repository · MIT License
            </div>
            <h2 className="font-display text-3xl font-bold tracking-tight">
              Full source code licensed under MIT, ready for private GitHub hosting.
            </h2>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Includes the React + TypeScript HUD, Express server, Phase 1 Python <code className="font-mono">jarvis_core</code> package (<code className="font-mono">pyproject.toml</code>), packaging manifests, and root <code className="font-mono">LICENSE</code> file.
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnText }}
              >
                <FolderGit2 className="w-4 h-4" />
                Open GitHub Page
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
              <a
                href={`${downloadBase}/api/source-zip`}
                download="jarvis-source-code.zip"
                data-testid="download-source-zip-btn"
                onClick={(e) => void handleVerifiedDownload(e, "/api/source-zip", "jarvis-source-code.zip")}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
              >
                <Download className="w-4 h-4" />
                Download Complete Source (.zip)
              </a>
            </div>
          </div>

          <div
            id="telemetry"
            className="lg:col-span-5 rounded-xl border p-6 space-y-4 font-mono text-xs"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: theme.border }}>
              <span className="font-semibold">REPOSITORY MANIFEST</span>
              <span className="inline-flex items-center gap-1" style={{ color: theme.textMuted }}>
                <Scale className="w-3.5 h-3.5" />
                {repoInfo?.license || "MIT"}
              </span>
            </div>
            <div className="space-y-2.5">
              <div className="flex justify-between gap-4">
                <span style={{ color: theme.textMuted }}>Visibility</span>
                <span>Private Repository</span>
              </div>
              <div className="flex justify-between gap-4">
                <span style={{ color: theme.textMuted }}>Python Core</span>
                <span>jarvis_core (pyproject.toml)</span>
              </div>
              <div className="flex justify-between gap-4">
                <span style={{ color: theme.textMuted }}>Git Branch / SHA</span>
                <span className="tabular-nums">
                  {repoInfo?.git_initialized
                    ? `${repoInfo.branch} (${repoInfo.commit_sha.slice(0, 7)})`
                    : "Initialized cleanly"}
                </span>
              </div>
              <div className="flex justify-between gap-4">
                <span style={{ color: theme.textMuted }}>OS Support</span>
                <span>Linux x86_64 · Windows x64</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Editorial Footer */}
      <footer className="py-8 px-6" style={{ backgroundColor: theme.bgPanel }}>
        <div
          className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs font-mono"
          style={{ color: theme.textMuted }}
        >
          <span>JARVIS MARK LVI · MIT LICENSE · PURE BLACK & DAYLIGHT MONOCHROME</span>
          <div className="flex items-center gap-5">
            <a href={githubUrl} target="_blank" rel="noopener noreferrer" className="hover:underline" style={{ color: theme.textPrimary }}>
              GitHub Page
            </a>
            <a href="/" className="hover:underline" style={{ color: theme.textPrimary }}>
              Launch HUD
            </a>
          </div>
        </div>
      </footer>

      {/* Small Fixed Corner Theme Toggle Button (Switches Pure Black <-> Daylight Monochrome) */}
      <button
        type="button"
        data-testid="website-theme-corner-toggle"
        onClick={() => setLightMode((v) => !v)}
        aria-label={lightMode ? "Switch website to Pure Black dark mode" : "Switch website to Daylight Monochrome light mode"}
        title={lightMode ? "Switch to Pure Black (Dark)" : "Switch to Daylight Monochrome (Light)"}
        className="fixed bottom-5 right-5 z-50 h-9 px-3 rounded-lg border shadow-lg inline-flex items-center gap-1.5 text-[11px] font-mono font-semibold transition-transform hover:scale-105 cursor-pointer"
        style={{
          backgroundColor: theme.bgPanel,
          borderColor: theme.borderStrong,
          color: theme.textPrimary,
        }}
      >
        {lightMode ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
        <span>{lightMode ? "DARK" : "LIGHT"}</span>
      </button>
    </div>
  );
}
