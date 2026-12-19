import { useEffect, useState } from "react";
import {
  Activity,
  Check,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  FolderGit2,
  Gamepad2,
  Globe,
  Hand,
  Lock,
  Mic,
  Palette,
  Play,
  Plug,
  Plus,
  Search,
  Settings2,
  Shield,
  Sparkles,
  Trash2,
  User,
  Volume2,
  X,
} from "lucide-react";
import {
  listAudioInputDevices,
  speakJarvisReply,
  unlockPlaybackFromGesture,
  type AudioInputDeviceInfo,
  type AudioSampleState,
} from "../lib/audioEngine";
import { SUPPORTED_LANGUAGES } from "../lib/i18n";
import { HUD_THEMES, type HudTheme } from "../lib/themes";
import type { HandTrackingFrame } from "../lib/handTracking";
import { searchSettingsIndex, type SettingsSearchItem } from "../lib/settingsSearch";
import { VOICE_PROFILES, resolveVoiceProfile } from "../lib/voices";
import type {
  AppLanguage,
  CustomGestureRule,
  JarvisConfig,
  MemoryItem,
  SettingsTabId,
  SystemTelemetry,
  VoiceChangerPreset,
} from "../types/jarvis";
import { OsAssistantView } from "./OsAssistantView";
import { PermissionsView } from "./PermissionsView";
import { PluginsView } from "./PluginsView";
import { ProvidersView } from "./ProvidersView";
import { SettingsSyncView } from "./SettingsSyncView";
import { VisionStudioView } from "./VisionStudioView";
import { WebExplorerView } from "./WebExplorerView";

