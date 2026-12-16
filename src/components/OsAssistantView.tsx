import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Bell,
  Copy,
  Download,
  Gamepad2,
  Languages,
  Package,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  Volume2,
} from "lucide-react";
import { playVoiceChangerTestSound, speakJarvisReply } from "../lib/audioEngine";
import { SUPPORTED_LANGUAGES } from "../lib/i18n";
import type {
  AppLanguage,
  AppLifecycleEvent,
  DependencyStatusItem,
  GameOptimizationProfile,
  JarvisConfig,
  OsNotificationItem,
  VoiceChangerPreset,
} from "../types/jarvis";

interface OsAssistantViewProps {
  config: JarvisConfig;
  accentColor: string;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
}

interface AppImageInfo {
  exists: boolean;
  filename: string;
  size_bytes: number;
  sha256: string;
  built_at: string;
  packaging_files: string[];
}

interface WindowsBundleInfo {
  exists: boolean;
  filename: string;
  size_bytes: number;
  sha256: string;
  built_at: string;
  host_os: string;
  targets: string[];
  packaging_files: string[];
  note: string;
}

interface AndroidApkInfo {
  exists: boolean;
  filename: string;
  size_bytes: number;
  sha256: string;
  built_at: string;
  package_name: string;
  version_name: string;
  min_sdk: number;
  target_sdk: number;
  permissions_summary: string[];
  packaging_files: string[];
  note: string;
}

interface AndroidNativeBridge {
  getPermissionsStatus?: () => string;
  requestFullPermissions?: () => void;
  openNotificationListenerAccess?: () => void;
  openAllFilesAccess?: () => void;
  openOverlayAccess?: () => void;
  openBatteryExemption?: () => void;
  startBackgroundCore?: () => void;
  toggleFloatingOrb?: (show: boolean) => boolean;
  getPhoneNotificationsJson?: () => string;
}

