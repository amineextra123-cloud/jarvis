import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  FileCode2,
  Film,
  Folder,
  FolderGit2,
  FolderTree,
  Gamepad2,
  Globe,
  Hand,
  HardDrive,
  LayoutGrid,
  MessageSquare,
  Mic,
  MicOff,
  Orbit,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  SlidersHorizontal,
  Square,
  Terminal,
  Upload,
  Volume2,
} from "lucide-react";
import { speakJarvisReply, unlockPlaybackFromGesture, type AudioSampleState } from "../lib/audioEngine";
import { parseBlendHeaderAndBlocks, type BlendFileHeaderInfo } from "../lib/blendParser";
import type { DeviceEdition } from "../lib/deviceMode";
import type { HandTrackingFrame } from "../lib/handTracking";
import { getUiLocale } from "../lib/i18n";
import {
  MODEL_3D_ACCEPT_ATTR,
  buildImportedHologramBlueprint,
  extractModelExtension,
  isSupported3DExtension,
} from "../lib/model3dLoader";
import type { HudTheme } from "../lib/themes";
import type {
  ChatMessageRecord,
  ConversationSummary,
  CustomGestureRule,
  DetectedLocalModel,
  HologramBlueprint,
  HologramPart,
  JarvisConfig,
  ProjectSummarySnapshot,
  SentinelAlert,
  SettingsTabId,
  SystemTelemetry,
  ToolExecutionRecord,
} from "../types/jarvis";
import { EarthGlobeView } from "./EarthGlobeView";
import { HologramViewport, type HologramViewportMode } from "./HologramViewport";
import { InlineHandCameraPanel } from "./InlineHandCameraPanel";

interface TelemetryPoint {
  cpu: number;
  mem: number;
}

interface CommandCenterViewProps {
  config: JarvisConfig;
  theme: HudTheme;
  telemetry: SystemTelemetry | null;
  telemetryHistory: TelemetryPoint[];
  alerts: SentinelAlert[];
  projectSummary: ProjectSummarySnapshot | null;
  workspaceFiles: string[];
  onRefreshSummary: (activeFile?: string) => Promise<void>;
  onToggleAutoScan: (enabled: boolean) => Promise<void>;
  conversations: ConversationSummary[];
  activeConversationId: string;
  onSelectConversation: (id: string) => void;
  onCreateConversation: () => Promise<void>;
  messages: ChatMessageRecord[];
  streamingText: string;
  streamingTools: ToolExecutionRecord[];
  isStreaming: boolean;
  onSendPrompt: (prompt: string, confirmed?: boolean) => Promise<void>;
  onAbort: () => Promise<void>;
  hologramMode: HologramViewportMode;
  onSetHologramMode: (mode: HologramViewportMode) => void;
  blueprint: HologramBlueprint | null;
  onClearHologram: () => Promise<void>;
  onUpdateBlueprintPart: (
    partId: string,
    patch: Partial<Pick<HologramPart, "basePosition" | "baseRotation" | "scale" | "color" | "wireframeColor" | "visible">>
  ) => void;
  explodeFactor: number;
  onChangeExplodeFactor: (val: number) => void;
  selectedPartId: string | null;
  onSelectPart: (partId: string | null) => void;
  partOverrides: Record<
    string,
    Partial<Pick<HologramPart, "basePosition" | "baseRotation" | "scale" | "color" | "wireframeColor" | "visible">>
  >;
  onResetHologramModifications: () => void;
  micMuted: boolean;
  onToggleMicMute: () => void;
  sampleAudio: () => AudioSampleState;
  speakingTts: boolean;
  liveTranscript?: string;
  isDictating?: boolean;
  onToggleDictation?: () => void;
  handCursor: { x: number; y: number; active: boolean; gesture: string } | null;
  handRotationOffset: { yaw: number; pitch: number; zoom: number };
  globeFocusQuery?: string;
  handTrackingInline: boolean;
  onSetHandTrackingInline: (open: boolean) => void;
  onHandFrame: (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => void;
  onOpenSettingsTab: (tab: SettingsTabId) => void;
  routingLabel: string;
  deviceEdition?: DeviceEdition;
  onUpdateConfig: (patch: Partial<JarvisConfig>) => Promise<void>;
  audioPlaybackBlocked?: boolean;
  onUnlockAudioPlayback?: () => void;
}

type LeftTab = "sys" | "exp" | "act";
type RightTab = "chat" | "context" | "tasks" | "term";
type PhoneStageTab = "core" | "chat" | "map" | "sys" | "more";
type TabletDockTab = "chat" | "sys" | "exp" | "term" | "tasks" | "act";

const PART_COLORS = ["#0ea5e9", "#06b6d4", "#f59e0b", "#10b981", "#8b5cf6", "#ef4444"];

function formatUptime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
}

function formatNetRate(bytesPerSec: number): { text: string; pct: number } {
  const kbps = bytesPerSec / 1024;
  if (kbps >= 1024) {
    const mbps = kbps / 1024;
    return { text: `${mbps.toFixed(1)}MB/s`, pct: Math.min(100, Math.max(12, mbps * 12)) };
  }
  return { text: `${Math.round(kbps)}KB/s`, pct: Math.min(100, kbps > 0 ? Math.max(8, kbps / 8) : 0) };
}

function RadialGauge({
  label,
  sublabel,
  valueText,
  pct,
  color,
  trackColor,
}: {
  label: string;
  sublabel: string;
  valueText: string;
  pct: number | null;
  color: string;
  trackColor: string;
}) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const clamped = pct === null ? 0 : Math.max(0, Math.min(100, pct));
  const offset = c - (clamped / 100) * c;

  return (
    <div className="flex flex-col items-center justify-center py-0.5">
      <div className="relative w-[78px] h-[78px] flex items-center justify-center">
        <svg viewBox="0 0 76 76" className="w-full h-full -rotate-90">
          <circle cx="38" cy="38" r={r} fill="none" stroke={trackColor} strokeWidth="4.5" />
          {pct !== null && (
            <circle
              cx="38"
              cy="38"
              r={r}
              fill="none"
              stroke={color}
              strokeWidth="4.5"
              strokeLinecap="round"
              strokeDasharray={c}
              strokeDashoffset={offset}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
          <span className="text-[9px] font-mono tracking-wider text-slate-400">{label}</span>
          <span
            className="text-[11px] font-bold font-mono tabular-nums"
            style={{ color: pct === null ? "#64748b" : color }}
          >
            {valueText}
          </span>
          <span className="text-[8px] font-mono text-slate-500 uppercase">{sublabel}</span>
        </div>
      </div>
    </div>
  );
}

function LoadHistoryChart({
  points,
  cpuColor,
  memColor,
  borderColor,
  bgCard,
  textMuted,
}: {
  points: TelemetryPoint[];
  cpuColor: string;
  memColor: string;
  borderColor: string;
  bgCard: string;
  textMuted: string;
}) {
  const w = 240;
  const h = 110;
  const list = points.length >= 2 ? points : [{ cpu: 0, mem: 0 }, { cpu: 0, mem: 0 }];

  const toPolyline = (key: "cpu" | "mem") =>
    list
      .map((pt, idx) => {
        const x = (idx / Math.max(1, list.length - 1)) * w;
        const y = h - (Math.max(0, Math.min(100, pt[key])) / 100) * (h - 12) - 6;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

  return (
    <div
      className="rounded-lg border p-2.5 space-y-2"
      style={{ backgroundColor: bgCard, borderColor }}
    >
      <div className="flex items-center justify-between text-[10px] font-mono">
        <span className="tracking-wider" style={{ color: textMuted }}>LOAD HISTORY</span>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1 text-[9px]" style={{ color: cpuColor }}>
            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: cpuColor }} /> CPU
          </span>
          <span className="inline-flex items-center gap-1 text-[9px]" style={{ color: memColor }}>
            <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: memColor }} /> MEM
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-24 overflow-visible">
        <line x1="0" y1={h * 0.25} x2={w} y2={h * 0.25} stroke="rgba(148,163,184,0.16)" strokeDasharray="3 3" />
        <line x1="0" y1={h * 0.5} x2={w} y2={h * 0.5} stroke="rgba(148,163,184,0.22)" strokeDasharray="3 3" />
        <line x1="0" y1={h * 0.75} x2={w} y2={h * 0.75} stroke="rgba(148,163,184,0.16)" strokeDasharray="3 3" />
        <polyline fill="none" stroke={cpuColor} strokeWidth="1.8" points={toPolyline("cpu")} />
        <polyline fill="none" stroke={memColor} strokeWidth="1.8" points={toPolyline("mem")} />
      </svg>

      <div className="flex justify-between text-[9px] font-mono" style={{ color: textMuted }}>
        <span>-60s</span>
        <span>NOW</span>
      </div>
    </div>
  );
}