interface SettingsModalProps {
  open: boolean;
  activeTab: SettingsTabId;
  onSelectTab: (tab: SettingsTabId) => void;
  onClose: () => void;
  config: JarvisConfig;
  theme: HudTheme;
  telemetry: SystemTelemetry | null;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  onTriggerVoicePulse: (ms?: number) => void;
  onTriggerKillSwitch: () => Promise<void>;
  onConversationsSynced: () => Promise<void>;
  onHandFrame: (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => void;
  onTriggerMacro: (prompt: string) => void;
  onGenerateHologram: (subject?: string) => Promise<void>;
  sampleAudio?: () => AudioSampleState;
  onRestartMicDevice?: (deviceId: string) => Promise<boolean>;
}

const SETTINGS_NAV: Array<{
  id: SettingsTabId;
  label: string;
  keywords: string;
  icon: typeof Settings2;
}> = [
  {
    id: "general",
    label: "General",
    keywords: "startup language darija french arabic fullscreen brief website github source mit zip",
    icon: Settings2,
  },
  {
    id: "voice_audio",
    label: "Voice & Audio",
    keywords: "mic microphone mute f4 noise gate voice changer whispering personality tts male female jarvis elena nova arthur marcus orion clara sophia",
    icon: Mic,
  },
  {
    id: "appearance",
    label: "Appearance & Personalization",
    keywords: "themes colors cyan gold crimson violet matrix rain sphere density glow core",
    icon: Palette,
  },
  {
    id: "hand_tracking",
    label: "Hand Tracking & Hologram",
    keywords: "camera gesture mediapipe one euro spread pinch hologram",
    icon: Hand,
  },
  {
    id: "os_assistant",
    label: "OS Suite, Games & AppImage",
    keywords: "games controller keyboard dependencies notifications translate darija appimage calls",
    icon: Gamepad2,
  },
  {
    id: "providers",
    label: "AI Providers & Self-Mod",
    keywords: "local bionic lm studio gemini auto detection self modify offline",
    icon: Cpu,
  },
  {
    id: "web_explorer",
    label: "Local AI Web Explorer",
    keywords: "hugging face gguf gpu offload fit vram download models browser map",
    icon: Globe,
  },
  {
    id: "connected_apps",
    label: "Connected Apps & Sync",
    keywords: "google drive cloud sync backup",
    icon: Cloud,
  },
  { id: "plugins", label: "Cloud Code Plugins & MCP", keywords: "cloud code mcp tools servers", icon: Plug },
  {
    id: "security",
    label: "Security & Backups",
    keywords: "permissions kill switch backups",
    icon: Shield,
  },
  { id: "memory", label: "Memory", keywords: "persistent facts context remember", icon: Activity },
];

export function SettingsModal({
  open,
  activeTab,
  onSelectTab,
  onClose,
  config,
  theme,
  telemetry,
  isFullscreen,
  onToggleFullscreen,
  onUpdateConfig,
  onTriggerVoicePulse,
  onTriggerKillSwitch,
  onConversationsSynced,
  onHandFrame,
  onTriggerMacro,
  onGenerateHologram,
  sampleAudio,
  onRestartMicDevice,
}: SettingsModalProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [backups, setBackups] = useState<Array<{ filename: string; size_bytes: number; mtime: string }>>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [memSearch, setMemSearch] = useState("");
  const [memFilterCat, setMemFilterCat] = useState<string>("all");
  const [liveMemAuto, setLiveMemAuto] = useState(true);
  const [memCategory, setMemCategory] = useState("live_memory");
  const [memKey, setMemKey] = useState("");
  const [memVal, setMemVal] = useState("");
  const [micDevices, setMicDevices] = useState<AudioInputDeviceInfo[]>([]);
  const [micDiag, setMicDiag] = useState<AudioSampleState | null>(null);
  const [sendDelaySec, setSendDelaySec] = useState<number>(
    Math.max(0, Math.min(5, (config.voice.silence_duration_ms ?? 2000) / 1000))
  );
  useEffect(() => {
    setSendDelaySec(Math.max(0, Math.min(5, (config.voice.silence_duration_ms ?? 2000) / 1000)));
  }, [config.voice.silence_duration_ms]);
  const [githubInput, setGithubInput] = useState(config.ui.github_repo_url || "");
  const [repoStatus, setRepoStatus] = useState<{
    license: string;
    github_repo_url: string;
    private_visibility: boolean;
    git_initialized: boolean;
    commit_sha: string;
    branch: string;
    has_server_token: boolean;
  } | null>(null);
  const [registerBusy, setRegisterBusy] = useState(false);
  const [registerFeedback, setRegisterFeedback] = useState<string | null>(null);

  useEffect(() => {
    setGithubInput(config.ui.github_repo_url || "");
  }, [config.ui.github_repo_url]);

  useEffect(() => {
    if (!highlightedSettingId) return;
    const timer = window.setTimeout(() => {
      const target = document.querySelector(`[data-setting-id="${highlightedSettingId}"]`) as HTMLElement | null;
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 80);
    const clearTimer = window.setTimeout(() => setHighlightedSettingId(null), 2600);
    return () => {
      clearTimeout(timer);
      clearTimeout(clearTimer);
    };
  }, [highlightedSettingId, activeTab]);

  useEffect(() => {
    if (!open) return;
    if (activeTab === "general") {
      fetch("/api/repo/info")
        .then((r) => r.json())
        .then((d) => setRepoStatus(d))
        .catch(() => {});
    }
    if (activeTab === "voice_audio") {
      void listAudioInputDevices().then(setMicDevices);
      const timer = setInterval(() => {
        if (sampleAudio) setMicDiag(sampleAudio());
      }, 220);
      return () => clearInterval(timer);
    }
    if (activeTab === "security") {
      fetch("/api/workspace/backups")
        .then((r) => r.json())
        .then((d) => setBackups(d.backups || []))
        .catch(() => {});
    }
    if (activeTab === "memory") {
      const fetchMemories = () => {
        fetch(`/api/memories?q=${encodeURIComponent(memSearch)}`)
          .then((r) => r.json())
          .then((d) => setMemories(d.memories || []))
          .catch(() => {});
      };
      fetchMemories();
      if (liveMemAuto) {
        const poll = setInterval(fetchMemories, 2500);
        return () => clearInterval(poll);
      }
    }
  }, [open, activeTab, memSearch, liveMemAuto, sampleAudio]);

  if (!open) return null;

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const granularMatches = trimmedQuery ? searchSettingsIndex(searchQuery) : [];
  const matchedTabsSet = new Set(granularMatches.map((m) => m.tab));

  const filteredNav = SETTINGS_NAV.filter((item) => {
    if (!trimmedQuery) return true;
    return (
      item.label.toLowerCase().includes(trimmedQuery) ||
      item.keywords.includes(trimmedQuery) ||
      matchedTabsSet.has(item.id)
    );
  });

  const handleJumpToSetting = (match: SettingsSearchItem) => {
    onSelectTab(match.tab);
    setHighlightedSettingId(match.id);
  };

  const updateVoice = (patch: Partial<JarvisConfig["voice"]>) =>
    onUpdateConfig({ voice: { ...config.voice, ...patch } });

  const updateUi = (patch: Partial<JarvisConfig["ui"]>) =>
    onUpdateConfig({ ui: { ...config.ui, ...patch } });

  const applyTheme = (chosen: HudTheme) =>
    onUpdateConfig({
      ui: {
        ...config.ui,
        theme_id: chosen.id,
        accent_color: chosen.accent,
      },
    });

  const applyIsolationPreset = (preset: "balanced" | "studio" | "noisy_room") => {
    if (preset === "studio") {
      void updateVoice({
        voice_isolation_preset: "studio",
        noise_suppression: false,
        echo_cancellation: true,
        auto_gain: false,
        highpass_hz: 65,
        noise_gate_threshold: 0.008,
      });
    } else if (preset === "noisy_room") {
      void updateVoice({
        voice_isolation_preset: "noisy_room",
        noise_suppression: true,
        echo_cancellation: true,
        auto_gain: true,
        highpass_hz: 130,
        noise_gate_threshold: 0.035,
      });
    } else {
      void updateVoice({
        voice_isolation_preset: "balanced",
        noise_suppression: true,
        echo_cancellation: true,
        auto_gain: true,
        highpass_hz: 80,
        noise_gate_threshold: 0.012,
      });
    }
  };

  const addMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!memKey.trim() || !memVal.trim()) return;
    await fetch("/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: memCategory, key: memKey.trim(), value: memVal.trim() }),
    });
    setMemKey("");
    setMemVal("");
    const resp = await fetch(`/api/memories?q=${encodeURIComponent(memSearch)}`);
    const d = await resp.json();
    setMemories(d.memories || []);
  };

  const deleteMemory = async (id: string) => {
    await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
    setMemories((prev) => prev.filter((m) => m.id !== id));
  };

  return (
    <div
      data-testid="settings-modal"
      role="dialog"
      aria-modal="true"
      aria-label="JARVIS Settings"
      className="fixed inset-0 z-[900] flex flex-col bg-black/80"
    >
      {/* Top Window Chrome Bar */}
      <div
        className="h-12 md:h-11 flex items-center justify-between px-3 sm:px-4 border-b shrink-0"
        style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
      >
        <div
          className="font-mono text-xs font-semibold tracking-[0.22em]"
          style={{ color: theme.accent }}
        >
          JARVIS / SETTINGS
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close settings"
          className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-white/10"
          style={{ color: theme.textPrimary }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Main Responsive Split Container */}
      <div
        className="flex-1 min-h-0 flex flex-col md:grid md:grid-cols-12 overflow-hidden"
        style={{ backgroundColor: theme.bgBase, color: theme.textPrimary }}
      >
        {/* Navigation: Top Horizontal Pill Strip on Phone / Left Sidebar on Tablet & PC */}
        <aside
          className="md:col-span-3 lg:col-span-3 p-2.5 sm:p-4 border-b md:border-b-0 md:border-r flex flex-col gap-2.5 md:gap-3 shrink-0 md:overflow-y-auto"
          style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
        >
          <div className="hidden md:block text-[11px] font-mono tracking-[0.18em] font-semibold" style={{ color: theme.accent }}>
            SETTINGS
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search any setting (e.g. Auto-start, WhatsApp, F4)..."
              aria-label="Search settings"
              data-testid="settings-search-input"
              className="w-full pl-8 pr-3 py-2 rounded-lg border text-xs placeholder:text-slate-500 focus:outline-none"
              style={{
                backgroundColor: theme.bgBase,
                borderColor: theme.border,
                color: theme.textPrimary,
              }}
            />
          </div>

          {trimmedQuery && (
            <div
              data-testid="settings-search-results"
              className="rounded-lg border p-1.5 space-y-1 max-h-52 overflow-y-auto"
              style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgBase }}
            >
              <div className="px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                Matching Settings ({granularMatches.length})
              </div>
              {granularMatches.length > 0 ? (
                granularMatches.slice(0, 10).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    data-testid={`search-result-${m.id}`}
                    onClick={() => handleJumpToSetting(m)}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-white/5 transition-colors"
                  >
                    <div className="text-[11px] font-semibold truncate" style={{ color: theme.textPrimary }}>
                      {m.label}
                    </div>
                    <div className="text-[9px] font-mono truncate" style={{ color: theme.accent }}>
                      {m.tabLabel} &gt; {m.section}
                    </div>
                  </button>
                ))
              ) : (
                <div className="px-2 py-1.5 text-[11px]" style={{ color: theme.textMuted }}>
                  No individual controls match &ldquo;{searchQuery}&rdquo;.
                </div>
              )}
            </div>
          )}

          <nav className="flex md:flex-col overflow-x-auto md:overflow-x-visible gap-1.5 md:gap-1 pb-1 md:pb-0">
            {filteredNav.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`settings-tab-${item.id}`}
                  onClick={() => onSelectTab(item.id)}
                  className="shrink-0 md:w-full min-h-[40px] flex items-center gap-2 md:gap-2.5 px-3 py-2 rounded-lg text-left text-xs font-medium transition-colors whitespace-nowrap"
                  style={{
                    backgroundColor: active ? theme.accentSoft : "transparent",
                    color: active ? theme.accent : theme.textMuted,
                    border: active ? `1px solid ${theme.border}` : "1px solid transparent",
                  }}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Detail Panel */}
        <section className="flex-1 md:col-span-9 lg:col-span-9 p-3.5 sm:p-6 overflow-y-auto">
          <div className="max-w-5xl mx-auto space-y-5 sm:space-y-6">
            {activeTab === "general" && (
              <>
                <div>
                  <h2 className="text-2xl font-semibold" style={{ color: theme.accent }}>
                    General
                  </h2>
                  <p className="text-xs mt-1" style={{ color: theme.textMuted }}>
                    Startup, language, workspace behavior, and automatic project analysis.
                  </p>
                </div>

                <div
                  className="rounded-xl border divide-y"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div
                    data-setting-id="general-auto-start"
                    className={`p-4 flex items-center justify-between gap-4 transition-all ${
                      highlightedSettingId === "general-auto-start" ? "ring-2 ring-cyan-400 bg-white/5" : ""
                    }`}
                  >
                    <div>
                      <div className="text-sm font-semibold text-slate-100">Auto-start</div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Arm continuous voice monitoring and telemetry immediately when JARVIS opens.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Auto-start"
                      checked={Boolean(config.ui.auto_start)}
                      onChange={(e) => void updateUi({ auto_start: e.target.checked })}
                      style={{ accentColor: theme.accent }}
                    />
                  </div>

                  <div
                    data-setting-id="general-morning-brief"
                    className={`p-4 flex items-center justify-between gap-4 transition-all ${
                      highlightedSettingId === "general-morning-brief" ? "ring-2 ring-cyan-400 bg-white/5" : ""
                    }`}
                  >
                    <div>
                      <div className="text-sm font-semibold text-slate-100">Morning brief</div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Enable scheduled project status and hardware health briefing.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Morning brief"
                      checked={Boolean(config.ui.morning_brief)}
                      onChange={(e) => void updateUi({ morning_brief: e.target.checked })}
                      style={{ accentColor: theme.accent }}
                    />
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-slate-100">Fullscreen [F11]</div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Use the full screen for the JARVIS workspace. Shortcut: F11.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onToggleFullscreen}
                      className="px-3 py-1.5 rounded-lg border text-xs font-mono"
                      style={{
                        borderColor: theme.borderStrong,
                        color: theme.accent,
                        backgroundColor: isFullscreen ? theme.accentSoft : "transparent",
                      }}
                    >
                      {isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
                    </button>
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold" style={{ color: theme.textPrimary }}>Core-Only Fullscreen Mode</div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Hide System Monitor and Chat columns to focus strictly on the orbital sphere.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Core-only fullscreen mode"
                      checked={Boolean(config.ui.core_only_fullscreen)}
                      onChange={(e) => void updateUi({ core_only_fullscreen: e.target.checked })}
                      style={{ accentColor: theme.accent }}
                    />
                  </div>

                  <div className="p-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold" style={{ color: theme.textPrimary }}>
                        Keep Running in Background Tray on Close (Steam-style)
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Closing or minimizing the desktop window keeps JARVIS active in the system tray and floating companion orb.
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      aria-label="Minimize to tray on close"
                      checked={config.ui.minimize_to_tray_on_close !== false}
                      onChange={(e) => void updateUi({ minimize_to_tray_on_close: e.target.checked })}
                      style={{ accentColor: theme.accent }}
                    />
                  </div>
                </div>

                {/* Interface & AI Language */}
                <div
                  className="rounded-xl border divide-y"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="p-4 flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-semibold text-slate-100">Interface & AI Language</div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Applies across HUD labels, JARVIS replies, voice speech synthesis, and Darija translation.
                      </div>
                    </div>
                    <select
                      aria-label="Interface language"
                      value={config.ui.language || "en"}
                      onChange={(e) => void updateUi({ language: e.target.value as AppLanguage })}
                      className="bg-black/60 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                    >
                      {SUPPORTED_LANGUAGES.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.nativeLabel}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Standalone Website, Complete MIT Source Code & Private GitHub Repository */}
                <div
                  className="rounded-xl border p-4 space-y-4"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold flex items-center gap-2" style={{ color: theme.textPrimary }}>
                        <Lock className="w-4 h-4" style={{ color: theme.accent }} />
                        Website, Source Code &amp; Private GitHub (MIT License)
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Open the standalone JARVIS web portal, download the complete MIT-licensed repository archive, or manage your private GitHub link.
                      </div>
                    </div>
                    <span
                      className="px-2 py-0.5 rounded border text-[10px] font-mono"
                      style={{ borderColor: theme.border, color: theme.accent, backgroundColor: theme.bgCard }}
                    >
                      {repoStatus?.license || "MIT"} · Private
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2.5">
                    <a
                      href="/website"
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="settings-open-website-btn"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-opacity hover:opacity-90"
                      style={{
                        backgroundColor: theme.accent,
                        color: theme.isLight ? "#FFFFFF" : "#09090B",
                      }}
                    >
                      <Globe className="w-3.5 h-3.5" />
                      Open JARVIS Website
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    <a
                      href="/api/source-zip"
                      download="jarvis-source-code.zip"
                      data-testid="settings-download-source-btn"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-semibold transition-colors hover:opacity-85"
                      style={{
                        borderColor: theme.borderStrong,
                        backgroundColor: theme.bgCard,
                        color: theme.textPrimary,
                      }}
                    >
                      <Download className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                      Download Source Code (.zip)
                    </a>

                    <a
                      href={
                        /^https:\/\/(github\.com\/|[^/\s]+)/i.test((repoStatus?.github_repo_url || githubInput || "").trim())
                          ? (repoStatus?.github_repo_url || githubInput).trim()
                          : "https://github.com/new?name=jarvis-mark-lvi&visibility=private"
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      data-testid="settings-open-github-btn"
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-semibold transition-colors hover:opacity-85"
                      style={{
                        borderColor: theme.borderStrong,
                        backgroundColor: theme.bgCard,
                        color: theme.textPrimary,
                      }}
                    >
                      <FolderGit2 className="w-3.5 h-3.5" style={{ color: theme.accent }} />
                      Open GitHub Page
                      <ExternalLink className="w-3 h-3 opacity-75" />
                    </a>
                  </div>

                  <div className="pt-2 border-t space-y-2" style={{ borderColor: theme.border }}>
                    <label className="block text-[11px] font-mono" style={{ color: theme.textMuted }}>
                      Private GitHub Repository URL (HTTPS)
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        type="url"
                        value={githubInput}
                        onChange={(e) => setGithubInput(e.target.value)}
                        placeholder="https://github.com/your-username/jarvis-mark-lvi"
                        className="flex-1 min-w-[220px] rounded-lg border px-3 py-1.5 text-xs font-mono focus:outline-none"
                        style={{
                          backgroundColor: theme.bgCard,
                          borderColor: theme.border,
                          color: theme.textPrimary,
                        }}
                      />
                      <button
                        type="button"
                        disabled={registerBusy}
                        onClick={async () => {
                          setRegisterBusy(true);
                          setRegisterFeedback(null);
                          try {
                            const r = await fetch("/api/github/register-private", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                repoName: "jarvis-mark-lvi",
                                description: "JARVIS MARK LVI — Hybrid Local/Cloud OS Assistant (MIT)",
                                githubRepoUrl: githubInput.trim(),
                              }),
                            });
                            const data = await r.json();
                            if (!r.ok) {
                              setRegisterFeedback(data.error || "Could not update repository state.");
                            } else {
                              if (data.github_repo_url) {
                                setGithubInput(data.github_repo_url);
                                await updateUi({ github_repo_url: data.github_repo_url, license: "MIT" });
                              } else if (githubInput.trim()) {
                                await updateUi({ github_repo_url: githubInput.trim(), license: "MIT" });
                              }
                              const infoResp = await fetch("/api/repo/info");
                              if (infoResp.ok) setRepoStatus(await infoResp.json());
                              if (data.remote_pushed) {
                                setRegisterFeedback(`Private MIT repository pushed to ${data.github_repo_url}.`);
                              } else if (data.needs_token) {
                                setRegisterFeedback(
                                  `Local MIT git commit (${String(data.commit_sha || "").slice(0, 7)}) verified on branch ${data.branch}. Set GITHUB_TOKEN in AI Studio Secrets or run: ${data.command}`
                                );
                              } else {
                                setRegisterFeedback("MIT repository metadata saved.");
                              }
                            }
                          } catch (err) {
                            setRegisterFeedback(String(err));
                          } finally {
                            setRegisterBusy(false);
                          }
                        }}
                        className="px-3.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
                        style={{
                          borderColor: theme.borderStrong,
                          backgroundColor: theme.bgCard,
                          color: theme.accent,
                        }}
                      >
                        {registerBusy ? "Registering..." : "Register Private MIT Repo"}
                      </button>
                    </div>
                    {repoStatus && (
                      <div className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                        Git: {repoStatus.git_initialized ? `${repoStatus.branch} @ ${repoStatus.commit_sha.slice(0, 7)}` : "Not initialized"} · Server token: {repoStatus.has_server_token ? "Configured" : "Not configured"}
                      </div>
                    )}
                    {registerFeedback && (
                      <div
                        className="text-[11px] font-mono rounded-lg border px-3 py-2"
                        style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
                      >
                        {registerFeedback}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}

            {activeTab === "voice_audio" && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-2xl font-semibold" style={{ color: theme.accent }}>
                      Voice & Audio Separation
                    </h2>
                    <p className="text-xs mt-1" style={{ color: theme.textMuted }}>
                      Always-on microphone, DSP noise gate & high-pass separation, F4 mute toggle, and personality prosody.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onTriggerVoicePulse(2000)}
                    className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-950"
                    style={{ backgroundColor: theme.accent }}
                  >
                    <Volume2 className="w-4 h-4" />
                    Test Voice Pulse
                  </button>
                </div>

                <div
                  className="rounded-xl border p-4 space-y-4"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <label className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/30 p-3 cursor-pointer">
                      <div>
                        <div className="text-xs font-semibold text-slate-100">Always-On Microphone</div>
                        <div className="text-[11px] text-slate-400">
                          Microphone remains continuously armed until muted via [F4].
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(config.voice.always_on_mic)}
                        onChange={(e) => void updateVoice({ always_on_mic: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                      />
                    </label>

                    <label
                      data-setting-id="voice-mic-mute"
                      className={`flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/30 p-3 cursor-pointer ${
                        highlightedSettingId === "voice-mic-mute" ? "ring-2 ring-cyan-400" : ""
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-100">
                          Mute Microphone Only [F4]
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {config.voice.mic_muted
                            ? "MIC MUTED — Sphere turns Crimson Red; JARVIS continues speaking responses aloud."
                            : "LIVE — Press F4 to mute your microphone only (never mutes JARVIS voice output)."}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={Boolean(config.voice.mic_muted)}
                        onChange={(e) => void updateVoice({ mic_muted: e.target.checked })}
                        className="w-4 h-4 accent-rose-500"
                      />
                    </label>

                    <label
                      data-setting-id="voice-user-waves"
                      className={`md:col-span-2 flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/30 p-3 cursor-pointer ${
                        highlightedSettingId === "voice-user-waves" ? "ring-2 ring-cyan-400" : ""
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-100">
                          Voice Waves When You Talk
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {config.voice.user_voice_waves_enabled === false
                            ? "HIDDEN — No moving wave bars or mic ripples when you speak. The sphere and JARVIS speaking waves stay active."
                            : "ACTIVE — Show moving wave bars and mic-reactive motion while you speak."}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={config.voice.user_voice_waves_enabled !== false}
                        onChange={(e) => void updateVoice({ user_voice_waves_enabled: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                        className="w-4 h-4"
                      />
                    </label>

                    <div
                      data-setting-id="voice-orb-speech-effect"
                      className={`md:col-span-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/30 p-3 ${
                        highlightedSettingId === "voice-orb-speech-effect" ? "ring-2 ring-cyan-400" : ""
                      }`}
                    >
                      <div>
                        <div className="text-xs font-semibold text-slate-100">
                          Orb Lines / Net When Talking
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {(config.voice.orb_speech_effect ?? "waves") === "waves"
                            ? "WAVES — Smooth radiating rings around the orb replace the protruding wireframe net."
                            : config.voice.orb_speech_effect === "spikes"
                            ? "SPIKES / NET — Shows the original outer wireframe net and inner crystal mesh when speaking."
                            : "OFF — Clean dotted sphere only, with no extra lines or waves appearing on top."}
                        </div>
                      </div>
                      <div className="inline-flex rounded-lg border border-white/10 bg-black/50 p-0.5 shrink-0">
                        {(
                          [
                            { id: "waves", label: "Waves" },
                            { id: "spikes", label: "Spikes / Net" },
                            { id: "off", label: "Off" },
                          ] as const
                        ).map((opt) => {
                          const active = (config.voice.orb_speech_effect ?? "waves") === opt.id;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              data-testid={`orb-speech-effect-${opt.id}`}
                              aria-pressed={active}
                              onClick={() => void updateVoice({ orb_speech_effect: opt.id })}
                              className="px-3 py-1.5 rounded-md text-[11px] font-mono transition-colors cursor-pointer"
                              style={{
                                backgroundColor: active ? theme.accent : "transparent",
                                color: active ? "#05070B" : "#CBD5E1",
                                fontWeight: active ? 600 : 400,
                              }}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      data-setting-id="voice-send-delay"
                      className={`md:col-span-2 flex flex-col gap-2.5 rounded-lg border border-white/10 bg-black/30 p-3 ${
                        highlightedSettingId === "voice-send-delay" ? "ring-2 ring-cyan-400" : ""
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-slate-100">
                            Message Send Delay (Silence Wait)
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Wait after you stop talking before sending your message so long thoughts aren&apos;t cut in half. (0–5 s, default 2 s)
                          </div>
                        </div>
                        <span
                          data-testid="voice-send-delay-value"
                          className="px-2 py-0.5 rounded border text-[11px] font-mono tabular-nums"
                          style={{ borderColor: theme.borderStrong, color: theme.accent }}
                        >
                          {sendDelaySec === 0 ? "0.0 s (Instant)" : `${sendDelaySec.toFixed(1)} s`}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        <input
                          type="range"
                          aria-label="Message Send Delay in seconds"
                          data-testid="voice-send-delay-slider"
                          min={0}
                          max={5}
                          step={0.5}
                          value={sendDelaySec}
                          onChange={(e) => {
                            const sec = Number(e.target.value);
                            setSendDelaySec(sec);
                            void updateVoice({ silence_duration_ms: Math.round(sec * 1000) });
                          }}
                          style={{
                            accentColor: theme.accent,
                          }}
                          className="flex-1 min-w-[160px] h-1.5 rounded-full cursor-pointer"
                        />
                        <div className="inline-flex rounded-lg border border-white/10 bg-black/50 p-0.5 shrink-0">
                          {[0, 1, 2, 3, 5].map((sec) => {
                            const active = Math.abs(sendDelaySec - sec) < 0.05;
                            return (
                              <button
                                key={sec}
                                type="button"
                                data-testid={`voice-send-delay-${sec}s`}
                                aria-pressed={active}
                                onClick={() => {
                                  setSendDelaySec(sec);
                                  void updateVoice({ silence_duration_ms: sec * 1000 });
                                }}
                                className="px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer"
                                style={{
                                  backgroundColor: active ? theme.accent : "transparent",
                                  color: active ? "#05070B" : "#CBD5E1",
                                  fontWeight: active ? 600 : 400,
                                }}
                              >
                                {sec}s
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Microphone Input Device & Live Pipeline Diagnostics */}
                  <div className="rounded-lg border border-white/10 bg-black/30 p-3 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                        Microphone Device & Live Diagnostics
                      </span>
                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <span
                          className="px-2 py-0.5 rounded border"
                          style={{
                            borderColor: micDiag?.hardwareMicAvailable ? "#10B981" : "#F59E0B",
                            color: micDiag?.hardwareMicAvailable ? "#34D399" : "#FBBF24",
                          }}
                        >
                          {micDiag?.muted
                            ? "Muted"
                            : micDiag?.permissionError
                            ? "Blocked"
                            : micDiag?.hardwareMicAvailable
                            ? `Active · ${micDiag.framesReceived} frames`
                            : "Standby"}
                        </span>
                        <button
                          type="button"
                          onClick={async () => {
                            await onRestartMicDevice?.(config.voice.input_device_id || "");
                            void listAudioInputDevices().then(setMicDevices);
                          }}
                          className="px-2.5 py-0.5 rounded border text-[11px] font-mono hover:bg-white/5"
                          style={{ borderColor: theme.borderStrong, color: theme.accent }}
                        >
                          Re-arm Mic
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-center">
                      <select
                        aria-label="Microphone input device"
                        value={config.voice.input_device_id || ""}
                        onChange={async (e) => {
                          const devId = e.target.value;
                          await updateVoice({ input_device_id: devId });
                          await onRestartMicDevice?.(devId);
                        }}
                        className="bg-black/60 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                      >
                        <option value="">System Default Microphone</option>
                        {micDevices.map((d) => (
                          <option key={d.deviceId} value={d.deviceId}>
                            {d.label}
                          </option>
                        ))}
                      </select>

                      <div className="text-[11px] font-mono text-slate-400 flex items-center justify-between gap-2">
                        <span className="truncate">
                          {micDiag?.permissionError ||
                            `${micDiag?.deviceLabel || "Default Mic"} · ${micDiag?.sampleRate || 16000}Hz · ${micDiag?.captureEngine || "ready"}`}
                        </span>
                        <span className="shrink-0 tabular-nums" style={{ color: theme.accent }}>
                          RMS {((micDiag?.rms || 0) * 100).toFixed(1)}%
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Noise Separation Controls */}
                  <div className="border-t border-white/10 pt-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                        Noise Separation & Acoustic Filtering
                      </span>
                      <div className="flex gap-1.5">
                        {(["balanced", "studio", "noisy_room"] as const).map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => applyIsolationPreset(preset)}
                            className={`px-2.5 py-1 rounded text-[11px] font-mono border ${
                              config.voice.voice_isolation_preset === preset
                                ? "bg-white/10 text-white"
                                : "border-white/10 text-slate-400"
                            }`}
                            style={{
                              borderColor:
                                config.voice.voice_isolation_preset === preset ? theme.accent : undefined,
                            }}
                          >
                            {preset.replace("_", " ").toUpperCase()}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                      <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice.noise_suppression)}
                          onChange={(e) => void updateVoice({ noise_suppression: e.target.checked })}
                          className="accent-cyan-400"
                        />
                        WebRTC Noise Suppression
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice.echo_cancellation)}
                          onChange={(e) => void updateVoice({ echo_cancellation: e.target.checked })}
                          className="accent-cyan-400"
                        />
                        Echo Cancellation
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice.auto_gain)}
                          onChange={(e) => void updateVoice({ auto_gain: e.target.checked })}
                          className="accent-cyan-400"
                        />
                        Auto Gain Control
                      </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-slate-300">
                          <label htmlFor="hp-hz">High-Pass Rumble Filter</label>
                          <span className="font-mono tabular-nums">{config.voice.highpass_hz ?? 95} Hz</span>
                        </div>
                        <input
                          id="hp-hz"
                          type="range"
                          min={50}
                          max={220}
                          step={5}
                          value={config.voice.highpass_hz ?? 95}
                          onChange={(e) => void updateVoice({ highpass_hz: Number(e.target.value) })}
                          className="w-full accent-cyan-400"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-slate-300">
                          <label htmlFor="noise-gate">Noise Gate Threshold (Dots rest below)</label>
                          <span className="font-mono tabular-nums">
                            {(config.voice.noise_gate_threshold ?? 0.01).toFixed(3)}
                          </span>
                        </div>
                        <input
                          id="noise-gate"
                          type="range"
                          min={0.005}
                          max={0.2}
                          step={0.005}
                          value={config.voice.noise_gate_threshold ?? 0.01}
                          onChange={(e) => void updateVoice({ noise_gate_threshold: Number(e.target.value) })}
                          className="w-full accent-cyan-400"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Voice Personas (Male & Female Natural Human Voices) */}
                  <div className="border-t border-white/10 pt-4 space-y-3" data-testid="voice-personas-section">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                          Voice Personas (Male &amp; Female Human Voices)
                        </span>
                        <div className="text-[11px] text-slate-400 mt-0.5">
                          Active: <span className="font-mono font-semibold" style={{ color: theme.accent }}>{resolveVoiceProfile(config.voice.piper_voice_model).name}</span> ({resolveVoiceProfile(config.voice.piper_voice_model).gender}) — ask JARVIS by voice/chat to switch anytime.
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {VOICE_PROFILES.map((vp) => {
                        const active = resolveVoiceProfile(config.voice.piper_voice_model).id === vp.id;
                        const isPreviewing = previewingVoiceId === vp.id;
                        return (
                          <div
                            key={vp.id}
                            data-testid={`voice-card-${vp.id}`}
                            role="button"
                            tabIndex={0}
                            onClick={() => void updateVoice({ piper_voice_model: vp.id })}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                void updateVoice({ piper_voice_model: vp.id });
                              }
                            }}
                            className="rounded-xl border p-3 flex flex-col justify-between gap-2.5 cursor-pointer transition-all hover:bg-white/5"
                            style={{
                              backgroundColor: active ? theme.accentSoft : theme.bgCard,
                              borderColor: active ? theme.accent : theme.border,
                            }}
                          >
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <User className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                                  <span className="text-xs font-semibold truncate" style={{ color: theme.textPrimary }}>
                                    {vp.name}
                                  </span>
                                </div>
                                <span
                                  className="px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase shrink-0"
                                  style={{
                                    borderColor: vp.gender === "male" ? "rgba(56,189,248,0.45)" : "rgba(244,114,182,0.45)",
                                    color: vp.gender === "male" ? "#38BDF8" : "#F472B6",
                                  }}
                                >
                                  {vp.gender}
                                </span>
                              </div>
                              <div className="text-[10px] font-mono" style={{ color: theme.textMuted }}>
                                {vp.accent}
                              </div>
                              <p className="text-[11px] leading-snug text-slate-300 line-clamp-2">
                                {vp.description}
                              </p>
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/10">
                              <span
                                className="text-[10px] font-mono"
                                style={{ color: active ? theme.accent : theme.textMuted }}
                              >
                                {active ? "ACTIVE" : "SELECT"}
                              </span>
                              <button
                                type="button"
                                data-testid={`preview-voice-${vp.id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  unlockPlaybackFromGesture();
                                  setPreviewingVoiceId(vp.id);
                                  speakJarvisReply(
                                    vp.sampleLine,
                                    {
                                      enabled: true,
                                      voiceId: vp.id,
                                      rate: config.voice.tts_speed,
                                      pitch: config.voice.tts_pitch,
                                      changer: config.voice.voice_changer_preset,
                                      fastWhisper: Boolean(config.voice.fast_whispering_enabled),
                                      lang: config.ui.language,
                                    },
                                    undefined,
                                    () => {
                                      setPreviewingVoiceId((prev) => (prev === vp.id ? null : prev));
                                    }
                                  );
                                }}
                                className="min-h-[36px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[10px] font-mono hover:bg-white/10"
                                style={{
                                  borderColor: theme.borderStrong,
                                  color: theme.accent,
                                  backgroundColor: theme.bgPanel,
                                }}
                              >
                                <Play className="w-3 h-3" />
                                {isPreviewing ? "Playing..." : "Preview"}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Personality & TTS Prosody */}
                  <div className="border-t border-white/10 pt-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                        Personality, Tone & Voice Output
                      </span>
                      <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice.tts_output_enabled)}
                          onChange={(e) => void updateVoice({ tts_output_enabled: e.target.checked })}
                          className="accent-cyan-400"
                        />
                        Speak Responses Aloud (TTS)
                      </label>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="text-xs text-slate-300">Tone Calibration</label>
                        <div className="grid grid-cols-2 gap-2">
                          {(["formal", "sarcastic"] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => void updateVoice({ tone_mode: t })}
                              className={`py-1.5 rounded-lg border text-xs font-medium capitalize ${
                                config.voice.tone_mode === t
                                  ? "bg-white/10 text-white"
                                  : "border-white/10 text-slate-400"
                              }`}
                              style={{ borderColor: config.voice.tone_mode === t ? theme.accent : undefined }}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-slate-300">
                          <label htmlFor="modal-verbosity">Verbosity</label>
                          <span className="font-mono tabular-nums">{config.voice.verbosity}/10</span>
                        </div>
                        <input
                          id="modal-verbosity"
                          type="range"
                          min={1}
                          max={10}
                          step={1}
                          value={config.voice.verbosity}
                          onChange={(e) => void updateVoice({ verbosity: Number(e.target.value) })}
                          className="w-full accent-cyan-400"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-slate-300">
                          <label htmlFor="modal-speed">Speed / Pitch</label>
                          <span className="font-mono tabular-nums">
                            {config.voice.tts_speed.toFixed(2)}x / {config.voice.tts_pitch.toFixed(2)}
                          </span>
                        </div>
                        <div className="flex gap-2">
                          <input
                            id="modal-speed"
                            type="range"
                            aria-label="Voice speed"
                            min={0.7}
                            max={1.5}
                            step={0.05}
                            value={config.voice.tts_speed}
                            onChange={(e) => void updateVoice({ tts_speed: Number(e.target.value) })}
                            className="w-1/2 accent-cyan-400"
                          />
                          <input
                            type="range"
                            aria-label="Voice pitch"
                            min={0.7}
                            max={1.4}
                            step={0.05}
                            value={config.voice.tts_pitch}
                            onChange={(e) => void updateVoice({ tts_pitch: Number(e.target.value) })}
                            className="w-1/2 accent-cyan-400"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-white/10">
                      <label className="space-y-1">
                        <span className="text-xs text-slate-300">DSP Voice Changer Preset</span>
                        <select
                          value={config.voice.voice_changer_preset || "normal"}
                          onChange={(e) =>
                            void updateVoice({ voice_changer_preset: e.target.value as VoiceChangerPreset })
                          }
                          className="w-full bg-black/60 border border-white/15 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
                        >
                          <option value="normal">Natural AI</option>
                          <option value="deep_jarvis">Deep JARVIS Resonance</option>
                          <option value="cyber_synth">Cyber Synth Harmonic</option>
                          <option value="comms_radio">Tactical Comms Radio</option>
                          <option value="high_pitch">Bright Companion</option>
                        </select>
                      </label>
                      <label className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/30 p-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-semibold text-slate-100">Soft / Whispered Voice (Quiet Room)</div>
                          <div className="text-[11px] text-slate-400">
                            Off by default for clear, full-volume human speech. Enable only if you want quiet whispering.
                          </div>
                        </div>
                        <input
                          type="checkbox"
                          checked={Boolean(config.voice.fast_whispering_enabled)}
                          onChange={(e) => void updateVoice({ fast_whispering_enabled: e.target.checked })}
                          style={{ accentColor: theme.accent }}
                        />
                      </label>
                    </div>
                  </div>
                </div>
              </>
            )}

            {activeTab === "appearance" && (
              <>
                <div>
                  <h2 className="text-2xl font-semibold" style={{ color: theme.accent }}>
                    Appearance & Personalization
                  </h2>
                  <p className="text-xs mt-1" style={{ color: theme.textMuted }}>
                    Choose from {HUD_THEMES.length} synchronized HUD themes, customize the geodesic core sphere, and tune workspace panels.
                  </p>
                </div>

                {/* Synchronized Themes Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {HUD_THEMES.map((item) => {
                    const active = item.id === theme.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-testid={`theme-card-${item.id}`}
                        onClick={() => void applyTheme(item)}
                        className="text-left rounded-xl border p-3.5 transition-all hover:scale-[1.01]"
                        style={{
                          backgroundColor: item.bgPanel,
                          borderColor: active ? item.accent : item.border,
                          boxShadow: active ? `0 0 18px ${item.accent}33` : "none",
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-sm font-semibold truncate" style={{ color: item.textPrimary }}>
                              {item.name}
                            </span>
                            {item.id === "studio_explore_obsidian" && (
                              <span
                                className="px-1.5 py-0.5 rounded text-[9px] font-mono font-bold uppercase shrink-0"
                                style={{ backgroundColor: `${item.accent}25`, color: item.accent }}
                              >
                                NEW
                              </span>
                            )}
                          </div>
                          {active && <Check className="w-4 h-4 shrink-0" style={{ color: item.accent }} />}
                        </div>
                        <p className="text-[11px] mt-1 line-clamp-2" style={{ color: item.textMuted }}>
                          {item.subtitle}
                        </p>
                        <div className="flex items-center gap-1.5 mt-3">
                          {[item.bgBase, item.accent, item.sphereWire, item.matrixRain, item.gaugeMem].map(
                            (swatch, idx) => (
                              <span
                                key={idx}
                                className="h-3.5 w-6 rounded-sm border border-white/15"
                                style={{ backgroundColor: swatch }}
                              />
                            )
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Sphere & Layout Customization */}
                <div
                  className="rounded-xl border p-4 space-y-4"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                    Geodesic Core Orb Style & Layout Controls
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-medium" style={{ color: theme.textMuted }}>
                      Core Orb Architecture (Replaces Whole Center Structure)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {[
                        {
                          id: "green",
                          label: "Green (Default)",
                          detail: "Geodesic core · Radial dials · Emerald wave halo",
                          preview: "/assets/aistudio/7489260c99ceec7491de0771ec7e5eca_4ffe0ae9.png",
                          ring: "#14b8a6",
                        },
                        {
                          id: "modern",
                          label: "Modern Jarvis (Blue)",
                          detail: "J.A.R.V.I.S cyan dial · Counter-rotating rings",
                          preview: "/assets/aistudio/ac66dad71fd575dfecb76d281222d47a_a035820b.png",
                          ring: "#22d3ee",
                        },
                        {
                          id: "serious",
                          label: "Serious (Purple Eyes)",
                          detail: "Purple plasma sphere · White eyes · Violet aura",
                          preview: "/assets/aistudio/QmZda1nztUTP4aKFcajaQKx6tKHMu5T86DUy72oRp355a1_f3dab339.png",
                          ring: "#a855f7",
                        },
                        {
                          id: "classic",
                          label: "Classic (Theme Sync)",
                          detail: "Wireframe sphere & nodes synced to HUD theme",
                          preview: "",
                          ring: theme.sphereWire,
                        },
                      ].map((st) => {
                        const active = (config.ui.orb_style || "green") === st.id;
                        return (
                          <button
                            key={st.id}
                            type="button"
                            data-testid={`orb-style-${st.id}`}
                            onClick={() => void updateUi({ orb_style: st.id as any })}
                            className={`text-left p-2.5 rounded-xl border transition-all flex items-center gap-2.5 ${
                              active ? "bg-white/10" : "bg-black/25 hover:bg-white/5"
                            }`}
                            style={{
                              borderColor: active ? theme.accent : theme.border,
                              boxShadow: active ? `0 0 14px ${st.ring}33` : "none",
                            }}
                          >
                            {st.preview ? (
                              <img
                                src={st.preview}
                                alt={st.label}
                                className="w-10 h-10 rounded-lg object-cover shrink-0 border border-white/15 bg-black"
                              />
                            ) : (
                              <div
                                className="w-10 h-10 rounded-lg shrink-0 border flex items-center justify-center font-mono text-xs"
                                style={{ borderColor: st.ring, color: st.ring, backgroundColor: theme.bgBase }}
                              >
                                ⬡
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="text-xs font-semibold truncate" style={{ color: theme.textPrimary }}>
                                {st.label}
                              </div>
                              <div className="text-[10px] leading-snug line-clamp-2 mt-0.5" style={{ color: theme.textMuted }}>
                                {st.detail}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-300">Sphere Mesh Density</label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {[
                          { v: 1, label: "Low" },
                          { v: 2, label: "Med" },
                          { v: 3, label: "High" },
                        ].map((d) => (
                          <button
                            key={d.v}
                            type="button"
                            onClick={() => void updateUi({ sphere_density: d.v })}
                            className={`py-1.5 rounded border text-xs font-mono ${
                              config.ui.sphere_density === d.v
                                ? "bg-white/10 text-white"
                                : "border-white/10 text-slate-400"
                            }`}
                            style={{
                              borderColor: config.ui.sphere_density === d.v ? theme.accent : undefined,
                            }}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-slate-300">
                        <label htmlFor="glow-slider">Core Glow Intensity</label>
                        <span className="font-mono tabular-nums">
                          {(config.ui.glow_intensity ?? 0.95).toFixed(2)}
                        </span>
                      </div>
                      <input
                        id="glow-slider"
                        type="range"
                        min={0.2}
                        max={1.5}
                        step={0.05}
                        value={config.ui.glow_intensity ?? 0.95}
                        onChange={(e) => void updateUi({ glow_intensity: Number(e.target.value) })}
                        className="w-full accent-cyan-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-xs text-slate-300">
                        <label htmlFor="opacity-slider">HUD Opacity</label>
                        <span className="font-mono tabular-nums">{config.ui.window_opacity.toFixed(2)}</span>
                      </div>
                      <input
                        id="opacity-slider"
                        type="range"
                        min={0.75}
                        max={1}
                        step={0.01}
                        value={config.ui.window_opacity}
                        onChange={(e) => void updateUi({ window_opacity: Number(e.target.value) })}
                        className="w-full accent-cyan-400"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-5 pt-2 border-t text-xs" style={{ borderColor: theme.border, color: theme.textPrimary }}>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(config.ui.show_matrix_rain)}
                        onChange={(e) => void updateUi({ show_matrix_rain: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                      />
                      Hex Matrix Rain Backdrop
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(config.ui.show_left_panel)}
                        onChange={(e) => void updateUi({ show_left_panel: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                      />
                      Show System Monitor Sidebar
                    </label>
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(config.ui.show_right_panel)}
                        onChange={(e) => void updateUi({ show_right_panel: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                      />
                      Show Chat Sidebar
                    </label>
                  </div>
                </div>

                {/* Floating Customizable Companion Icon & Browser Overlay Controls */}
                <div
                  className="rounded-xl border p-4 space-y-3"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                        Floating Background JARVIS Icon &amp; Browser Companion
                      </div>
                      <div className="text-xs mt-0.5" style={{ color: theme.textMuted }}>
                        Hidden while the main window is open; appears automatically when you close/minimize to background tray, drags anywhere (including outside the window via Pop-Out or Chrome Extension), and summarizes pages by voice.
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: theme.textPrimary }}>
                      <input
                        type="checkbox"
                        checked={config.ui.floating_orb_enabled !== false}
                        onChange={(e) => void updateUi({ floating_orb_enabled: e.target.checked })}
                        style={{ accentColor: theme.accent }}
                      />
                      Enable Background Orb
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                    <div className="space-y-1.5">
                      <span className="text-xs" style={{ color: theme.textMuted }}>Corner / Center Anchor</span>
                      <div className="grid grid-cols-5 gap-1.5 text-[11px] font-mono">
                        {(
                          [
                            { id: "top-left", label: "Top-L" },
                            { id: "top-right", label: "Top-R" },
                            { id: "center", label: "Middle" },
                            { id: "bottom-left", label: "Bot-L" },
                            { id: "bottom-right", label: "Bot-R" },
                          ] as const
                        ).map((pos) => (
                          <button
                            key={pos.id}
                            type="button"
                            onClick={() => void updateUi({ floating_orb_position: pos.id })}
                            className="py-1.5 rounded border"
                            style={{
                              borderColor: config.ui.floating_orb_position === pos.id ? theme.accent : theme.border,
                              backgroundColor: config.ui.floating_orb_position === pos.id ? theme.accentSoft : theme.bgCard,
                              color: config.ui.floating_orb_position === pos.id ? theme.accent : theme.textMuted,
                            }}
                          >
                            {pos.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-xs" style={{ color: theme.textMuted }}>
                        <label htmlFor="orb-size-slider">Floating Icon Size</label>
                        <span className="font-mono tabular-nums">{config.ui.floating_orb_size || 54}px</span>
                      </div>
                      <input
                        id="orb-size-slider"
                        type="range"
                        min={40}
                        max={84}
                        step={2}
                        value={config.ui.floating_orb_size || 54}
                        onChange={(e) => void updateUi({ floating_orb_size: Number(e.target.value) })}
                        className="w-full"
                        style={{ accentColor: theme.accent }}
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                    <a
                      href="/api/browser-companion/chrome-extension.zip"
                      download="jarvis-browser-extension.zip"
                      className="px-3 py-1.5 rounded-lg border font-medium"
                      style={{ borderColor: theme.borderStrong, backgroundColor: theme.accentSoft, color: theme.accent }}
                    >
                      Download Chrome / Edge Browser Extension (.zip)
                    </a>
                    <a
                      href="/api/browser-companion/userscript"
                      download="jarvis-browser-companion.user.js"
                      className="px-3 py-1.5 rounded-lg border font-medium"
                      style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
                    >
                      Download Cross-Browser Userscript (.user.js)
                    </a>
                  </div>
                </div>
              </>
            )}

            {activeTab === "hand_tracking" && (
              <VisionStudioView
                config={config}
                onUpdateConfig={onUpdateConfig}
                onHandFrame={onHandFrame}
                onTriggerMacro={onTriggerMacro}
                accentColor={theme.accent}
              />
            )}

            {activeTab === "os_assistant" && (
              <OsAssistantView config={config} accentColor={theme.accent} onUpdateConfig={onUpdateConfig} />
            )}

            {activeTab === "providers" && (
              <ProvidersView
                config={config}
                onUpdateConfig={onUpdateConfig}
                onOpenExplorer={() => onSelectTab("web_explorer")}
                accentColor={theme.accent}
              />
            )}

            {activeTab === "web_explorer" && (
              <WebExplorerView
                accentColor={theme.accent}
                theme={theme}
                activeLocalModel={config.providers.active_local_model}
                onModelActivated={onConversationsSynced}
              />
            )}

            {activeTab === "connected_apps" && (
              <SettingsSyncView
                config={config}
                onUpdateConfig={onUpdateConfig}
                telemetry={telemetry}
                onConversationsSynced={onConversationsSynced}
                accentColor={theme.accent}
              />
            )}

            {activeTab === "plugins" && <PluginsView accentColor={theme.accent} />}

            {activeTab === "security" && (
              <div className="space-y-6">
                <PermissionsView
                  config={config}
                  onUpdateConfig={onUpdateConfig}
                  onTriggerKillSwitch={onTriggerKillSwitch}
                />

                <div
                  className="rounded-xl border p-4 space-y-3"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                    Cloud API Key & Sovereign Offline Mode
                  </div>
                  <p className="text-xs text-slate-400">
                    Remove GEMINI_API_KEY from Jarvis and switch to strict offline sovereign local mode.
                  </p>
                  <button
                    type="button"
                    onClick={async () => {
                      await fetch("/api/config/clear-api-key", { method: "POST" });
                      window.location.reload();
                    }}
                    className="px-3 py-1.5 rounded-lg border border-red-500/40 bg-red-950/30 text-xs text-red-300 font-mono"
                  >
                    Remove API Key & Run Fully Offline
                  </button>
                </div>

                <div
                  className="rounded-xl border p-4 space-y-2.5"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  <div className="text-xs font-mono uppercase tracking-wider" style={{ color: theme.accent }}>
                    AI Self-Modification Workspace Backups (.jarvis-data/backups)
                  </div>
                  {backups.length > 0 ? (
                    <div className="space-y-1">
                      {backups.map((b) => (
                        <div
                          key={b.filename}
                          className="flex items-center justify-between text-xs font-mono text-slate-300 border border-white/10 rounded px-2.5 py-1.5"
                        >
                          <span className="truncate">{b.filename}</span>
                          <span className="text-slate-400 shrink-0">
                            {(b.size_bytes / 1024).toFixed(1)} KB
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400">
                      No AI workspace self-modification backups recorded yet.
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "memory" && (
              <div data-setting-id="live-memory-system" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-2xl font-semibold flex items-center gap-2" style={{ color: theme.accent }}>
                      Live Memory System
                      <span className="px-2 py-0.5 rounded-full border text-[11px] font-mono" style={{ borderColor: theme.border }}>
                        {memories.length} Saved
                      </span>
                    </h2>
                    <p className="text-xs mt-1" style={{ color: theme.textMuted }}>
                      JARVIS automatically recalls and updates live conversation facts, locations, preferences, and social contacts in SQLite.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-200 cursor-pointer border border-white/15 rounded-lg px-2.5 py-1.5">
                      <input
                        type="checkbox"
                        checked={liveMemAuto}
                        onChange={(e) => setLiveMemAuto(e.target.checked)}
                        style={{ accentColor: theme.accent }}
                      />
                      Live Auto-Sync
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        void fetch(`/api/memories?q=${encodeURIComponent(memSearch)}`)
                          .then((r) => r.json())
                          .then((d) => setMemories(d.memories || []))
                      }
                      className="px-3 py-1.5 rounded-lg border border-white/15 text-xs text-slate-200 hover:bg-white/5"
                    >
                      Refresh Now
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {["all", "live_memory", "social_contacts", "preferences", "profile"].map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setMemFilterCat(cat)}
                      className="px-2.5 py-1 rounded-md border text-[11px] font-mono uppercase"
                      style={{
                        borderColor: memFilterCat === cat ? theme.accent : theme.border,
                        backgroundColor: memFilterCat === cat ? theme.accentSoft : theme.bgCard,
                        color: memFilterCat === cat ? theme.accent : theme.textMuted,
                      }}
                    >
                      {cat.replace("_", " ")}
                    </button>
                  ))}
                </div>

                <form onSubmit={addMemory} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={memCategory}
                    onChange={(e) => setMemCategory(e.target.value)}
                    placeholder="Category"
                    className="sm:col-span-3 bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                  />
                  <input
                    type="text"
                    value={memKey}
                    onChange={(e) => setMemKey(e.target.value)}
                    placeholder="Memory key"
                    className="sm:col-span-3 bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                  />
                  <input
                    type="text"
                    value={memVal}
                    onChange={(e) => setMemVal(e.target.value)}
                    placeholder="Value or preference"
                    className="sm:col-span-4 bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                  />
                  <button
                    type="submit"
                    className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg text-xs font-semibold text-slate-950 py-2"
                    style={{ backgroundColor: theme.accent }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Remember
                  </button>
                </form>

                <input
                  type="search"
                  value={memSearch}
                  onChange={(e) => setMemSearch(e.target.value)}
                  placeholder="Filter saved live memories..."
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                />

                <div className="space-y-2">
                  {memories
                    .filter((m) => memFilterCat === "all" || m.category === memFilterCat)
                    .map((mem) => (
                      <div
                        key={mem.id}
                        className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-black/35 px-3 py-2.5 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-slate-400 text-[10px]">
                            {mem.category} · {mem.key} · {mem.source === "auto_memory" ? "auto-learned" : mem.source || "manual"}
                          </div>
                          <div className="text-slate-100 mt-0.5">{mem.value}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void deleteMemory(mem.id)}
                          aria-label={`Delete memory ${mem.key}`}
                          className="p-1 text-slate-500 hover:text-red-400"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  {memories.filter((m) => memFilterCat === "all" || m.category === memFilterCat).length === 0 && (
                    <div className="text-xs text-slate-400 flex items-center gap-2 py-4">
                      <Sparkles className="w-4 h-4" /> No stored memories match your filter.
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