export function OsAssistantView({ config, accentColor, onUpdateConfig }: OsAssistantViewProps) {
  const [appEvents, setAppEvents] = useState<AppLifecycleEvent[]>([]);
  const [runningApps, setRunningApps] = useState<Array<{ pid: number; app: string }>>([]);
  const [notifications, setNotifications] = useState<OsNotificationItem[]>([]);
  const [autoReplyConfig, setAutoReplyConfig] = useState({
    enabled: true,
    voice_readout: true,
    voice_auto_reply: false,
    custom_reply_template: "I am currently focused at my workstation; JARVIS logged your message.",
  });
  const [deps, setDeps] = useState<DependencyStatusItem[]>([]);
  const [depNote, setDepNote] = useState("");
  const [games, setGames] = useState<GameOptimizationProfile[]>([]);
  const [selectedGameId, setSelectedGameId] = useState("cs2");
  const [gamePreset, setGamePreset] = useState<GameOptimizationProfile["preset"]>("Balanced Quality");

  // Translate state
  const [translateInput, setTranslateInput] = useState("Hello friend, check my computer temperature and open Blender.");
  const [translateTarget, setTranslateTarget] = useState<AppLanguage>("ary");
  const [translatedText, setTranslatedText] = useState("");
  const [translateProvider, setTranslateProvider] = useState("");

  // Linux AppImage, Windows .exe Bundle & Android APK state
  const [appImageInfo, setAppImageInfo] = useState<AppImageInfo | null>(null);
  const [buildingAppImage, setBuildingAppImage] = useState(false);
  const [winBundleInfo, setWinBundleInfo] = useState<WindowsBundleInfo | null>(null);
  const [buildingWinBundle, setBuildingWinBundle] = useState(false);
  const [androidApkInfo, setAndroidApkInfo] = useState<AndroidApkInfo | null>(null);
  const [buildingAndroidApk, setBuildingAndroidApk] = useState(false);
  const [androidBridgeStatus, setAndroidBridgeStatus] = useState<Record<string, boolean> | null>(null);

  const refreshAndroidBridge = useCallback(() => {
    try {
      const bridge = (window as unknown as { JarvisAndroid?: AndroidNativeBridge }).JarvisAndroid;
      if (bridge?.getPermissionsStatus) {
        setAndroidBridgeStatus(JSON.parse(bridge.getPermissionsStatus()) as Record<string, boolean>);
      }
    } catch {
      // not running inside native Android APK shell
    }
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [evR, notifR, depR, gameR, pkgR, winR, apkR] = await Promise.all([
        fetch("/api/apps/events"),
        fetch("/api/notifications"),
        fetch("/api/dependencies/status"),
        fetch(`/api/games/profiles?preset=${encodeURIComponent(gamePreset)}`),
        fetch("/api/packaging/appimage/info"),
        fetch("/api/packaging/windows/info"),
        fetch("/api/packaging/android/info"),
      ]);
      const evD = await evR.json();
      setAppEvents(evD.events || []);
      setRunningApps(evD.running_apps || []);

      const notifD = await notifR.json();
      setNotifications(notifD.notifications || []);
      if (notifD.config) setAutoReplyConfig(notifD.config);

      const depD = await depR.json();
      setDeps(depD.dependencies || []);

      const gameD = await gameR.json();
      setGames(gameD.profiles || []);

      setAppImageInfo(await pkgR.json());
      setWinBundleInfo(await winR.json());
      setAndroidApkInfo(await apkR.json());

      refreshAndroidBridge();
    } catch {
      // ignore transient poll
    }
  }, [gamePreset, refreshAndroidBridge]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleTranslate = async () => {
    const resp = await fetch("/api/translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: translateInput, target: translateTarget }),
    });
    const data = await resp.json();
    setTranslatedText(data.translated || "");
    setTranslateProvider(data.provider || "");
  };

  const selectedGame = games.find((g) => g.id === selectedGameId) || games[0];

  return (
    <div data-testid="os-assistant-view" className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-lg font-semibold text-slate-100">
            Cross-Platform OS Suite, Windows & Linux Builds & Browser Companion
          </h3>
          <p className="text-xs text-slate-400">
            Monitor open/close processes, auto-answer Windows & Linux messages, package Linux .AppImage & Windows .exe bundles, and attach the browser extension.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-white/15 text-xs text-slate-200"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* 1. Voice Changer, Calls & Fast Whispering + Notification Auto-Responder */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-100">
            <span className="flex items-center gap-1.5">
              <PhoneCall className="w-4 h-4" style={{ color: accentColor }} />
              Voice Calls, DSP Voice Changer & Fast Whispering
            </span>
            <label className="inline-flex items-center gap-1.5 text-[11px] font-normal text-slate-300">
              <input
                type="checkbox"
                checked={Boolean(config.voice.fast_whispering_enabled)}
                onChange={(e) =>
                  void onUpdateConfig({ voice: { ...config.voice, fast_whispering_enabled: e.target.checked } })
                }
                className="accent-cyan-400"
              />
              Fast Whispering
            </label>
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {(
              [
                { id: "normal", label: "Natural" },
                { id: "deep_jarvis", label: "Deep AI" },
                { id: "cyber_synth", label: "Synth" },
                { id: "comms_radio", label: "Comms" },
                { id: "high_pitch", label: "Bright" },
              ] as Array<{ id: VoiceChangerPreset; label: string }>
            ).map((p) => {
              const active = config.voice.voice_changer_preset === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    void onUpdateConfig({ voice: { ...config.voice, voice_changer_preset: p.id } })
                  }
                  className="py-1.5 rounded border text-[10px] font-mono"
                  style={{
                    borderColor: active ? accentColor : "rgba(255,255,255,0.12)",
                    backgroundColor: active ? `${accentColor}22` : "transparent",
                    color: active ? accentColor : "#CBD5E1",
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => {
              playVoiceChangerTestSound(
                config.voice.voice_changer_preset || "normal",
                config.voice.tts_speed,
                config.voice.tts_pitch
              );
              speakJarvisReply(
                config.ui.language === "ary"
                  ? "السلام عليكم، نظام الصوت خدام مزيان"
                  : "Voice changer and comms modulation calibrated.",
                {
                  enabled: true,
                  rate: config.voice.tts_speed,
                  pitch: config.voice.tts_pitch,
                  changer: config.voice.voice_changer_preset,
                  fastWhisper: config.voice.fast_whispering_enabled,
                  lang: config.ui.language,
                }
              );
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs"
            style={{
              borderColor: `${accentColor}66`,
              backgroundColor: `${accentColor}1a`,
              color: accentColor,
            }}
          >
            <Volume2 className="w-3.5 h-3.5" /> Test Voice Changer Call Output
          </button>
        </div>

        {/* Notifications Auto-Responder */}
        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-100">
            <span className="flex items-center gap-1.5">
              <Bell className="w-4 h-4" style={{ color: accentColor }} />
              Notification Listener & Auto-Responder
            </span>
            <button
              type="button"
              onClick={async () => {
                await fetch("/api/notifications/push", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    app: "Signal / Mail",
                    sender: "Engineering Team",
                    summary: "Build review ready",
                    body: "Can you verify the 3D hologram patch?",
                  }),
                });
                void loadAll();
              }}
              className="px-2 py-0.5 rounded border border-white/15 text-[10px] font-mono text-slate-300"
            >
              Simulate Incoming Alert
            </button>
          </div>
          <input
            type="text"
            value={autoReplyConfig.custom_reply_template}
            onChange={(e) => setAutoReplyConfig({ ...autoReplyConfig, custom_reply_template: e.target.value })}
            onBlur={() =>
              void fetch("/api/notifications/config", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(autoReplyConfig),
              })
            }
            className="w-full bg-black/60 border border-white/15 rounded px-2.5 py-1 text-[11px] text-slate-200"
          />
          <div className="max-h-24 overflow-y-auto space-y-1 text-[10px] font-mono">
            {notifications.slice(0, 4).map((n) => (
              <div key={n.id} className="rounded border border-white/10 bg-black/40 p-1.5 text-slate-300">
                <span className="text-cyan-300">{n.sender}</span> ({n.app}): {n.summary}
                {n.auto_replied && n.reply_text && (
                  <div className="text-emerald-300/90 mt-0.5">Auto-replied: {n.reply_text}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 2. Google Translate + Moroccan Darija (الدارجة المغربية) */}
      <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Languages className="w-4 h-4" style={{ color: accentColor }} />
            Google Translate & Moroccan Darija Engine
          </span>
          <select
            value={translateTarget}
            onChange={(e) => setTranslateTarget(e.target.value as AppLanguage)}
            className="bg-black/60 border border-white/15 rounded px-2 py-1 text-xs text-slate-100"
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.nativeLabel}
              </option>
            ))}
          </select>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          <textarea
            rows={2}
            value={translateInput}
            onChange={(e) => setTranslateInput(e.target.value)}
            className="bg-black/60 border border-white/15 rounded p-2 text-xs text-slate-100"
          />
          <div className="rounded border border-white/15 bg-black/50 p-2 text-xs text-cyan-100 flex flex-col justify-between">
            <div>{translatedText || "Click Translate below..."}</div>
            {translatedText && (
              <div className="flex items-center justify-between pt-1 text-[10px] font-mono text-slate-400">
                <span>Provider: {translateProvider}</span>
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(translatedText)}
                  className="inline-flex items-center gap-1 text-cyan-300"
                >
                  <Copy className="w-3 h-3" /> Copy
                </button>
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleTranslate()}
          className="px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
          style={{ backgroundColor: accentColor }}
        >
          Translate Now
        </button>
      </div>

      {/* 3. Game, Mouse/Keyboard & Controller Optimizer */}
      <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Gamepad2 className="w-4 h-4" style={{ color: accentColor }} />
            Game, Graphics, Mouse/Keyboard & Controller Optimizer
          </span>
          <select
            value={gamePreset}
            onChange={(e) => setGamePreset(e.target.value as GameOptimizationProfile["preset"])}
            className="bg-black/60 border border-white/15 rounded px-2 py-1 text-xs text-slate-100"
          >
            <option value="Competitive Low/High-FPS">Competitive Low/High-FPS (144Hz)</option>
            <option value="Balanced Quality">Balanced Quality (90Hz)</option>
            <option value="Ultra Ray-Tuned">Ultra Ray-Tuned</option>
          </select>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {games.map((g) => (
            <button
              key={g.id}
              type="button"
              onClick={() => setSelectedGameId(g.id)}
              className="px-2.5 py-1 rounded border text-[11px] font-mono"
              style={{
                borderColor: selectedGame?.id === g.id ? accentColor : "rgba(255,255,255,0.12)",
                backgroundColor: selectedGame?.id === g.id ? `${accentColor}22` : "transparent",
                color: selectedGame?.id === g.id ? accentColor : "#CBD5E1",
              }}
            >
              {g.title}
            </button>
          ))}
        </div>

        {selectedGame && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-[11px]">
            <div className="rounded border border-white/10 bg-black/40 p-2.5 space-y-1">
              <div className="font-semibold text-cyan-300">Graphics · {selectedGame.resolution} ({selectedGame.target_fps} FPS)</div>
              {Object.entries(selectedGame.graphics).map(([k, v]) => (
                <div key={k} className="flex justify-between font-mono text-[10px]">
                  <span className="text-slate-400">{k}</span>
                  <span className="text-slate-200">{String(v)}</span>
                </div>
              ))}
            </div>
            <div className="rounded border border-white/10 bg-black/40 p-2.5 space-y-1">
              <div className="font-semibold text-amber-300">
                Mouse & Keyboard ({selectedGame.mouse_keyboard.dpi} DPI · eDPI {selectedGame.mouse_keyboard.edpi})
              </div>
              {Object.entries(selectedGame.mouse_keyboard.keybinds).map(([k, v]) => (
                <div key={k} className="flex justify-between font-mono text-[10px]">
                  <span className="text-slate-400">{k}</span>
                  <span className="text-amber-200">{v}</span>
                </div>
              ))}
            </div>
            <div className="rounded border border-white/10 bg-black/40 p-2.5 space-y-1">
              <div className="font-semibold text-emerald-300">
                Controller ({selectedGame.controller.response_curve})
              </div>
              <div className="font-mono text-[10px] text-slate-300">Preset: {selectedGame.controller.preset}</div>
              <div className="font-mono text-[10px] text-slate-300">
                Deadzones: L {selectedGame.controller.left_deadzone} / R {selectedGame.controller.right_deadzone}
              </div>
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([selectedGame.config_file_preview], { type: "text/plain" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `${selectedGame.id}-jarvis.cfg`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="mt-1 inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-950/30 text-[10px] text-emerald-200"
              >
                <Download className="w-3 h-3" /> Export .CFG Profile
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 4. Native App Lifecycle Watcher, Dependencies Installer & Linux AppImage Builder */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Terminal className="w-4 h-4" style={{ color: accentColor }} />
            Native Linux Dependencies ({deps.filter((d) => d.installed).length}/{deps.length} installed)
          </div>
          {depNote && <div className="text-[10px] font-mono text-amber-300">{depNote}</div>}
          <div className="max-h-40 overflow-y-auto space-y-1.5">
            {deps.map((d) => (
              <div key={d.id} className="flex items-center justify-between gap-2 rounded border border-white/10 bg-black/40 p-2 text-[11px]">
                <div className="min-w-0">
                  <div className="font-medium text-slate-100 truncate">{d.name}</div>
                  <div className="text-[10px] font-mono text-slate-400 truncate">{d.version}</div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const r = await fetch("/api/dependencies/install", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ id: d.id }),
                    });
                    const res = await r.json();
                    setDepNote(res.message);
                    void loadAll();
                  }}
                  className={`px-2 py-1 rounded border text-[10px] font-mono shrink-0 ${
                    d.installed
                      ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-300"
                      : "border-cyan-500/40 bg-cyan-950/30 text-cyan-200"
                  }`}
                >
                  {d.installed ? "Ready" : "Install"}
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Package className="w-4 h-4" style={{ color: accentColor }} />
            Linux AppImage Desktop Bundle & Process Watcher
          </div>
          <div className="text-[11px] font-mono text-slate-300 space-y-1">
            <div>
              Status: {appImageInfo?.exists ? `Built (${(appImageInfo.size_bytes / 1024).toFixed(1)} KB)` : "Ready to package"}
            </div>
            {appImageInfo?.sha256 && <div className="truncate text-[10px] text-slate-400">SHA256: {appImageInfo.sha256}</div>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={buildingAppImage}
              onClick={async () => {
                setBuildingAppImage(true);
                try {
                  const resp = await fetch("/api/packaging/appimage/build", { method: "POST" });
                  setAppImageInfo(await resp.json());
                } finally {
                  setBuildingAppImage(false);
                }
              }}
              className="px-3 py-1.5 rounded border border-cyan-500/40 bg-cyan-950/30 text-xs text-cyan-200"
            >
              {buildingAppImage ? "Building AppImage..." : "Build Ready Linux .AppImage"}
            </button>
            <a
              href="/api/packaging/appimage/download"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accentColor }}
            >
              <Download className="w-3.5 h-3.5" />
              Download .AppImage
            </a>
          </div>

          <div className="border-t border-white/10 pt-2">
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400 mb-1">
              <Activity className="w-3 h-3" style={{ color: accentColor }} />
              Live /proc Open/Close Monitor ({runningApps.length} sampled · {appEvents.length} events)
            </div>
            <div className="flex flex-wrap gap-1 max-h-14 overflow-hidden">
              {runningApps.slice(0, 10).map((a) => (
                <span key={a.pid} className="px-1.5 py-0.5 rounded bg-black/50 border border-white/10 text-[9px] font-mono text-slate-300">
                  {a.app} ({a.pid})
                </span>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* 5. Windows Electron .exe Builder Bundle & Browser Companion */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-100">
            <span className="flex items-center gap-1.5">
              <Package className="w-4 h-4" style={{ color: accentColor }} />
              Windows .exe Installer & Portable Builder Bundle
            </span>
            <span className="text-[10px] font-mono text-slate-400">Electron + NSIS x64</span>
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            {winBundleInfo?.note ||
              "Packages Electron tray shell + electron-builder scripts for NSIS Setup .exe and Portable .exe with Windows Tray persistence."}
          </p>
          <div className="text-[11px] font-mono text-slate-300 space-y-1">
            <div>
              Status:{" "}
              {winBundleInfo?.exists
                ? `Ready (${(winBundleInfo.size_bytes / 1024).toFixed(1)} KB)`
                : "Ready to package ZIP"}
            </div>
            {winBundleInfo?.sha256 && (
              <div className="truncate text-[10px] text-slate-400">SHA256: {winBundleInfo.sha256}</div>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="build-windows-bundle-btn"
              disabled={buildingWinBundle}
              onClick={async () => {
                setBuildingWinBundle(true);
                try {
                  const resp = await fetch("/api/packaging/windows/build", { method: "POST" });
                  setWinBundleInfo(await resp.json());
                } finally {
                  setBuildingWinBundle(false);
                }
              }}
              className="px-3 py-1.5 rounded border border-white/20 bg-white/5 text-xs text-slate-100 hover:bg-white/10"
            >
              {buildingWinBundle ? "Packaging Bundle..." : "Build Windows .exe Bundle"}
            </button>
            <a
              href="/api/packaging/windows/download"
              download="JARVIS-MARK-LVI-Windows-Bundle.zip"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accentColor }}
            >
              <Download className="w-3.5 h-3.5" />
              Download Windows Bundle (.zip)
            </a>
          </div>
        </div>

        <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
            <Package className="w-4 h-4" style={{ color: accentColor }} />
            Browser Companion (Any Webpage Summarizer & Draggable Orb)
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            Injects a customizable draggable JARVIS icon across any browser tab on Chrome/Edge/Brave/Firefox. Click it or say{" "}
            <span className="font-mono">“summarize for me this page”</span> to condense long pages and hear answers read aloud.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <a
              href="/api/browser-companion/chrome-extension.zip"
              download="jarvis-chrome-companion.zip"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accentColor }}
            >
              <Download className="w-3.5 h-3.5" /> Chrome / Edge Extension (.zip)
            </a>
            <a
              href="/api/browser-companion/userscript"
              download="jarvis-browser-companion.user.js"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-white/20 text-xs text-slate-100 hover:bg-white/5"
            >
              <Download className="w-3.5 h-3.5" /> Browser Userscript (.user.js)
            </a>
          </div>
        </div>
      </div>
      {/* 6. Native Android Mobile App (.apk) with Background Core & Full Permissions */}
      <div className="rounded-lg border border-white/10 bg-black/30 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-100">
          <span className="flex items-center gap-1.5">
            <Smartphone className="w-4 h-4" style={{ color: accentColor }} />
            Android Mobile App (.apk) · Persistent Background Core & Full Phone Access
          </span>
          <span className="text-[10px] font-mono text-slate-400">
            {androidApkInfo?.package_name || "com.jarvis.marklvi"} · API {androidApkInfo?.min_sdk || 24}–{androidApkInfo?.target_sdk || 34}
          </span>
        </div>

        <p className="text-[11px] text-slate-300 leading-relaxed">
          {androidApkInfo?.note ||
            "Signed native Android .apk built with foreground wake-lock service, boot auto-start, notification listener bridge, floating overlay orb, and All-Files storage permission."}
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[10px] font-mono text-slate-300">
          {(androidApkInfo?.permissions_summary || [
            "Foreground Persistent Service + Boot Auto-Start + WakeLock",
            "Notification Listener & Phone Alert Bridge",
            "All-Files Storage Access (MANAGE_EXTERNAL_STORAGE)",
            "System Overlay Floating Orb + Battery Exemption",
          ]).map((line) => (
            <div key={line} className="flex items-center gap-1.5 rounded border border-white/10 bg-black/40 px-2.5 py-1.5">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" style={{ color: accentColor }} />
              <span className="truncate">{line}</span>
            </div>
          ))}
        </div>

        <div className="text-[11px] font-mono text-slate-300 space-y-1">
          <div>
            Status:{" "}
            {androidApkInfo?.exists
              ? `Signed & Ready (${(androidApkInfo.size_bytes / 1024).toFixed(1)} KB)`
              : "Ready to compile .apk"}
          </div>
          {androidApkInfo?.sha256 && (
            <div className="truncate text-[10px] text-slate-400">SHA256: {androidApkInfo.sha256}</div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="build-android-apk-btn"
            disabled={buildingAndroidApk}
            onClick={async () => {
              setBuildingAndroidApk(true);
              try {
                const resp = await fetch("/api/packaging/android/build", { method: "POST" });
                setAndroidApkInfo(await resp.json());
              } finally {
                setBuildingAndroidApk(false);
              }
            }}
            className="px-3 py-1.5 rounded border border-white/20 bg-white/5 text-xs text-slate-100 hover:bg-white/10"
          >
            {buildingAndroidApk ? "Building .apk..." : "Rebuild Signed .apk"}
          </button>
          <a
            href="/api/packaging/android/download"
            download="JARVIS-MARK-LVI.apk"
            data-testid="download-android-apk-link"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
            style={{ backgroundColor: accentColor }}
          >
            <Download className="w-3.5 h-3.5" />
            Download Android .APK
          </a>
        </div>

        {androidBridgeStatus && (
          <div className="border-t border-white/10 pt-2.5 space-y-2">
            <div className="text-[10px] font-mono text-slate-300">
              Native Android APK Runtime Active · Tap any permission to grant or open Android system settings:
            </div>
            <div className="flex flex-wrap gap-1.5 text-[10px] font-mono">
              {[
                { label: "Mic/Camera/Media", ok: androidBridgeStatus.microphone && androidBridgeStatus.camera, fn: "requestFullPermissions" },
                { label: "Notifications Bridge", ok: androidBridgeStatus.notificationListener, fn: "openNotificationListenerAccess" },
                { label: "All Files (/sdcard)", ok: androidBridgeStatus.allFilesAccess, fn: "openAllFilesAccess" },
                { label: "Overlay Orb", ok: androidBridgeStatus.overlayOrb, fn: "openOverlayAccess" },
                { label: "Ignore Battery Saver", ok: androidBridgeStatus.batteryUnrestricted, fn: "openBatteryExemption" },
                { label: "Background Core", ok: androidBridgeStatus.foregroundServiceRunning, fn: "startBackgroundCore" },
              ].map((item) => (
                <button
                  key={item.fn}
                  type="button"
                  onClick={() => {
                    const bridge = (window as unknown as { JarvisAndroid?: Record<string, () => void> }).JarvisAndroid;
                    bridge?.[item.fn]?.();
                    setTimeout(refreshAndroidBridge, 600);
                  }}
                  className={`px-2 py-1 rounded border ${
                    item.ok
                      ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-200"
                      : "border-white/20 bg-black/50 text-slate-300"
                  }`}
                >
                  {item.ok ? "✓ " : "Grant "}
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