function MicVuMeter({
  sampleAudio,
  isDictating,
  accentColor,
}: {
  sampleAudio: () => AudioSampleState;
  isDictating: boolean;
  accentColor: string;
}) {
  const [rms, setRms] = useState(0);

  useEffect(() => {
    const timer = setInterval(() => {
      try {
        const state = sampleAudio();
        setRms(state.gatedEnergy || state.rms || 0);
      } catch {
        // ignore
      }
    }, 70);
    return () => clearInterval(timer);
  }, [sampleAudio]);

  const heightPct = Math.min(100, Math.max(12, rms * 180));
  return (
    <div
      className="flex items-end gap-0.5 px-1.5 py-1 rounded border bg-black/40 h-7 w-9 justify-center"
      style={{ borderColor: isDictating ? "#10B981" : "rgba(255,255,255,0.15)" }}
      title={`Mic Audio Level: ${(rms * 100).toFixed(0)}%`}
    >
      <span className="w-1 rounded-full transition-all duration-75" style={{ height: `${heightPct}%`, backgroundColor: rms > 0.02 ? accentColor : "#64748b" }} />
      <span className="w-1 rounded-full transition-all duration-75" style={{ height: `${Math.min(100, heightPct * 0.85)}%`, backgroundColor: rms > 0.02 ? accentColor : "#64748b" }} />
    </div>
  );
}

