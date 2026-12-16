import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Bug,
  Cpu,
  Download,
  Globe,
  HardDrive,
  Layers,
  Mic,
  Monitor,
  Shield,
  Smartphone,
  Terminal,
  X,
} from "lucide-react";
import { HUD_THEMES, type HudTheme } from "../lib/themes";
import type { JarvisConfig } from "../types/jarvis";

interface WebsiteViewProps {
  config: JarvisConfig;
  theme: HudTheme;
  onExitWebsite: () => void;
  onSelectTheme: (themeId: string) => void;
  onOpenSettingsTab: (tab: "providers" | "plugins" | "web_explorer" | "os_assistant") => void;
}

interface BuildArtifactState {
  linuxBuilt: boolean;
  linuxSizeKb: number;
  windowsBuilt: boolean;
  windowsSizeKb: number;
  androidBuilt: boolean;
  androidSizeKb: number;
}

export function WebsiteView({
  config,
  theme,
  onExitWebsite,
  onSelectTheme,
  onOpenSettingsTab,
}: WebsiteViewProps) {
  const [artifacts, setArtifacts] = useState<BuildArtifactState>({
    linuxBuilt: false,
    linuxSizeKb: 0,
    windowsBuilt: false,
    windowsSizeKb: 0,
    androidBuilt: false,
    androidSizeKb: 0,
  });

  const [bugModalOpen, setBugModalOpen] = useState(false);
  const [bugTarget, setBugTarget] = useState("linux_appimage");
  const [bugTitle, setBugTitle] = useState("");
  const [bugDetails, setBugDetails] = useState("");
  const [bugSubmitting, setBugSubmitting] = useState(false);
  const [bugFeedback, setBugFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const [linR, winR, apkR] = await Promise.all([
          fetch("/api/packaging/appimage/info"),
          fetch("/api/packaging/windows/info"),
          fetch("/api/packaging/android/info"),
        ]);
        if (!mounted) return;
        const lin = await linR.json();
        const win = await winR.json();
        const apk = await apkR.json();
        setArtifacts({
          linuxBuilt: Boolean(lin.exists),
          linuxSizeKb: Math.round((lin.size_bytes || 0) / 1024),
          windowsBuilt: Boolean(win.exists),
          windowsSizeKb: Math.round((win.size_bytes || 0) / 1024),
          androidBuilt: Boolean(apk.exists),
          androidSizeKb: Math.round((apk.size_bytes || 0) / 1024),
        });
      } catch {
        // ignore transient network fetch
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const openBugModal = (target: string) => {
    setBugTarget(target);
    setBugFeedback(null);
    setBugModalOpen(true);
  };

  const handleSubmitBug = async (e: FormEvent) => {
    e.preventDefault();
    if (!bugTitle.trim() || !bugDetails.trim()) {
      setBugFeedback({ ok: false, text: "Please fill out both bug summary and details." });
      return;
    }
    setBugSubmitting(true);
    setBugFeedback(null);
    try {
      const r = await fetch("/api/bugs/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: bugTarget,
          title: bugTitle.trim(),
          details: bugDetails.trim(),
        }),
      });
      const data = await r.json();
      if (!r.ok || data.error) {
        setBugFeedback({ ok: false, text: data.error || "Unable to submit bug report." });
      } else {
        setBugFeedback({ ok: true, text: `Report ${data.report?.id || "saved"} submitted.` });
        setBugTitle("");
        setBugDetails("");
      }
    } catch (err) {
      setBugFeedback({ ok: false, text: String(err) });
    } finally {
      setBugSubmitting(false);
    }
  };

  const primaryBtnTextColor = theme.isLight ? "#FFFFFF" : "#09090B";

  return (
    <div
      data-testid="jarvis-website-view"
      className="h-full w-full overflow-y-auto scroll-smooth"
      style={{ backgroundColor: theme.bgBase, color: theme.textPrimary }}
    >
      {/* Zone 1 - Brand | Zone 2 - 4 Single-Line Links | Zone 3 - Return CTA */}
      <nav
        className="sticky top-0 z-30 border-b backdrop-blur-md"
        style={{ backgroundColor: `${theme.bgPanel}eb`, borderColor: theme.border }}
      >
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 shrink-0">
            <div
              className="w-8 h-8 rounded-md border flex items-center justify-center font-display text-xs font-bold"
              style={{ borderColor: theme.borderStrong, color: theme.accent, backgroundColor: theme.bgCard }}
            >
              J
            </div>
            <span
              className="font-display text-sm font-bold tracking-[0.26em] whitespace-nowrap"
              style={{ color: theme.textPrimary }}
            >
              JARVIS MARK LVI
            </span>
          </div>

          <div className="hidden md:flex items-center gap-8 text-xs font-medium" style={{ color: theme.textMuted }}>
            <a href="#site-architecture" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Architecture
            </a>
            <a href="#site-plugins" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Plugins & Terminal
            </a>
            <a href="#site-downloads" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Desktop Builds
            </a>
            <a href="#site-themes" className="whitespace-nowrap hover:opacity-100 transition-opacity">
              Monochrome & Themes
            </a>
          </div>

          <button
            type="button"
            data-testid="website-return-hud-btn"
            onClick={onExitWebsite}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-md text-xs font-semibold shrink-0 whitespace-nowrap transition-opacity hover:opacity-90"
            style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to HUD
          </button>
        </div>
      </nav>

      {/* Editorial Hero */}
      <section className="max-w-7xl mx-auto px-6 pt-16 pb-20 border-b" style={{ borderColor: theme.border }}>
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="text-xs font-mono uppercase tracking-[0.22em]" style={{ color: theme.accent }}>
              Local-First Desktop AI Co-Pilot · Windows & Linux
            </div>
            <h1
              className="font-display text-4xl sm:text-5xl lg:text-[3.5rem] font-bold leading-[1.08] tracking-tight"
              style={{ color: theme.textPrimary }}
            >
              Sovereign Voice, Sandbox Control & Background Intelligence.
            </h1>
            <p className="text-base sm:text-lg leading-relaxed max-w-2xl" style={{ color: theme.textMuted }}>
              Built to stay out of your way until summoned. Talk naturally through a clean 16kHz PCM voice pipeline, drop Cloud Code skill packs straight onto your workspace, run sandboxed or host commands inside an integrated terminal, and keep JARVIS tucked neatly in your Windows or Linux system tray.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <a
                href="#site-downloads"
                className="inline-flex items-center gap-2 px-5 py-3 rounded-md text-xs font-semibold transition-opacity hover:opacity-90"
                style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
              >
                <Download className="w-4 h-4" />
                Download Windows & Linux Builds
              </a>
              <button
                type="button"
                onClick={onExitWebsite}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-md border text-xs font-semibold transition-colors"
                style={{
                  borderColor: theme.borderStrong,
                  backgroundColor: theme.bgCard,
                  color: theme.textPrimary,
                }}
              >
                Open Live HUD Workspace
              </button>
            </div>
          </div>

          <div className="lg:col-span-5">
            <div
              className="rounded-xl border p-6 space-y-5"
              style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: theme.border }}>
                <span className="font-display text-sm font-semibold tracking-wider" style={{ color: theme.textPrimary }}>
                  SYSTEM WORKSPACE SNAPSHOT
                </span>
                <span className="font-mono text-[11px]" style={{ color: theme.accent }}>
                  {config.providers.routing_mode.replace("_", " ").toUpperCase()}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border p-3 space-y-1" style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}>
                  <div className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                    Active Local Core
                  </div>
                  <div className="font-semibold truncate" style={{ color: theme.textPrimary }}>
                    {config.providers.active_local_model}
                  </div>
                </div>
                <div className="rounded-lg border p-3 space-y-1" style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}>
                  <div className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                    Active Visual Theme
                  </div>
                  <div className="font-semibold truncate" style={{ color: theme.textPrimary }}>
                    {theme.name}
                  </div>
                </div>
                <div className="rounded-lg border p-3 space-y-1" style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}>
                  <div className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                    Voice Delivery
                  </div>
                  <div className="font-semibold" style={{ color: theme.textPrimary }}>
                    {config.voice.fast_whispering_enabled ? "Quiet Room" : "Natural Full-Volume"}
                  </div>
                </div>
                <div className="rounded-lg border p-3 space-y-1" style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}>
                  <div className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                    Floating Companion
                  </div>
                  <div className="font-semibold" style={{ color: theme.textPrimary }}>
                    {config.ui.floating_orb_enabled ? "Pinned On Screen" : "Hidden"}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Asymmetric Bento Architecture Grid */}
      <section id="site-architecture" className="max-w-7xl mx-auto px-6 py-20 border-b space-y-10" style={{ borderColor: theme.border }}>
        <div className="max-w-2xl space-y-2">
          <div className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.accent }}>
            Core Engineering
          </div>
          <h2 className="font-display text-3xl font-bold tracking-tight" style={{ color: theme.textPrimary }}>
            Every subsystem rebuilt for clarity, control, and zero latency waste.
          </h2>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Wide Anchor Bento Card */}
          <div
            className="lg:col-span-2 rounded-xl border p-7 flex flex-col justify-between gap-6"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <Mic className="w-6 h-6" style={{ color: theme.accent }} />
              <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
                Deterministic Audio Pipeline & Natural Human Voice
              </h3>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Dedicated 16kHz RIFF WAV capture with Web Audio gain normalization, automatic silence gating, browser speech backup, and full-volume TTS output without muddied whispering defaults. Speak continuously or push-to-talk without dropped phrases.
              </p>
            </div>
            <div className="flex flex-wrap gap-3 pt-2 border-t text-xs font-mono" style={{ borderColor: theme.border, color: theme.textPrimary }}>
              <button
                type="button"
                onClick={() => onOpenSettingsTab("providers")}
                className="px-3 py-1.5 rounded border hover:opacity-80"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
              >
                Configure Cloud & Local Routing →
              </button>
              <button
                type="button"
                onClick={() => onOpenSettingsTab("web_explorer")}
                className="px-3 py-1.5 rounded border hover:opacity-80"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard }}
              >
                Browse Recommended GGUF Models →
              </button>
            </div>
          </div>

          <div
            className="rounded-xl border p-7 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Cpu className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              True Switching Modes
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Switch explicitly between Offline Only, Hybrid Automatic, and Online Priority. Selecting Offline Only clears network escalation immediately and routes exclusively through your downloaded local AI runtime.
            </p>
          </div>

          <div
            id="site-plugins"
            className="rounded-xl border p-7 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Layers className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Drag-and-Drop Cloud Code Plugins
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Drop folders or manifests (.claude-plugin/plugin.json, .mcp.json, SKILL.md, commands/*.md) directly onto the Plugins tab. JARVIS extracts tool definitions, validates commands, and injects active skills into reasoning.
            </p>
            <button
              type="button"
              onClick={() => onOpenSettingsTab("plugins")}
              className="text-xs font-mono underline underline-offset-4 pt-1"
              style={{ color: theme.accent }}
            >
              Open Plugins Dropzone
            </button>
          </div>

          <div
            className="rounded-xl border p-7 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Terminal className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Isolated Sandbox + Host PC Terminal
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Run isolated scripts inside JARVIS&apos;s private sandbox folder or toggle to Host PC mode to inspect hardware, manage apps, and execute structured shell commands right from the right-hand TERM tab.
            </p>
          </div>

          <div
            className="rounded-xl border p-7 space-y-3"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <Shield className="w-6 h-6" style={{ color: theme.accent }} />
            <h3 className="font-display text-xl font-semibold" style={{ color: theme.textPrimary }}>
              Persistent Memory & Steam-Style Tray
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
              Facts, paths, and preferences distill automatically into SQLite long-term memory. Closing the desktop shell hides JARVIS into your Windows or Linux tray while the draggable browser orb stays one click away.
            </p>
          </div>
        </div>
      </section>

      {/* Downloads: Windows .exe Bundle, Linux AppImage, Browser Companion, Source */}
      <section id="site-downloads" className="max-w-7xl mx-auto px-6 py-20 border-b space-y-10" style={{ borderColor: theme.border }}>
        <div className="max-w-2xl space-y-2">
          <div className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.accent }}>
            Installers & Extensions
          </div>
          <h2 className="font-display text-3xl font-bold tracking-tight" style={{ color: theme.textPrimary }}>
            Desktop packages for Windows, Linux, and your browser.
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {/* Windows .exe Builder Bundle */}
          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold" style={{ color: theme.textPrimary }}>
                  <Monitor className="w-5 h-5" style={{ color: theme.accent }} />
                  Windows (.exe Setup & Portable)
                </span>
                <span className="font-mono text-[11px]" style={{ color: theme.textMuted }}>
                  {artifacts.windowsBuilt ? `${artifacts.windowsSizeKb} KB ZIP` : "Electron x64"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Complete Electron + electron-builder package preconfigured with Windows System Tray persistence (Steam-style minimize-to-tray), global shortcut <code className="font-mono">Ctrl+Shift+Space</code>, NSIS Setup <code className="font-mono">.exe</code>, and Portable <code className="font-mono">.exe</code> build scripts. Unzip on Windows and run <code className="font-mono">build_windows_exe.bat</code> to compile native PE executables.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/packaging/windows/download"
                download="JARVIS-MARK-LVI-Windows-Bundle.zip"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
              >
                <Download className="w-3.5 h-3.5" />
                Download Windows Bundle (.zip)
              </a>
              <button
                type="button"
                onClick={() => openBugModal("windows_bundle")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Bug className="w-3.5 h-3.5" />
                Report Any Bugs
              </button>
            </div>
          </div>

          {/* Linux .AppImage */}
          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold" style={{ color: theme.textPrimary }}>
                  <HardDrive className="w-5 h-5" style={{ color: theme.accent }} />
                  Linux Desktop (.AppImage)
                </span>
                <span className="font-mono text-[11px]" style={{ color: theme.textMuted }}>
                  {artifacts.linuxBuilt ? `${artifacts.linuxSizeKb} KB AppImage` : "x86_64 ELF/Run"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Self-contained Linux <code className="font-mono">.AppImage</code> bundling a native compiled C++17 X11/Cairo + PulseAudio desktop binary (<code className="font-mono">jarvis-desktop</code>) paired with the local Node/SQLite core—zero WebKit or browser runtime required, compatible across Ubuntu LTS and Arch Linux, with <code className="font-mono">--background</code> daemon mode.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/packaging/appimage/download"
                download="JARVIS-MARK-LVI-x86_64.AppImage"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
              >
                <Download className="w-3.5 h-3.5" />
                Download .AppImage
              </a>
              <button
                type="button"
                onClick={() => openBugModal("linux_appimage")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Bug className="w-3.5 h-3.5" />
                Report Any Bugs
              </button>
            </div>
          </div>

          {/* Android Mobile (.apk) */}
          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-2 font-display text-lg font-semibold" style={{ color: theme.textPrimary }}>
                  <Smartphone className="w-5 h-5" style={{ color: theme.accent }} />
                  Android Mobile App (.apk)
                </span>
                <span className="font-mono text-[11px]" style={{ color: theme.textMuted }}>
                  {artifacts.androidBuilt ? `${artifacts.androidSizeKb} KB Signed APK` : "API 24–34"}
                </span>
              </div>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Signed native Android <code className="font-mono">.apk</code> with persistent wake-lock background foreground service, boot auto-start, notification listener bridge, floating orb overlay, and All-Files storage permission.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/packaging/android/download"
                download="JARVIS-MARK-LVI.apk"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
              >
                <Download className="w-3.5 h-3.5" />
                Download Android .APK
              </a>
              <button
                type="button"
                onClick={() => openBugModal("android_apk")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Bug className="w-3.5 h-3.5" />
                Report Any Bugs
              </button>
            </div>
          </div>

          {/* Browser Companion Extension */}
          <div
            className="rounded-xl border p-6 flex flex-col justify-between gap-5"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="space-y-3">
              <span className="inline-flex items-center gap-2 font-display text-lg font-semibold" style={{ color: theme.textPrimary }}>
                <Globe className="w-5 h-5" style={{ color: theme.accent }} />
                Browser Companion Extension & Userscript
              </span>
              <p className="text-sm leading-relaxed" style={{ color: theme.textMuted }}>
                Places a movable corner or center floating JARVIS badge inside external websites (Chrome, Edge, Brave, or Tampermonkey). Drag it anywhere, click to condense long articles, or trigger hands-free with <code className="font-mono">“summarize for me this page”</code>.
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5">
              <a
                href="/api/browser-companion/chrome-extension.zip"
                download="jarvis-chrome-companion.zip"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md text-xs font-semibold"
                style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
              >
                <Download className="w-3.5 h-3.5" />
                Chrome / Edge Extension (.zip)
              </a>
              <a
                href="/api/browser-companion/userscript"
                download="jarvis-browser-companion.user.js"
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Download className="w-3.5 h-3.5" />
                Userscript (.user.js)
              </a>
              <button
                type="button"
                onClick={() => openBugModal("browser_companion")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md border text-xs font-semibold"
                style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Bug className="w-3.5 h-3.5" />
                Report Any Bugs
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Theme Switcher Showcase (Including Pure Black & White / Daylight Monochrome) */}
      <section id="site-themes" className="max-w-7xl mx-auto px-6 py-20 space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-2">
            <div className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.accent }}>
              20 Synchronized Palettes
            </div>
            <h2 className="font-display text-3xl font-bold tracking-tight" style={{ color: theme.textPrimary }}>
              Switch between Zero-Blue Monochrome and Full Dark/Light Studio Themes.
            </h2>
          </div>
          <span className="text-xs font-mono" style={{ color: theme.textMuted }}>
            Active: {theme.name}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
          {HUD_THEMES.map((t) => {
            const active = t.id === config.ui.theme_id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => onSelectTheme(t.id)}
                className="rounded-lg border p-3 text-left transition-colors"
                style={{
                  backgroundColor: t.bgPanel,
                  borderColor: active ? theme.accent : theme.border,
                  color: t.textPrimary,
                }}
              >
                <div className="flex items-center justify-between mb-2">
                  <div className="flex items-center gap-1">
                    <span className="w-3 h-3 rounded-sm border border-black/20" style={{ backgroundColor: t.bgBase }} />
                    <span className="w-3 h-3 rounded-sm border border-black/20" style={{ backgroundColor: t.accent }} />
                  </div>
                  {t.isLight && (
                    <span className="text-[9px] font-mono uppercase" style={{ color: t.textMuted }}>
                      Light
                    </span>
                  )}
                </div>
                <div className="text-xs font-semibold truncate">{t.name}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t py-8 px-6" style={{ borderColor: theme.border, backgroundColor: theme.bgPanel }}>
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs" style={{ color: theme.textMuted }}>
          <span className="font-mono">JARVIS MARK LVI · Local-First Cross-Platform Desktop Workspace</span>
          <button
            type="button"
            onClick={onExitWebsite}
            className="font-mono underline underline-offset-4"
            style={{ color: theme.accent }}
          >
            Back to Interactive HUD
          </button>
        </div>
      </footer>

      {bugModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm">
          <div
            className="w-full max-w-lg rounded-xl border p-6 space-y-4 shadow-2xl"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.borderStrong, color: theme.textPrimary }}
          >
            <div className="flex items-center justify-between border-b pb-3" style={{ borderColor: theme.border }}>
              <div className="flex items-center gap-2 font-display text-base font-semibold">
                <Bug className="w-4 h-4" />
                Report Any Bugs
              </div>
              <button type="button" onClick={() => setBugModalOpen(false)} className="p-1 rounded hover:opacity-75">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={(e) => void handleSubmitBug(e)} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="site-bug-target" className="text-xs font-mono" style={{ color: theme.textMuted }}>
                  Affected Area
                </label>
                <select
                  id="site-bug-target"
                  value={bugTarget}
                  onChange={(e) => setBugTarget(e.target.value)}
                  className="w-full rounded-md border px-3 py-2 text-xs"
                  style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
                >
                  <option value="linux_appimage">Linux x86_64 (.AppImage)</option>
                  <option value="windows_bundle">Windows x64 Bundle (.zip)</option>
                  <option value="android_apk">Android Mobile (.apk)</option>
                  <option value="browser_companion">Browser Companion</option>
                  <option value="general">Live HUD</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="site-bug-title" className="text-xs font-mono" style={{ color: theme.textMuted }}>
                  Summary
                </label>
                <input
                  id="site-bug-title"
                  type="text"
                  value={bugTitle}
                  onChange={(e) => setBugTitle(e.target.value)}
                  placeholder="Short description of the issue"
                  className="w-full rounded-md border px-3 py-2 text-xs"
                  style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="site-bug-details" className="text-xs font-mono" style={{ color: theme.textMuted }}>
                  Details
                </label>
                <textarea
                  id="site-bug-details"
                  rows={4}
                  value={bugDetails}
                  onChange={(e) => setBugDetails(e.target.value)}
                  placeholder="Steps to reproduce..."
                  className="w-full rounded-md border px-3 py-2 text-xs"
                  style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.textPrimary }}
                />
              </div>
              {bugFeedback && (
                <div
                  className="rounded-md border px-3 py-2 text-xs font-mono"
                  style={{
                    borderColor: bugFeedback.ok ? "#10b981" : "#f43f5e",
                    backgroundColor: theme.bgCard,
                    color: bugFeedback.ok ? "#34d399" : "#fb7185",
                  }}
                >
                  {bugFeedback.text}
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setBugModalOpen(false)}
                  className="px-4 py-2 rounded-md border text-xs font-semibold"
                  style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard }}
                >
                  Close
                </button>
                <button
                  type="submit"
                  disabled={bugSubmitting}
                  className="px-4 py-2 rounded-md text-xs font-semibold disabled:opacity-50"
                  style={{ backgroundColor: theme.accent, color: primaryBtnTextColor }}
                >
                  {bugSubmitting ? "Sending..." : "Submit Report"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