export function CommandCenterView({
  config,
  theme,
  telemetry,
  telemetryHistory,
  alerts,
  projectSummary,
  workspaceFiles,
  onRefreshSummary,
  onToggleAutoScan,
  conversations,
  activeConversationId,
  onSelectConversation,
  onCreateConversation,
  messages,
  streamingText,
  streamingTools,
  isStreaming,
  onSendPrompt,
  onAbort,
  hologramMode,
  onSetHologramMode,
  blueprint,
  onClearHologram,
  onUpdateBlueprintPart,
  explodeFactor,
  onChangeExplodeFactor,
  selectedPartId,
  onSelectPart,
  partOverrides,
  onResetHologramModifications,
  micMuted,
  onToggleMicMute,
  sampleAudio,
  speakingTts,
  liveTranscript,
  isDictating,
  onToggleDictation,
  handCursor,
  handRotationOffset,
  globeFocusQuery,
  handTrackingInline,
  onSetHandTrackingInline,
  onHandFrame,
  onOpenSettingsTab,
  routingLabel,
  deviceEdition = "pc",
  onUpdateConfig,
  audioPlaybackBlocked = false,
  onUnlockAudioPlayback,
}: CommandCenterViewProps) {
  const [leftTab, setLeftTab] = useState<LeftTab>("sys");
  const [rightTab, setRightTab] = useState<RightTab>("chat");
  const [phoneStage, setPhoneStage] = useState<PhoneStageTab>("core");
  const [tabletDockTab, setTabletDockTab] = useState<TabletDockTab>("chat");

  const [modeTransitionPaused, setModeTransitionPaused] = useState(false);

  useEffect(() => {
    setModeTransitionPaused(true);
    const t = window.setTimeout(() => setModeTransitionPaused(false), 450);
    return () => window.clearTimeout(t);
  }, [hologramMode]);

  useEffect(() => {
    if (hologramMode === "globe") {
      setPhoneStage("map");
    }
  }, [hologramMode]);

  useEffect(() => {
    if (handTrackingInline) {
      setPhoneStage("core");
    }
  }, [handTrackingInline]);

  // Interactive Sandbox / Host PC Terminal state
  const [termMode, setTermMode] = useState<"sandbox" | "host">("sandbox");
  const [termInput, setTermInput] = useState("");
  const [termBusy, setTermBusy] = useState(false);
  const [termHistory, setTermHistory] = useState<string[]>([]);
  const [termHistIdx, setTermHistIdx] = useState(-1);
  const [termOutput, setTermOutput] = useState<
    Array<{ id: string; mode: "sandbox" | "host"; command: string; status: string; stdout: string; stderr: string }>
  >([
    {
      id: "init",
      mode: "sandbox",
      command: "pwd",
      status: "ok",
      stdout: "JARVIS Isolated Sandbox ready (.jarvis-data/sandbox). Switch to Host PC for controlled system inspection.",
      stderr: "",
    },
  ]);

  const runTermCommand = async (rawCmd: string) => {
    const cmd = rawCmd.trim();
    if (!cmd || termBusy) return;
    setTermBusy(true);
    setTermInput("");
    setTermHistory((prev) => [cmd, ...prev.slice(0, 30)]);
    setTermHistIdx(-1);
    try {
      const resp = await fetch("/api/terminal/exec", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd, mode: termMode }),
      });
      const data = await resp.json();
      setTermOutput((prev) => [
        ...prev.slice(-30),
        {
          id: `${Date.now()}-${Math.random()}`,
          mode: data.mode || termMode,
          command: cmd,
          status: data.status || "ok",
          stdout: data.stdout || "",
          stderr: data.stderr || "",
        },
      ]);
    } catch (err) {
      setTermOutput((prev) => [
        ...prev.slice(-30),
        {
          id: `${Date.now()}-err`,
          mode: termMode,
          command: cmd,
          status: "error",
          stdout: "",
          stderr: err instanceof Error ? err.message : String(err),
        },
      ]);
    } finally {
      setTermBusy(false);
    }
  };

  const [input, setInput] = useState("");
  const [scanning, setScanning] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [lastUserPrompt, setLastUserPrompt] = useState("");
  const [detectedModels, setDetectedModels] = useState<DetectedLocalModel[]>([]);

  const [connectedFolderInput, setConnectedFolderInput] = useState(config.ui.connected_folder || ".");
  const [connectedFolderFiles, setConnectedFolderFiles] = useState<
    Array<{ relPath: string; size_bytes: number; is_3d: boolean }>
  >([]);
  const [connectedFolder3DCount, setConnectedFolder3DCount] = useState(0);

  const refreshConnectedFolder = (folderPath: string) => {
    fetch(`/api/models3d/folder?path=${encodeURIComponent(folderPath)}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.files) setConnectedFolderFiles(d.files);
        if (d.models3d) setConnectedFolder3DCount(d.models3d.length);
      })
      .catch(() => {});
  };

  useEffect(() => {
    if (leftTab === "exp") {
      refreshConnectedFolder(connectedFolderInput);
    }
  }, [leftTab, connectedFolderInput]);

  const handleConnectFolder = () => {
    const target = connectedFolderInput.trim() || ".";
    fetch("/api/models3d/folder", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder: target }),
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.files) setConnectedFolderFiles(d.files);
        if (d.models3d) setConnectedFolder3DCount(d.models3d.length);
      })
      .catch(() => {});
  };

  const handleBrowserFolderSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const fileItems = Array.from(fileList).map((f) => {
      const relPath = f.webkitRelativePath || f.name;
      const ext = extractModelExtension(relPath);
      const is3d = isSupported3DExtension(ext);
      return {
        name: f.name,
        relPath,
        ext,
        size_bytes: f.size,
        is_3d: is3d,
      };
    });
    setConnectedFolderFiles(fileItems);
    const count3d = fileItems.filter((f) => f.is_3d).length;
    setConnectedFolder3DCount(count3d);
    const topFolder = fileList[0].webkitRelativePath
      ? fileList[0].webkitRelativePath.split("/")[0]
      : "Selected Folder";
    setConnectedFolderInput(topFolder);
    fetch("/api/models3d/folder/manifest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folderName: `browser://${topFolder}`, files: fileItems }),
    }).catch(() => {});
  };

  const hologramFileInputRef = useRef<HTMLInputElement>(null);

  const handleImportHologramFile = async (file: File) => {
    const ext = extractModelExtension(file.name);
    if (!isSupported3DExtension(ext)) {
      return;
    }
    try {
      const buf = await file.arrayBuffer();
      let url = "";
      let blendInfo: BlendFileHeaderInfo | undefined;
      let convertedFromBlend = false;
      let fileSize = file.size;

      try {
        const upResp = await fetch(`/api/models3d/upload?name=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "x-filename": file.name,
          },
          body: buf,
        });
        if (upResp.ok) {
          const data = (await upResp.json()) as {
            url: string;
            size_bytes: number;
            blend_info?: BlendFileHeaderInfo;
            converted_from_blend?: boolean;
          };
          url = data.url;
          fileSize = data.size_bytes;
          blendInfo = data.blend_info;
          convertedFromBlend = Boolean(data.converted_from_blend);
        }
      } catch {
        // Offline / client-only fallback
      }

      if (!url) {
        url = URL.createObjectURL(file);
        if (ext === ".blend") {
          blendInfo = parseBlendHeaderAndBlocks(new Uint8Array(buf));
        }
      }

      const bp = buildImportedHologramBlueprint({
        name: file.name,
        ext,
        url,
        fileSize,
        accentColor: theme.accent,
        blendInfo,
        convertedFromBlend,
      });
      window.dispatchEvent(new CustomEvent("jarvis-project-hologram", { detail: bp }));
    } catch {
      // ignore invalid file read
    }
  };

  const [wireframeOnly, setWireframeOnly] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);
  const [inspectorOpen, setInspectorOpen] = useState(true);

  const locale = getUiLocale(config.ui.language);
  const handleCopyText = (id: string, txt: string) => {
    void navigator.clipboard?.writeText(txt).catch(() => {});
    setCopiedId(id);
    setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1400);
  };

  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingText, streamingTools]);

  useEffect(() => {
    if (leftTab === "exp") {
      fetch("/api/models/local-scan")
        .then((r) => r.json())
        .then((d) => setDetectedModels(d.disk_models || []))
        .catch(() => {});
    }
  }, [leftTab]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isStreaming) return;
    setLastUserPrompt(trimmed);
    setInput("");
    await onSendPrompt(trimmed, false);
  };

  const handleManualScan = async () => {
    setScanning(true);
    try {
      await onRefreshSummary(config.ui.active_file);
    } finally {
      setScanning(false);
    }
  };

  const selectedPart =
    blueprint?.parts.find((p) => p.id === selectedPartId) || blueprint?.parts[0] || null;
  const selectedOverride = selectedPart ? partOverrides[selectedPart.id] || {} : {};

  const cpuPct = telemetry?.cpu.usage_pct ?? 0;
  const memPct = telemetry?.memory.used_pct ?? 0;
  const netRate = telemetry
    ? formatNetRate(telemetry.network.rx_bytes_per_sec + telemetry.network.tx_bytes_per_sec)
    : { text: "0KB/s", pct: 0 };
  const gpuPct = telemetry?.gpu?.present ? telemetry.gpu.usage_pct : null;
  const tempC = telemetry?.cpu.temp_c ?? null;

  const hudStatus: "LISTENING" | "SPEAKING" | "THINKING" | "MICROPHONE MUTED" = micMuted
    ? "MICROPHONE MUTED"
    : isStreaming
    ? "THINKING"
    : speakingTts
    ? "SPEAKING"
    : "LISTENING";

  const coreOnly = Boolean(config.ui.core_only_fullscreen);
  const showLeft = !coreOnly && Boolean(config.ui.show_left_panel);
  const showRight = !coreOnly && Boolean(config.ui.show_right_panel);
  const isPhone = deviceEdition === "phone";
  const isTablet = deviceEdition === "tablet";

  const activeLeftTab: LeftTab = isTablet
    ? tabletDockTab === "sys" || tabletDockTab === "exp" || tabletDockTab === "act"
      ? tabletDockTab
      : leftTab
    : leftTab;

  const activeRightTab: RightTab = isTablet
    ? tabletDockTab === "chat" || tabletDockTab === "tasks" || tabletDockTab === "term"
      ? tabletDockTab
      : rightTab
    : rightTab;

  const leftPanelHeader = (
    <div
      className="flex items-center border-b px-2 pt-1.5 gap-1 shrink-0"
      style={{ borderColor: theme.border }}
    >
      {(
        [
          { id: "sys", label: "SYS" },
          { id: "exp", label: "EXP" },
          { id: "act", label: "ACT" },
        ] as Array<{ id: LeftTab; label: string }>
      ).map((tab) => {
        const active = leftTab === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => setLeftTab(tab.id)}
            className={`flex-1 ${isPhone ? "min-h-[42px]" : "py-1.5"} text-[11px] font-mono tracking-wider rounded-t border-b-2 transition-colors`}
            style={{
              borderColor: active ? theme.accent : "transparent",
              color: active ? theme.accent : theme.textMuted,
              backgroundColor: active ? theme.accentSoft : "transparent",
            }}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );

  const leftPanelBody = (
    <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
      {activeLeftTab === "sys" && (
              <>
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="font-semibold tracking-wider" style={{ color: theme.accent }}>
                    {locale.systemMonitor}
                  </span>
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full border border-emerald-500/40 bg-emerald-950/30 text-[10px] text-emerald-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Online
                  </span>
                </div>

                {/* Live Telemetry Gauges */}
                <div
                  className="rounded-lg border p-2.5 space-y-2"
                  style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}
                >
                  <div className="flex items-center justify-between text-[9px] font-mono" style={{ color: theme.textMuted }}>
                    <span>LIVE TELEMETRY</span>
                    <span style={{ color: theme.accent }}>REFRESH 4S</span>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <RadialGauge
                      label="CPU"
                      sublabel="LOAD"
                      valueText={`${cpuPct}%`}
                      pct={cpuPct}
                      color={theme.gaugeCpu}
                      trackColor="rgba(148, 163, 184, 0.2)"
                    />
                    <RadialGauge
                      label="MEM"
                      sublabel="IN USE"
                      valueText={`${memPct}%`}
                      pct={memPct}
                      color={theme.gaugeMem}
                      trackColor="rgba(148, 163, 184, 0.2)"
                    />
                    <RadialGauge
                      label="NET"
                      sublabel="TRAFFIC"
                      valueText={netRate.text}
                      pct={netRate.pct}
                      color={theme.gaugeNet}
                      trackColor="rgba(148, 163, 184, 0.2)"
                    />
                    <RadialGauge
                      label="GPU"
                      sublabel="GRAPHICS"
                      valueText={gpuPct !== null ? `${gpuPct}%` : "N/A"}
                      pct={gpuPct}
                      color={theme.accent}
                      trackColor="rgba(148, 163, 184, 0.2)"
                    />
                  </div>

                  <div className="flex justify-center">
                    <RadialGauge
                      label="TMP"
                      sublabel="THERMAL"
                      valueText={tempC !== null ? `${tempC}°C` : "N/A"}
                      pct={tempC}
                      color={tempC !== null && tempC > 80 ? "#EF4444" : theme.gaugeTmp}
                      trackColor="rgba(148, 163, 184, 0.2)"
                    />
                  </div>
                </div>

                <LoadHistoryChart
                  points={telemetryHistory}
                  cpuColor={theme.gaugeCpu}
                  memColor={theme.gaugeMem}
                  borderColor={theme.border}
                  bgCard={theme.bgCard}
                  textMuted={theme.textMuted}
                />

                {/* Authentic SYSTEM DETAILS */}
                <div
                  data-testid="system-details-card"
                  className="rounded-lg border p-2.5 space-y-1.5 font-mono text-[10px]"
                  style={{ backgroundColor: theme.bgCard, borderColor: theme.border, color: theme.textPrimary }}
                >
                  <div className="text-[9px] tracking-wider" style={{ color: theme.textMuted }}>SYSTEM DETAILS</div>
                  <div className="grid grid-cols-[74px_1fr] gap-y-1">
                    <span style={{ color: theme.textMuted }}>UPTIME</span>
                    <span className="text-right tabular-nums" style={{ color: theme.accent }}>
                      {telemetry ? formatUptime(telemetry.uptime_sec) : "--:--:--"}
                    </span>
                    <span style={{ color: theme.textMuted }}>PROCESSES</span>
                    <span className="text-right tabular-nums" style={{ color: theme.textPrimary }}>
                      {telemetry?.process_count ?? "N/A"}
                    </span>
                    <span style={{ color: theme.textMuted }}>OS</span>
                    <span className="text-right truncate" style={{ color: theme.textPrimary }}>
                      {telemetry ? `${telemetry.platform} (${telemetry.arch})` : "Detecting"}
                    </span>
                    <span style={{ color: theme.textMuted }}>USER</span>
                    <span className="text-right truncate" style={{ color: theme.textPrimary }}>
                      {telemetry ? `${telemetry.username} / Active` : "Active"}
                    </span>
                  </div>
                </div>
              </>
            )}

            {activeLeftTab === "exp" && (
              <div className="space-y-3">
                {/* Connected Working / Project Folder */}
                <div
                  data-testid="connected-folder-card"
                  className="rounded-lg border p-3 space-y-2.5 font-sans"
                  style={{ backgroundColor: "rgba(0,0,0,0.32)", borderColor: theme.border }}
                >
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[10px] font-mono tracking-wider" style={{ color: theme.accent }}>
                      <FolderGit2 className="w-3.5 h-3.5" />
                      CONNECTED FOLDER
                    </span>
                    <span className="text-[10px] font-mono text-emerald-400 flex items-center gap-1">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      Ready
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={connectedFolderInput}
                        onChange={(e) => setConnectedFolderInput(e.target.value)}
                        placeholder="/path/to/folder or ."
                        className="flex-1 bg-black/60 border border-white/15 rounded px-2.5 py-1 text-[11px] font-mono text-slate-100 placeholder-slate-500 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={handleConnectFolder}
                        className="px-2.5 py-1 rounded text-[10px] font-mono font-medium transition-colors cursor-pointer"
                        style={{ backgroundColor: theme.accentSoft, color: theme.accent, border: `1px solid ${theme.borderStrong}` }}
                      >
                        Connect
                      </button>
                    </div>

                    <div className="flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
                      <label className="cursor-pointer hover:text-slate-200 transition-colors flex items-center gap-1 font-mono">
                        <Folder className="w-3 h-3" style={{ color: theme.accent }} />
                        <span>Browse directory...</span>
                        <input
                          type="file"
                          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                          multiple
                          onChange={handleBrowserFolderSelect}
                          className="hidden"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void onSendPrompt("Inspect my connected folder and tell me all files, models, and structure inside.")}
                        className="text-[10px] font-mono hover:underline cursor-pointer"
                        style={{ color: theme.accent }}
                      >
                        Inspect in Chat →
                      </button>
                    </div>
                  </div>

                  {connectedFolderFiles.length > 0 && (
                    <div className="p-2 rounded bg-black/40 border border-white/10 space-y-1 max-h-28 overflow-y-auto font-mono text-[10px]">
                      <div className="text-slate-400 flex justify-between">
                        <span>{connectedFolderFiles.length} files detected</span>
                        <span className="font-semibold" style={{ color: theme.accent }}>{connectedFolder3DCount} 3D models</span>
                      </div>
                      {connectedFolderFiles.slice(0, 5).map((f, idx) => (
                        <div key={idx} className="flex justify-between text-slate-300 truncate">
                          <span className="truncate">{f.relPath}</span>
                          <span className="text-slate-500 pl-2 shrink-0">{(f.size_bytes / 1024).toFixed(0)}KB</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Project Summary */}
                <div
                  data-testid="project-summary-card"
                  className="rounded-lg border p-3 space-y-2"
                  style={{ backgroundColor: "rgba(0,0,0,0.3)", borderColor: theme.border }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                      <h2 className="text-xs font-semibold text-slate-100 truncate">
                        {projectSummary?.title || "Project Summary"}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={handleManualScan}
                      disabled={scanning}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono shrink-0"
                      style={{ borderColor: theme.border, color: theme.accent }}
                    >
                      <RefreshCw className={`w-3 h-3 ${scanning ? "animate-spin" : ""}`} />
                      Scan
                    </button>
                  </div>

                  <select
                    aria-label="Active workspace file"
                    value={config.ui.active_file}
                    onChange={(e) => void onRefreshSummary(e.target.value)}
                    className="w-full bg-black/50 border border-white/15 rounded px-2 py-1 text-[11px] font-mono text-slate-100"
                  >
                    {workspaceFiles.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>

                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    {projectSummary?.summary_text || "Scan workspace to build a Project Summary & 3D Hologram."}
                  </p>

                  <div className="flex items-center justify-between pt-1.5 border-t border-white/10 text-[10px]">
                    <label className="inline-flex items-center gap-1.5 text-slate-400 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={config.ui.project_summary_auto_scan}
                        onChange={(e) => void onToggleAutoScan(e.target.checked)}
                        style={{ accentColor: theme.accent }}
                      />
                      Auto ({config.ui.project_summary_interval_sec}s)
                    </label>
                    <span className="font-mono text-[10px]" style={{ color: theme.textMuted }}>
                      Voice: &ldquo;enter the hologram mode&rdquo;
                    </span>
                  </div>
                </div>

                {/* Auto-Detected Downloaded Local AI Models */}
                <div
                  className="rounded-lg border p-3 space-y-2"
                  style={{ backgroundColor: "rgba(0,0,0,0.3)", borderColor: theme.border }}
                >
                  <div className="flex items-center justify-between">
                    <span className="flex items-center gap-1.5 text-[10px] font-mono" style={{ color: theme.accent }}>
                      <HardDrive className="w-3 h-3" />
                      LOCAL AI MODELS ({detectedModels.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => onOpenSettingsTab("web_explorer")}
                      className="text-[10px] font-mono underline"
                      style={{ color: theme.accent }}
                    >
                      Web Explorer
                    </button>
                  </div>

                  {detectedModels.length > 0 ? (
                    <div className="space-y-1">
                      {detectedModels.slice(0, 5).map((dm) => (
                        <div key={dm.id} className="flex justify-between text-[10px] font-mono text-slate-300">
                          <span className="truncate">{dm.name}</span>
                          <span className="text-slate-500 shrink-0 ml-1">
                            {(dm.size_bytes / (1024 * 1024)).toFixed(0)}M
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400">
                      No local models on disk yet. Open Web Explorer to browse & download GGUF models.
                    </div>
                  )}
                </div>

                {/* Workspace File Tree */}
                <div
                  className="rounded-lg border p-3 space-y-1.5"
                  style={{ backgroundColor: "rgba(0,0,0,0.3)", borderColor: theme.border }}
                >
                  <div className="flex items-center gap-1.5 text-[10px] font-mono" style={{ color: theme.accent }}>
                    <FolderTree className="w-3 h-3" />
                    FILES ({workspaceFiles.length})
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-0.5">
                    {workspaceFiles.slice(0, 18).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => void onRefreshSummary(f)}
                        className="w-full text-left px-2 py-1 rounded text-[10px] font-mono truncate hover:bg-white/5"
                        style={{
                          color: config.ui.active_file === f ? theme.accent : theme.textMuted,
                          backgroundColor: config.ui.active_file === f ? theme.accentSoft : "transparent",
                        }}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeLeftTab === "act" && (
              <div className="space-y-2.5">
                <div className="text-[10px] font-mono tracking-wider" style={{ color: theme.accent }}>
                  SENTINEL & ACTIONS
                </div>
                {alerts.length > 0 ? (
                  alerts.map((al) => (
                    <div
                      key={al.id}
                      className="rounded-lg border border-amber-500/40 bg-amber-950/25 p-2.5 text-xs text-amber-200 space-y-1"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-[11px]">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
                        {al.title}
                      </div>
                      <p className="text-[10px] text-amber-200/80">{al.detail}</p>
                    </div>
                  ))
                ) : (
                  <div
                    className="rounded-lg border p-3 text-[11px] text-slate-400 flex items-center gap-2"
                    style={{ backgroundColor: "rgba(0,0,0,0.28)", borderColor: theme.border }}
                  >
                    <Activity className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                    All monitored sensors & services nominal.
                  </div>
                )}

                <div
                  className="rounded-lg border p-2.5 space-y-1.5 text-[10px] font-mono"
                  style={{ backgroundColor: "rgba(0,0,0,0.28)", borderColor: theme.border }}
                >
                  <div style={{ color: theme.accent }}>RECENT TOOLS</div>
                  {messages
                    .flatMap((m) => m.tool_calls || [])
                    .slice(-6)
                    .reverse()
                    .map((tc) => (
                      <div key={tc.id} className="flex items-center justify-between text-slate-300">
                        <span className="truncate">{tc.name}</span>
                        <span style={{ color: theme.accent }}>{tc.status || "done"}</span>
                      </div>
                    ))}
                </div>
              </div>
            )}
    </div>
  );

  const centerStageSection = (
      <section
        className={`flex-1 min-w-0 min-h-0 flex flex-col relative overflow-hidden ${
          coreOnly ? "" : "rounded-xl border"
        }`}
        style={{
          backgroundColor: theme.bgBase,
          borderColor: coreOnly ? "transparent" : theme.border,
        }}
      >
        {/* Parts Inspector toggle (only while a project hologram is active) */}
        {hologramMode === "project" && blueprint && (
          <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[10px] font-mono"
              style={{
                backgroundColor: "rgba(4,11,20,0.8)",
                borderColor: theme.border,
                color: theme.accent,
              }}
            >
              <SlidersHorizontal className="w-3 h-3" />
              Parts
            </button>
          </div>
        )}

        {/* Unobstructed 3D Hologram / Earth Globe Canvas (keeps Three.js core mounted across mode switches to eliminate lag) */}
        <div className="flex-1 min-h-0 relative">
          {hologramMode === "globe" && (
            <EarthGlobeView
              theme={theme}
              handRotationOffset={handRotationOffset}
              focusQuery={globeFocusQuery}
              onClose={() => onSetHologramMode("core")}
            />
          )}
          <div className={hologramMode === "globe" ? "hidden" : "w-full h-full"}>
            <HologramViewport
              mode={hologramMode === "globe" ? "core" : hologramMode}
              blueprint={blueprint}
              explodeFactor={explodeFactor}
              selectedPartId={selectedPart?.id || null}
              onSelectPart={(id) => {
                onSelectPart(id);
                setInspectorOpen(true);
              }}
              partOverrides={partOverrides}
              wireframeOnly={wireframeOnly}
              autoRotate={autoRotate}
              micMuted={micMuted}
              onToggleMicMute={onToggleMicMute}
              sampleAudio={sampleAudio}
              hudStatus={hudStatus}
              liveTranscript={liveTranscript}
              isDictating={isDictating}
              onToggleDictation={onToggleDictation}
              theme={theme}
              sphereDensity={config.ui.sphere_density ?? 3}
              glowIntensity={config.ui.glow_intensity ?? 0.95}
              orbStyle={config.ui.orb_style || "green"}
              showMatrixRain={config.ui.show_matrix_rain !== false}
              userVoiceWavesEnabled={config.voice.user_voice_waves_enabled !== false}
              orbSpeechEffect={config.voice.orb_speech_effect ?? "waves"}
              handCursor={handCursor}
              handRotationOffset={handRotationOffset}
              paused={hologramMode === "globe"}
              onImport3DFile={(f) => void handleImportHologramFile(f)}
            />
          </div>

          {handTrackingInline && (
            <InlineHandCameraPanel
              config={config}
              accentColor={theme.accent}
              onHandFrame={onHandFrame}
              onUpdateConfig={onUpdateConfig}
              onClose={() => onSetHandTrackingInline(false)}
              paused={modeTransitionPaused}
            />
          )}
        </div>

        {/* Project Hologram Disassembly & Modification Controls */}
        {hologramMode === "project" && blueprint && (
          <div
            className="border-t px-3.5 py-2.5 space-y-2 shrink-0"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
              <span className="font-semibold truncate max-w-[240px]" style={{ color: theme.accent }}>
                {blueprint.title}
              </span>
              <div className="flex items-center gap-2">
                <input
                  ref={hologramFileInputRef}
                  type="file"
                  accept={MODEL_3D_ACCEPT_ATTR}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) void handleImportHologramFile(f);
                  }}
                />
                <button
                  type="button"
                  data-testid="hologram-toolbar-import-btn"
                  onClick={() => hologramFileInputRef.current?.click()}
                  title="Import any 3D model (.blend, .glb, .gltf, .obj, .stl, .fbx, ...)"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-white/15 text-slate-300 hover:text-white hover:bg-white/10"
                >
                  <Upload className="w-3 h-3" />
                  Import 3D
                </button>
                <button
                  type="button"
                  onClick={() => setWireframeOnly((v) => !v)}
                  className={`px-2 py-0.5 rounded border ${
                    wireframeOnly ? "bg-white/10 text-white" : "border-white/15 text-slate-400"
                  }`}
                  style={{ borderColor: wireframeOnly ? theme.accent : undefined }}
                >
                  Wireframe
                </button>
                <button
                  type="button"
                  onClick={() => setAutoRotate((v) => !v)}
                  className={`px-2 py-0.5 rounded border ${
                    autoRotate ? "bg-white/10 text-white" : "border-white/15 text-slate-400"
                  }`}
                  style={{ borderColor: autoRotate ? theme.accent : undefined }}
                >
                  Orbit
                </button>
                <button
                  type="button"
                  onClick={onResetHologramModifications}
                  title="Reset part modifications"
                  className="p-1 rounded border border-white/15 text-slate-300 hover:text-white"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => void onClearHologram()}
                  title="Clear hologram back to empty standby"
                  className="px-2 py-0.5 rounded border border-rose-500/40 bg-rose-950/25 text-rose-300 hover:bg-rose-900/40"
                >
                  Clear
                </button>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <label htmlFor="explode-slider" className="text-[11px] font-mono whitespace-nowrap" style={{ color: theme.accent }}>
                SEPARATE ({Math.round(explodeFactor * 100)}%)
              </label>
              <input
                id="explode-slider"
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={explodeFactor}
                onChange={(e) => onChangeExplodeFactor(Number(e.target.value))}
                className="flex-1"
                style={{ accentColor: theme.accent }}
              />
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {blueprint.parts.map((part) => {
                const active = selectedPart?.id === part.id;
                return (
                  <button
                    key={part.id}
                    type="button"
                    onClick={() => onSelectPart(part.id)}
                    className="px-2 py-1 rounded text-[10px] font-mono whitespace-nowrap border transition-colors"
                    style={{
                      borderColor: active ? "#F59E0B" : theme.border,
                      backgroundColor: active ? "rgba(245,158,11,0.18)" : "rgba(0,0,0,0.35)",
                      color: active ? "#FDE68A" : theme.textPrimary,
                    }}
                  >
                    {part.name}
                  </button>
                );
              })}
            </div>

            {inspectorOpen && selectedPart && (
              <div
                className="rounded-lg border p-2.5 space-y-2 text-[11px]"
                style={{ backgroundColor: "rgba(0,0,0,0.35)", borderColor: theme.border }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-amber-200 font-semibold truncate">
                    {selectedPart.name} · {selectedPart.telemetryValue}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {PART_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        aria-label={`Color part ${c}`}
                        onClick={() =>
                          onUpdateBlueprintPart(selectedPart.id, { color: c, wireframeColor: c })
                        }
                        className="w-3.5 h-3.5 rounded-sm border border-white/30"
                        style={{ backgroundColor: c }}
                      />
                    ))}
                    <button
                      type="button"
                      aria-label="Toggle part visibility"
                      onClick={() =>
                        onUpdateBlueprintPart(selectedPart.id, {
                          visible: !(selectedOverride.visible ?? selectedPart.visible),
                        })
                      }
                      className="p-1 rounded border border-white/15 text-slate-200"
                    >
                      {(selectedOverride.visible ?? selectedPart.visible) ? (
                        <Eye className="w-3 h-3" />
                      ) : (
                        <EyeOff className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 font-mono text-[10px] text-slate-300">
                  <label className="space-y-0.5">
                    <span>Scale ({((selectedOverride.scale ?? selectedPart.scale) || 1).toFixed(2)}x)</span>
                    <input
                      type="range"
                      aria-label="Part scale"
                      min={0.4}
                      max={2.2}
                      step={0.05}
                      value={selectedOverride.scale ?? selectedPart.scale}
                      onChange={(e) =>
                        onUpdateBlueprintPart(selectedPart.id, { scale: Number(e.target.value) })
                      }
                      className="w-full accent-amber-400"
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span>
                      Offset X ({(selectedOverride.basePosition?.[0] ?? selectedPart.basePosition[0]).toFixed(1)})
                    </span>
                    <input
                      type="range"
                      aria-label="Part position X"
                      min={-2.5}
                      max={2.5}
                      step={0.1}
                      value={selectedOverride.basePosition?.[0] ?? selectedPart.basePosition[0]}
                      onChange={(e) => {
                        const cur = selectedOverride.basePosition ?? selectedPart.basePosition;
                        onUpdateBlueprintPart(selectedPart.id, {
                          basePosition: [Number(e.target.value), cur[1], cur[2]],
                        });
                      }}
                      className="w-full"
                      style={{ accentColor: theme.accent }}
                    />
                  </label>
                  <label className="space-y-0.5">
                    <span>
                      Offset Y ({(selectedOverride.basePosition?.[1] ?? selectedPart.basePosition[1]).toFixed(1)})
                    </span>
                    <input
                      type="range"
                      aria-label="Part position Y"
                      min={-2}
                      max={2}
                      step={0.1}
                      value={selectedOverride.basePosition?.[1] ?? selectedPart.basePosition[1]}
                      onChange={(e) => {
                        const cur = selectedOverride.basePosition ?? selectedPart.basePosition;
                        onUpdateBlueprintPart(selectedPart.id, {
                          basePosition: [cur[0], Number(e.target.value), cur[2]],
                        });
                      }}
                      className="w-full"
                      style={{ accentColor: theme.accent }}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>
        )}
      </section>
  );

  const rightPanelHeader = (
          <div
            className="flex items-center border-b px-2 pt-1.5 gap-1 shrink-0"
            style={{ borderColor: theme.border }}
          >
            {(
              [
                { id: "chat", label: "CHAT" },
                { id: "context", label: "CONTEXT" },
                { id: "tasks", label: "TASKS" },
                { id: "term", label: "TERM" },
              ] as Array<{ id: RightTab; label: string }>
            ).map((tab) => {
              const active = rightTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRightTab(tab.id)}
                  className={`flex-1 ${isPhone ? "min-h-[42px]" : "py-1.5"} text-[11px] font-mono tracking-wider rounded-t border-b-2 transition-colors`}
                  style={{
                    borderColor: active ? theme.accent : "transparent",
                    color: active ? theme.accent : theme.textMuted,
                    backgroundColor: active ? theme.accentSoft : "transparent",
                  }}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
  );

  const rightPanelBody = (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {activeRightTab === "chat" && (
            <>
              <div
                className="flex items-center justify-between px-3 py-2 border-b text-[11px] shrink-0"
                style={{ borderColor: theme.border }}
              >
                <span className="font-medium truncate" style={{ color: theme.textPrimary }}>Recent conversation</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onOpenSettingsTab("providers")}
                    className="text-[10px] font-mono px-1.5 py-0.5 rounded border"
                    style={{ color: theme.accent, borderColor: theme.border, backgroundColor: theme.bgCard }}
                    title="AI Provider & Routing Settings"
                  >
                    {routingLabel}
                  </button>
                  <button
                    type="button"
                    onClick={onCreateConversation}
                    title="New conversation"
                    className="p-1"
                    style={{ color: theme.textMuted }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-3 space-y-3">
                {messages.length === 0 && !streamingText && (
                  <div className="h-full flex flex-col items-center justify-center text-center px-4 space-y-2">
                    <div className="text-sm font-semibold" style={{ color: theme.accent }}>
                      No messages yet
                    </div>
                    <p className="text-xs" style={{ color: theme.textMuted }}>
                      Send a message to start a conversation with JARVIS.
                    </p>
                    <p className="text-[11px]" style={{ color: theme.textMuted }}>
                      Try: &ldquo;switch to hand tracking&rdquo; or &ldquo;give me the hologram of this project&rdquo;.
                    </p>
                  </div>
                )}

                {messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`flex flex-col gap-1 ${msg.role === "user" ? "items-end" : "items-start"}`}
                  >
                    <div className="flex items-center gap-2 text-[10px] font-mono" style={{ color: theme.textMuted }}>
                      <span style={{ color: msg.role === "user" ? theme.textMuted : theme.accent }}>
                        {msg.role === "user" ? "You" : "JARVIS"}
                      </span>
                      {msg.model_used && <span>· {msg.model_used}</span>}
                      {msg.role === "assistant" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              unlockPlaybackFromGesture();
                              speakJarvisReply(msg.content, {
                                enabled: true,
                                voiceId: config.voice.piper_voice_model,
                                rate: config.voice.tts_speed ?? 1.0,
                                pitch: config.voice.tts_pitch ?? 1.0,
                                changer: config.voice.voice_changer_preset,
                                fastWhisper: Boolean(config.voice.fast_whispering_enabled),
                                lang: config.ui.language,
                              });
                            }}
                            title="Play reply aloud"
                            aria-label="Play reply aloud"
                            className="inline-flex items-center gap-0.5 hover:opacity-100 opacity-75"
                            style={{ color: theme.accent }}
                          >
                            <Volume2 className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyText(msg.id, msg.content)}
                            title="Copy reply to clipboard"
                            className="inline-flex items-center gap-0.5"
                            style={{ color: theme.textMuted }}
                          >
                            {copiedId === msg.id ? (
                              <Check className="w-2.5 h-2.5 text-emerald-400" />
                            ) : (
                              <Copy className="w-2.5 h-2.5" />
                            )}
                          </button>
                        </>
                      )}
                    </div>
                    <div
                      className="max-w-[94%] rounded-lg px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap border"
                      style={{
                        backgroundColor: msg.role === "user" ? theme.accentSoft : theme.bgCard,
                        borderColor: msg.role === "user" ? theme.borderStrong : theme.border,
                        color: theme.textPrimary,
                      }}
                    >
                      {msg.content}
                    </div>

                    {msg.tool_calls?.length > 0 && (
                      <div className="w-full max-w-[94%] space-y-1 mt-0.5">
                        {msg.tool_calls.map((tc) => {
                          const open = Boolean(expandedTools[tc.id]);
                          return (
                            <div
                              key={tc.id}
                              className="rounded border text-[11px]"
                              style={{ borderColor: theme.border, backgroundColor: theme.bgCard }}
                            >
                              <div
                                className="w-full flex items-center justify-between px-2.5 py-1.5 gap-2"
                                style={{ color: theme.accent }}
                              >
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedTools((prev) => ({ ...prev, [tc.id]: !prev[tc.id] }))
                                  }
                                  className="flex-1 min-w-0 flex items-center gap-1.5 font-mono truncate text-left"
                                >
                                  {open ? <ChevronDown className="w-3 h-3 shrink-0" /> : <ChevronRight className="w-3 h-3 shrink-0" />}
                                  <span className="truncate">{tc.name}</span>
                                </button>
                                {tc.status === "awaiting_confirmation" ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const msgIdx = messages.findIndex((m) => m.id === msg.id);
                                      const priorUser =
                                        (msgIdx >= 0
                                          ? messages
                                              .slice(0, msgIdx)
                                              .reverse()
                                              .find((m) => m.role === "user")?.content
                                          : "") || lastUserPrompt;
                                      if (priorUser) void onSendPrompt(priorUser, true);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/25 border border-amber-400/50 text-amber-200 font-semibold hover:bg-amber-500/40 shrink-0"
                                  >
                                    <Check className="w-3 h-3" /> Confirm & Execute
                                  </button>
                                ) : (
                                  <span className="text-[10px] font-mono shrink-0" style={{ color: theme.textMuted }}>
                                    {tc.risk_tier || "T0"}
                                  </span>
                                )}
                              </div>
                              {Boolean((tc.result as Record<string, unknown>)?.image_url) && (
                                <div className="p-2 border-t space-y-1" style={{ borderColor: theme.border }}>
                                  <div className="text-[10px] font-mono" style={{ color: theme.accent }}>
                                    Generated Image ({String((tc.result as Record<string, unknown>)?.model || "Gemini")})
                                  </div>
                                  <img
                                    src={String((tc.result as Record<string, unknown>)?.image_url)}
                                    alt={String((tc.result as Record<string, unknown>)?.prompt || "Generated Asset")}
                                    className="w-full max-h-56 object-contain rounded border bg-black/60 shadow-lg"
                                    style={{ borderColor: theme.border }}
                                  />
                                </div>
                              )}
                              {Boolean((tc.result as Record<string, unknown>)?.video_title) && (
                                <div className="p-2 border-t space-y-1" style={{ borderColor: theme.border }}>
                                  <div className="text-[10px] font-mono flex items-center gap-1" style={{ color: theme.accent }}>
                                    <Film className="w-3 h-3" />
                                    <span>Cinematic Video Sequence</span>
                                  </div>
                                  <div className="w-full h-28 rounded border bg-black/50 flex flex-col items-center justify-center p-2 text-center" style={{ borderColor: theme.border }}>
                                    <Film className="w-5 h-5 mb-1" style={{ color: theme.accent }} />
                                    <div className="text-xs font-semibold truncate w-full" style={{ color: theme.textPrimary }}>
                                      {String((tc.result as Record<string, unknown>)?.video_title)}
                                    </div>
                                    <div className="text-[9px] font-mono mt-0.5" style={{ color: theme.textMuted }}>
                                      {String((tc.result as Record<string, unknown>)?.format || "webm")} · {String((tc.result as Record<string, unknown>)?.duration_sec || 6)}s
                                    </div>
                                  </div>
                                </div>
                              )}
                              {open && (
                                <pre className="p-2 border-t overflow-x-auto font-mono text-[10px]" style={{ borderColor: theme.border, color: theme.textPrimary }}>
                                  {JSON.stringify({ args: tc.arguments, result: tc.result }, null, 2)}
                                </pre>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}

                {(streamingText || streamingTools.length > 0) && (
                  <div className="flex flex-col items-start gap-1.5">
                    <div className="text-[10px] font-mono" style={{ color: theme.accent }}>
                      JARVIS · THINKING
                    </div>
                    {streamingTools.map((tc) => (
                      <div
                        key={tc.id}
                        className="rounded border px-2 py-1 text-[10px] font-mono"
                        style={{ borderColor: theme.border, color: theme.accent }}
                      >
                        {tc.name} ({tc.status})
                      </div>
                    ))}
                    {streamingText && (
                      <div
                        className="max-w-[94%] rounded-lg px-3 py-2 text-xs leading-relaxed border whitespace-pre-wrap"
                        style={{
                          backgroundColor: theme.bgCard,
                          borderColor: theme.border,
                          color: theme.textPrimary,
                        }}
                      >
                        {streamingText}
                      </div>
                    )}
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Composer Area */}
              <div
                className="p-2.5 border-t space-y-2 shrink-0"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard }}
              >
                {audioPlaybackBlocked && onUnlockAudioPlayback && (
                  <button
                    type="button"
                    data-testid="unlock-audio-playback-btn"
                    onClick={onUnlockAudioPlayback}
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-lg border flex items-center justify-center gap-2 text-xs font-mono font-semibold"
                    style={{
                      borderColor: theme.borderStrong,
                      backgroundColor: theme.accentSoft,
                      color: theme.accent,
                    }}
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Tap to Enable Voice Audio &amp; Replay
                  </button>
                )}
                {(isDictating || liveTranscript) && (
                  <div
                    className="px-2.5 py-1 rounded-md border text-[11px] font-mono truncate"
                    style={{
                      borderColor: isDictating ? "#10B981" : theme.border,
                      backgroundColor: isDictating ? "rgba(6, 78, 59, 0.35)" : theme.bgPanel,
                      color: isDictating ? "#34D399" : theme.accent,
                    }}
                  >
                    {liveTranscript || "Listening · speak now..."}
                  </div>
                )}
                <form onSubmit={handleSubmit} className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    placeholder={
                      isDictating
                        ? "Listening... click mic to send"
                        : liveTranscript
                        ? `Hearing: ${liveTranscript}`
                        : locale.messagePlaceholder
                    }
                    aria-label="Command input"
                    className="flex-1 min-w-0 border rounded-lg px-2.5 py-2 text-xs placeholder:text-slate-500 focus:outline-none"
                    style={{
                      borderColor: isDictating ? "#10B981" : theme.border,
                      backgroundColor: theme.bgPanel,
                      color: theme.textPrimary,
                    }}
                  />
                   {onToggleDictation && (
                     <div className="flex items-center gap-1 shrink-0">
                       <button
                         type="button"
                         data-testid="voice-dictate-btn"
                         onClick={onToggleDictation}
                         title={isDictating ? "Finish & send voice command" : "Click to speak voice command"}
                         aria-label={isDictating ? "Finish voice dictation" : "Start voice dictation"}
                         className={`${isPhone ? "min-h-[44px] min-w-[44px] flex items-center justify-center" : "p-2"} rounded-lg border shrink-0 transition-colors relative`}
                         style={{
                           borderColor: isDictating ? "#10B981" : theme.border,
                           backgroundColor: isDictating ? "rgba(16,185,129,0.22)" : "rgba(0,0,0,0.45)",
                           color: isDictating ? "#34D399" : theme.accent,
                         }}
                       >
                         <Mic className={isPhone ? "w-4 h-4" : "w-3.5 h-3.5"} />
                         {isDictating && (
                           <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-400 animate-ping" />
                         )}
                       </button>
                       {config.voice.user_voice_waves_enabled !== false && (
                         <MicVuMeter sampleAudio={sampleAudio} isDictating={Boolean(isDictating)} accentColor={theme.accent} />
                       )}
                     </div>
                   )}
                  {isStreaming ? (
                    <button
                      type="button"
                      onClick={onAbort}
                      aria-label="Interrupt generation"
                      className={`${isPhone ? "min-h-[44px] min-w-[44px] flex items-center justify-center" : "p-2"} rounded-lg bg-red-600 text-white shrink-0`}
                    >
                      <Square className={isPhone ? "w-4 h-4" : "w-3.5 h-3.5"} />
                    </button>
                  ) : (
                    <button
                      type="submit"
                      aria-label="Send"
                      className={`${isPhone ? "min-h-[44px] min-w-[44px] flex items-center justify-center" : "p-2"} rounded-lg border shrink-0 transition-colors`}
                      style={{
                        borderColor: theme.borderStrong,
                        backgroundColor: theme.accentSoft,
                        color: theme.accent,
                      }}
                    >
                      <Send className={isPhone ? "w-4 h-4" : "w-3.5 h-3.5"} />
                    </button>
                  )}
                </form>

                {/* Bottom Action Square Buttons (matching Screenshot 1 & 2 corner buttons) */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={onAbort}
                      title="Interrupt [ESC]"
                      className="w-7 h-7 rounded border border-rose-500/45 bg-rose-950/30 flex items-center justify-center text-rose-400 hover:bg-rose-900/40"
                    >
                      <Square className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={onToggleMicMute}
                      aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
                      title={micMuted ? "Unmute Microphone [F4]" : "Mute Microphone [F4]"}
                      className="w-7 h-7 rounded border flex items-center justify-center transition-colors"
                      style={{
                        borderColor: micMuted ? "rgba(244,63,94,0.65)" : theme.border,
                        backgroundColor: micMuted ? "rgba(127,29,29,0.35)" : "rgba(0,0,0,0.35)",
                        color: micMuted ? "#FB7185" : "#34D399",
                      }}
                    >
                      {micMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono text-slate-400">
                      {config.voice.tone_mode === "sarcastic" ? "SARCASTIC" : "FORMAL"} · V{config.voice.verbosity}
                    </span>
                    <span
                      className="px-1.5 py-0.5 rounded border text-[10px] font-mono"
                      style={{
                        borderColor: theme.border,
                        color: theme.accent,
                        backgroundColor: "rgba(0,0,0,0.4)",
                      }}
                    >
                      CLOSE CONFIRM ONLY
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}

          {activeRightTab === "context" && (
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-mono font-semibold" style={{ color: theme.accent }}>
                  SESSIONS & SYNC
                </span>
                <button
                  type="button"
                  onClick={onCreateConversation}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-semibold text-slate-950"
                  style={{ backgroundColor: theme.accent }}
                >
                  <Plus className="w-3 h-3" />
                  New
                </button>
              </div>

              <div className="space-y-1.5">
                {conversations.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => {
                      onSelectConversation(c.id);
                      setRightTab("chat");
                    }}
                    className="w-full text-left px-3 py-2 rounded-lg border text-xs transition-colors"
                    style={{
                      borderColor: activeConversationId === c.id ? theme.accent : theme.border,
                      backgroundColor: activeConversationId === c.id ? theme.accentSoft : "rgba(0,0,0,0.28)",
                      color: theme.textPrimary,
                    }}
                  >
                    <div className="font-medium truncate">{c.title}</div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      {new Date(c.updated_at).toLocaleString()}
                    </div>
                  </button>
                ))}
              </div>

              <div
                className="rounded-lg border p-3 space-y-2"
                style={{ backgroundColor: "rgba(0,0,0,0.3)", borderColor: theme.border }}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  <Cloud className="w-4 h-4" style={{ color: theme.accent }} />
                  Google Cloud Conversation Sync
                </div>
                <p className="text-[11px] text-slate-400">
                  Last Sync:{" "}
                  <span className="font-mono" style={{ color: theme.accent }}>
                    {config.cloud_sync.last_sync_iso
                      ? new Date(config.cloud_sync.last_sync_iso).toLocaleString()
                      : "Not synced yet"}
                  </span>
                </p>
                <button
                  type="button"
                  onClick={() => onOpenSettingsTab("connected_apps")}
                  className="w-full py-1.5 rounded border text-xs font-medium hover:bg-white/5"
                  style={{ borderColor: theme.borderStrong, color: theme.accent }}
                >
                  Configure Google Drive Sync
                </button>
              </div>
            </div>
          )}

          {activeRightTab === "tasks" && (
            <div className="flex-1 overflow-y-auto p-3 space-y-3">
              <div className="text-[11px] font-mono font-semibold" style={{ color: theme.accent }}>
                VOICE-ACTIVATED MODES
              </div>

              <div className="space-y-1.5 text-[11px]">
                {[
                  { cmd: "Enter the global map", desc: "Photorealistic 3D Earth globe" },
                  { cmd: "Enter to the hologram of the car", desc: "Dynamic 3D vehicle / object hologram" },
                  { cmd: "Enter the hologram mode", desc: "Project topology hologram" },
                  { cmd: "Enter the 3D engine", desc: "Native 3D Studio & Blender suite" },
                  { cmd: "Enter hand tracking", desc: "Webcam spatial gesture control" },
                  { cmd: "Exit map / Back to core", desc: "Return to geodesic core" },
                ].map((item) => (
                  <div
                    key={item.cmd}
                    className="rounded-lg border px-2.5 py-2 space-y-0.5"
                    style={{ backgroundColor: "rgba(0,0,0,0.3)", borderColor: theme.border }}
                  >
                    <div className="font-mono text-[10px]" style={{ color: theme.accent }}>
                      &ldquo;{item.cmd}&rdquo;
                    </div>
                    <div className="text-[10px]" style={{ color: theme.textMuted }}>
                      {item.desc}
                    </div>
                  </div>
                ))}
              </div>

              <div className="text-[11px] font-mono pt-1" style={{ color: theme.accent }}>
                GESTURE MATRIX ({config.vision.custom_gestures?.filter((g) => g.enabled).length || 0})
              </div>
              <div className="space-y-1 text-[10px] font-mono">
                {(config.vision.custom_gestures || []).slice(0, 6).map((g) => (
                  <div
                    key={g.id}
                    className="flex items-center justify-between px-2.5 py-1.5 rounded border"
                    style={{ backgroundColor: "rgba(0,0,0,0.28)", borderColor: theme.border }}
                  >
                    <span style={{ color: theme.accent }}>{g.gesture}</span>
                    <span className="text-slate-300">{g.action}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {activeRightTab === "term" && (
            <div data-testid="jarvis-terminal-tab" className="flex-1 min-h-0 flex flex-col p-2.5 gap-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-mono font-semibold" style={{ color: theme.accent }}>
                  <Terminal className="w-3.5 h-3.5" />
                  <span>TERMINAL</span>
                </div>
                <div className="flex items-center gap-1 rounded border p-0.5 text-[10px] font-mono" style={{ borderColor: theme.border }}>
                  <button
                    type="button"
                    data-testid="term-mode-sandbox"
                    onClick={() => setTermMode("sandbox")}
                    className="px-2 py-0.5 rounded transition-colors"
                    style={{
                      backgroundColor: termMode === "sandbox" ? theme.accentSoft : "transparent",
                      color: termMode === "sandbox" ? theme.accent : theme.textMuted,
                    }}
                  >
                    Sandbox
                  </button>
                  <button
                    type="button"
                    data-testid="term-mode-host"
                    onClick={() => setTermMode("host")}
                    className="px-2 py-0.5 rounded transition-colors"
                    style={{
                      backgroundColor: termMode === "host" ? theme.accentSoft : "transparent",
                      color: termMode === "host" ? theme.accent : theme.textMuted,
                    }}
                  >
                    Host PC
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1">
                {["ls", "pwd", "node -v", "uname -a", "whoami", "df -h"].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => void runTermCommand(chip)}
                    className="px-1.5 py-0.5 rounded border text-[10px] font-mono hover:bg-white/5"
                    style={{ borderColor: theme.border, color: theme.textMuted }}
                  >
                    {chip}
                  </button>
                ))}
              </div>

              <div
                data-testid="term-output-log"
                className="flex-1 min-h-0 overflow-y-auto rounded-lg border p-2.5 font-mono text-[11px] space-y-2"
                style={{ backgroundColor: theme.bgBase, borderColor: theme.border, color: theme.textPrimary }}
              >
                {termOutput.map((entry) => (
                  <div key={entry.id} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[10px]" style={{ color: theme.accent }}>
                      <span>
                        [{entry.mode.toUpperCase()}]$ {entry.command}
                      </span>
                      <span style={{ color: entry.status === "ok" ? theme.textMuted : "#FB7185" }}>
                        {entry.status}
                      </span>
                    </div>
                    {entry.stdout && (
                      <pre className="whitespace-pre-wrap break-all leading-snug" style={{ color: theme.textPrimary }}>
                        {entry.stdout}
                      </pre>
                    )}
                    {entry.stderr && (
                      <pre className="whitespace-pre-wrap break-all leading-snug text-rose-400">
                        {entry.stderr}
                      </pre>
                    )}
                  </div>
                ))}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runTermCommand(termInput);
                }}
                className="flex items-center gap-1.5"
              >
                <input
                  type="text"
                  data-testid="term-command-input"
                  value={termInput}
                  onChange={(e) => setTermInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowUp" && termHistory.length > 0) {
                      e.preventDefault();
                      const nextIdx = Math.min(termHistory.length - 1, termHistIdx + 1);
                      setTermHistIdx(nextIdx);
                      setTermInput(termHistory[nextIdx] || "");
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      const nextIdx = termHistIdx - 1;
                      if (nextIdx < 0) {
                        setTermHistIdx(-1);
                        setTermInput("");
                      } else {
                        setTermHistIdx(nextIdx);
                        setTermInput(termHistory[nextIdx] || "");
                      }
                    }
                  }}
                  placeholder={termMode === "sandbox" ? "Run in .jarvis-data/sandbox..." : "Run safe Host PC command..."}
                  aria-label="Terminal command input"
                  className="flex-1 min-w-0 rounded-lg border px-2.5 py-1.5 text-[11px] font-mono focus:outline-none"
                  style={{
                    backgroundColor: theme.bgCard,
                    borderColor: theme.border,
                    color: theme.textPrimary,
                  }}
                />
                <button
                  type="submit"
                  disabled={termBusy}
                  className="px-2.5 py-1.5 rounded-lg border text-[11px] font-mono font-semibold shrink-0"
                  style={{
                    borderColor: theme.borderStrong,
                    backgroundColor: theme.accentSoft,
                    color: theme.accent,
                  }}
                >
                  {termBusy ? "..." : "Run"}
                </button>
              </form>
            </div>
          )}
    </div>
  );

  // PHONE EDITION: Focused single-stage workspace + fixed bottom 5-tab thumb bar
  if (isPhone) {
    const phoneTabs: Array<{ id: PhoneStageTab; label: string; icon: typeof Orbit }> = [
      { id: "core", label: "Core", icon: Orbit },
      { id: "chat", label: "Chat", icon: MessageSquare },
      { id: "map", label: "Map", icon: Globe },
      { id: "sys", label: "System", icon: Activity },
      { id: "more", label: "More", icon: LayoutGrid },
    ];

    return (
      <div
        className="h-full w-full flex flex-col min-h-0 overflow-hidden"
        style={{ backgroundColor: theme.bgBase }}
      >
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-1.5 gap-1.5">
          {(phoneStage === "core" || phoneStage === "map") && (
            <>
              {centerStageSection}
              {phoneStage === "core" && hologramMode === "core" && (
                <div
                  className="rounded-xl border p-2 flex items-center gap-2 shrink-0"
                  style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
                >
                  {onToggleDictation && (
                    <button
                      type="button"
                      data-testid="phone-quick-dictate-btn"
                      onClick={onToggleDictation}
                      className="flex-1 min-h-[44px] rounded-lg border px-3 flex items-center justify-center gap-2 text-xs font-mono font-semibold"
                      style={{
                        borderColor: isDictating ? "#10B981" : theme.borderStrong,
                        backgroundColor: isDictating ? "rgba(16,185,129,0.22)" : theme.accentSoft,
                        color: isDictating ? "#34D399" : theme.accent,
                      }}
                    >
                      <Mic className="w-4 h-4" />
                      {isDictating ? "Listening · Tap to Send" : "Tap to Speak"}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPhoneStage("chat")}
                    className="min-h-[44px] px-3.5 rounded-lg border text-xs font-mono flex items-center gap-1.5 shrink-0"
                    style={{
                      borderColor: theme.border,
                      backgroundColor: theme.bgCard,
                      color: theme.textPrimary,
                    }}
                  >
                    <MessageSquare className="w-4 h-4" style={{ color: theme.accent }} />
                    Type
                  </button>
                </div>
              )}
            </>
          )}

          {phoneStage === "chat" && (
            <section
              data-testid="chat-panel"
              className="flex-1 min-h-0 rounded-xl border flex flex-col overflow-hidden"
              style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
            >
              {rightPanelHeader}
              {rightPanelBody}
            </section>
          )}

          {phoneStage === "sys" && (
            <aside
              data-testid="system-monitor-panel"
              className="flex-1 min-h-0 rounded-xl border flex flex-col overflow-hidden"
              style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
            >
              {leftPanelHeader}
              {leftPanelBody}
            </aside>
          )}

          {phoneStage === "more" && (
            <div
              data-testid="phone-more-panel"
              className="flex-1 min-h-0 overflow-y-auto rounded-xl border p-3 space-y-3"
              style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-mono font-semibold tracking-wider" style={{ color: theme.accent }}>
                  JARVIS MOBILE WORKSPACE
                </span>
                <span className="text-[10px] font-mono" style={{ color: theme.textMuted }}>
                  {routingLabel}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {[
                  {
                    label: handTrackingInline ? "Close Hand Tracking Camera" : "Hand Tracking Camera",
                    sub: "Live webcam gesture cursor & 3D control",
                    icon: Hand,
                    run: () => {
                      onSetHandTrackingInline(!handTrackingInline);
                      setPhoneStage("core");
                    },
                  },
                  {
                    label: "Voice Personas & Audio",
                    sub: "Male & Female human voices, mic & noise gate",
                    icon: Mic,
                    run: () => onOpenSettingsTab("voice_audio"),
                  },
                  {
                    label: "Appearance & 20 Themes",
                    sub: "Pure Black & White, Cyan, Gold & orb styles",
                    icon: Palette,
                    run: () => onOpenSettingsTab("appearance"),
                  },
                  {
                    label: "Local AI Web Explorer",
                    sub: "Hugging Face GGUF search, images & GPU fit",
                    icon: Globe,
                    run: () => onOpenSettingsTab("web_explorer"),
                  },
                  {
                    label: "Connected Apps & Social",
                    sub: "WhatsApp, Discord auto-replies & Google Drive sync",
                    icon: Box,
                    run: () => onOpenSettingsTab("connected_apps"),
                  },
                  {
                    label: "AI Providers & Routing",
                    sub: "Auto Cloud / Offline Local model switcher",
                    icon: Cpu,
                    run: () => onOpenSettingsTab("providers"),
                  },
                  {
                    label: "OS Suite, Games & AppImage",
                    sub: "Controller remapping, Darija translate & packages",
                    icon: Gamepad2,
                    run: () => onOpenSettingsTab("os_assistant"),
                  },
                ].map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.label}
                      type="button"
                      onClick={item.run}
                      className="min-h-[54px] w-full rounded-xl border px-3.5 py-2.5 flex items-center gap-3 text-left"
                      style={{ backgroundColor: theme.bgCard, borderColor: theme.border }}
                    >
                      <div
                        className="w-9 h-9 rounded-lg border flex items-center justify-center shrink-0"
                        style={{ borderColor: theme.border, backgroundColor: theme.accentSoft }}
                      >
                        <Icon className="w-4 h-4" style={{ color: theme.accent }} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-semibold truncate" style={{ color: theme.textPrimary }}>
                          {item.label}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: theme.textMuted }}>
                          {item.sub}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <nav
          data-testid="phone-bottom-nav"
          aria-label="Phone navigation"
          className="h-14 pb-[env(safe-area-inset-bottom)] shrink-0 border-t grid grid-cols-5 px-1"
          style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
        >
          {phoneTabs.map((tab) => {
            const Icon = tab.icon;
            const active = phoneStage === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`phone-nav-${tab.id}`}
                onClick={() => {
                  if (tab.id === "map") {
                    onSetHologramMode("globe");
                    setPhoneStage("map");
                  } else if (tab.id === "core") {
                    if (hologramMode === "globe") {
                      onSetHologramMode("core");
                    }
                    setPhoneStage("core");
                  } else {
                    setPhoneStage(tab.id);
                  }
                }}
                className="min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-lg text-[10px] font-mono transition-colors"
                style={{
                  color: active ? theme.accent : theme.textMuted,
                  backgroundColor: active ? theme.accentSoft : "transparent",
                }}
              >
                <Icon className="w-4 h-4" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    );
  }

  // TABLET EDITION: Balanced 2-pane workspace (Center Stage + Unified Right Dock)
  if (isTablet) {
    const tabletTabs: Array<{ id: TabletDockTab; label: string }> = [
      { id: "chat", label: "CHAT" },
      { id: "sys", label: "SYS" },
      { id: "exp", label: "EXP" },
      { id: "term", label: "TERM" },
      { id: "tasks", label: "TASKS" },
      { id: "act", label: "ACT" },
    ];
    const showingLeftInDock = tabletDockTab === "sys" || tabletDockTab === "exp" || tabletDockTab === "act";

    return (
      <div
        className="h-full w-full flex gap-2.5 p-2.5 overflow-hidden"
        style={{ backgroundColor: theme.bgBase }}
      >
        {centerStageSection}

        {showRight && (
          <section
            data-testid="chat-panel"
            className="w-[320px] shrink-0 rounded-xl border flex flex-col min-h-0 overflow-hidden"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
          >
            <div
              className="flex items-center border-b px-1.5 pt-1.5 gap-0.5 shrink-0"
              style={{ borderColor: theme.border }}
            >
              {tabletTabs.map((tab) => {
                const active = tabletDockTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setTabletDockTab(tab.id);
                      if (tab.id === "sys" || tab.id === "exp" || tab.id === "act") {
                        setLeftTab(tab.id);
                      } else {
                        setRightTab(tab.id);
                      }
                    }}
                    className="flex-1 min-h-[38px] py-1 text-[10px] font-mono tracking-wider rounded-t border-b-2 transition-colors"
                    style={{
                      borderColor: active ? theme.accent : "transparent",
                      color: active ? theme.accent : theme.textMuted,
                      backgroundColor: active ? theme.accentSoft : "transparent",
                    }}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {showingLeftInDock ? leftPanelBody : rightPanelBody}
          </section>
        )}
      </div>
    );
  }

  // PC EDITION: Classic 3-column workstation layout
  return (
    <div
      className="h-full w-full flex gap-2.5 p-2.5 overflow-hidden"
      style={{ backgroundColor: theme.bgBase }}
    >
      {showLeft && (
        <aside
          data-testid="system-monitor-panel"
          className="w-[270px] xl:w-[288px] shrink-0 rounded-xl border flex flex-col min-h-0 overflow-hidden"
          style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
        >
          {leftPanelHeader}
          {leftPanelBody}
        </aside>
      )}

      {centerStageSection}

      {showRight && (
        <section
          data-testid="chat-panel"
          className="w-[295px] xl:w-[325px] shrink-0 rounded-xl border flex flex-col min-h-0 overflow-hidden"
          style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
        >
          {rightPanelHeader}
          {rightPanelBody}
        </section>
      )}
    </div>
  );
}
