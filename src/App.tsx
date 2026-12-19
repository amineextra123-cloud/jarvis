import { useCallback, useEffect, useRef, useState } from "react";
import {
  Command,
  Home,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Minus,
  Orbit,
  PanelLeft,
  PanelRight,
  Search,
  Settings,
  X,
} from "lucide-react";
import { CommandCenterView } from "./components/CommandCenterView";
import { FloatingJarvisOrb } from "./components/FloatingJarvisOrb";
import type { HologramViewportMode } from "./components/HologramViewport";
import { ModelStudio3DView } from "./components/ModelStudio3DView";
import { SettingsModal } from "./components/SettingsModal";
import {
  BrowserSpeechFallback,
  ContinuousAudioEngine,
  StreamingReasoningFilter,
  beginJarvisSpeechStream,
  enqueueJarvisSpeechChunk,
  finishJarvisSpeechStream,
  isBrowserSpeechRecognitionSupported,
  replayBlockedSpeechIfAny,
  shouldPreferHardwareVadPrimary,
  stopJarvisSpeech,
  subscribeAudioPlaybackBlocked,
  takeCompleteSentences,
  unlockPlaybackFromGesture,
} from "./lib/audioEngine";
import { useDeviceEdition } from "./lib/deviceMode";
import type { HandTrackingFrame } from "./lib/handTracking";
import { getHudTheme } from "./lib/themes";
import type {
  ChatMessageRecord,
  ConversationSummary,
  CustomGestureRule,
  HologramBlueprint,
  HologramPart,
  JarvisConfig,
  ProjectSummarySnapshot,
  SentinelAlert,
  SettingsTabId,
  SystemTelemetry,
  ToolExecutionRecord,
} from "./types/jarvis";
import type { HudTheme } from "./lib/themes";

function HeaderClock({ theme }: { theme: HudTheme }) {
  const [nowTime, setNowTime] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) setNowTime(new Date());
    }, 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div
      className="ml-1.5 px-3 py-0.5 rounded-lg border text-right leading-tight font-mono"
      style={{ borderColor: theme.border, backgroundColor: theme.bgCard }}
    >
      <div className="text-xs font-semibold tabular-nums" style={{ color: theme.accent }}>
        {nowTime.toLocaleTimeString([], { hour12: false })}
      </div>
      <div className="text-[9px]" style={{ color: theme.textMuted }}>
        {nowTime.toLocaleDateString([], { day: "2-digit", month: "short", year: "numeric" })}
      </div>
    </div>
  );
}

export default function App() {
  const [config, setConfig] = useState<JarvisConfig | null>(null);
  const [telemetry, setTelemetry] = useState<SystemTelemetry | null>(null);
  const [telemetryHistory, setTelemetryHistory] = useState<Array<{ cpu: number; mem: number }>>([]);
  const [alerts, setAlerts] = useState<SentinelAlert[]>([]);
  const [projectSummary, setProjectSummary] = useState<ProjectSummarySnapshot | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>(["package.json"]);

  const [providerRouteInfo, setProviderRouteInfo] = useState<{
    network_online: boolean;
    automatic_decision?: { tier: string; reason: string };
    cloud_gemini?: { configured: boolean; model: string };
  } | null>(null);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState("default-session");
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [streamingText, setStreamingText] = useState("");
  const [streamingTools, setStreamingTools] = useState<ToolExecutionRecord[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [speakingTts, setSpeakingTts] = useState(false);
  const [audioPlaybackBlocked, setAudioPlaybackBlocked] = useState(false);

  // Settings Modal, Command Palette & Background Tray Mode
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>("general");
  const [studio3dOpen, setStudio3dOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const [trayMinimized, setTrayMinimized] = useState(false);

  const { edition: deviceEdition } = useDeviceEdition("auto");

  // Continuous Always-On Audio Engine + Web Speech Fallback
  const audioEngineRef = useRef<ContinuousAudioEngine | null>(null);
  if (!audioEngineRef.current) {
    audioEngineRef.current = new ContinuousAudioEngine();
  }
  const speechFallbackRef = useRef<BrowserSpeechFallback | null>(null);
  if (!speechFallbackRef.current) {
    speechFallbackRef.current = new BrowserSpeechFallback();
  }
  const [liveTranscript, setLiveTranscript] = useState("");
  const [isDictating, setIsDictating] = useState(false);

  // Hologram & Hand Tracking State
  const [hologramMode, setHologramMode] = useState<HologramViewportMode>("core");
  const [blueprint, setBlueprint] = useState<HologramBlueprint | null>(null);
  const [explodeFactor, setExplodeFactor] = useState(0.45);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [partOverrides, setPartOverrides] = useState<
    Record<
      string,
      Partial<Pick<HologramPart, "basePosition" | "baseRotation" | "scale" | "color" | "wireframeColor" | "visible">>
    >
  >({});
  const [handCursor, setHandCursor] = useState<{
    x: number;
    y: number;
    active: boolean;
    gesture: string;
  } | null>(null);
  const globalCursorRef = useRef<HTMLDivElement>(null);
  const handCursorMetaRef = useRef<{ active: boolean; gesture: string; x: number; y: number }>({
    active: false,
    gesture: "none",
    x: 0.5,
    y: 0.5,
  });
  const lastRotUpdateRef = useRef<{ at: number; yaw: number; pitch: number; zoom: number }>({
    at: 0,
    yaw: 0,
    pitch: 0,
    zoom: 1,
  });
  const [handRotationOffset, setHandRotationOffset] = useState({ yaw: 0, pitch: 0, zoom: 1 });
  const [handTrackingInline, setHandTrackingInline] = useState(false);
  const [globeFocusQuery, setGlobeFocusQuery] = useState<string>("");

  const loadBootstrap = useCallback(async (attempt = 0): Promise<void> => {
    try {
      const [cfgResp, convResp, filesResp, sumResp, holoResp, provResp] = await Promise.all([
        fetch("/api/config"),
        fetch("/api/conversations"),
        fetch("/api/workspace/files"),
        fetch("/api/project-summary"),
        fetch("/api/hologram"),
        fetch("/api/providers/status"),
      ]);
      const cfg = (await cfgResp.json()) as JarvisConfig;
      const convData = (await convResp.json()) as { conversations: ConversationSummary[] };
      const filesData = (await filesResp.json()) as { files: string[] };
      const sumData = (await sumResp.json()) as { summary: ProjectSummarySnapshot | null };
      const holoData = (await holoResp.json()) as { blueprint: HologramBlueprint | null };
      const provData = (await provResp.json()) as {
        network_online: boolean;
        automatic_decision?: { tier: string; reason: string };
        cloud_gemini?: { configured: boolean; model: string };
      };

      setConfig(cfg);
      setConversations(convData.conversations || []);
      setWorkspaceFiles(filesData.files?.length ? filesData.files : ["package.json"]);
      setProjectSummary(sumData.summary);
      setProviderRouteInfo(provData);
      if (holoData.blueprint) {
        setBlueprint(holoData.blueprint);
        setSelectedPartId(holoData.blueprint.parts[0]?.id ?? null);
      }
      if (convData.conversations?.length) {
        setActiveConversationId(convData.conversations[0].id);
      }
    } catch {
      if (attempt < 3) {
        setTimeout(() => {
          void loadBootstrap(attempt + 1);
        }, 700);
      }
    }
  }, []);

  const loadMessages = useCallback(async (convId: string) => {
    try {
      const resp = await fetch(`/api/conversations/${encodeURIComponent(convId)}/messages`);
      if (!resp.ok) return;
      const data = (await resp.json()) as { messages: ChatMessageRecord[] };
      setMessages(data.messages || []);
    } catch {
      // Ignore transient network errors when refreshing messages
    }
  }, []);

  const pollTelemetry = useCallback(async () => {
    try {
      const resp = await fetch("/api/telemetry");
      const data = (await resp.json()) as { telemetry: SystemTelemetry; alerts: SentinelAlert[] };
      setTelemetry(data.telemetry);
      setAlerts(data.alerts || []);
      setTelemetryHistory((prev) => [
        ...prev.slice(-23),
        { cpu: data.telemetry.cpu.usage_pct, mem: data.telemetry.memory.used_pct },
      ]);
    } catch {
      // Ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
    void pollTelemetry();
    const unsubAudioBlock = subscribeAudioPlaybackBlocked(setAudioPlaybackBlocked);
    const unlockOnGesture = () => {
      audioEngineRef.current?.unlockFromGesture();
      unlockPlaybackFromGesture();
    };
    window.addEventListener("touchstart", unlockOnGesture, { passive: true });
    window.addEventListener("touchend", unlockOnGesture, { passive: true });
    window.addEventListener("pointerdown", unlockOnGesture, { passive: true });
    window.addEventListener("click", unlockOnGesture, { passive: true });
    window.addEventListener("keydown", unlockOnGesture, { passive: true });
    const timer = setInterval(() => void pollTelemetry(), 4000);
    return () => {
      clearInterval(timer);
      unsubAudioBlock();
      window.removeEventListener("touchstart", unlockOnGesture);
      window.removeEventListener("touchend", unlockOnGesture);
      window.removeEventListener("pointerdown", unlockOnGesture);
      window.removeEventListener("click", unlockOnGesture);
      window.removeEventListener("keydown", unlockOnGesture);
      audioEngineRef.current?.dispose();
    };
  }, [loadBootstrap, pollTelemetry]);

  useEffect(() => {
    if (activeConversationId) {
      void loadMessages(activeConversationId);
    }
  }, [activeConversationId, loadMessages]);

  // Arm Continuous Always-On Microphone Engine & Sync Theme CSS Variables
  useEffect(() => {
    if (!config) return;
    const engine = audioEngineRef.current!;
    const v = config.voice;
    if (v.always_on_mic !== false) {
      void engine.start({
        muted: Boolean(v.mic_muted),
        noiseSuppression: v.noise_suppression !== false,
        echoCancellation: v.echo_cancellation !== false,
        autoGain: v.auto_gain !== false,
        highpassHz: v.highpass_hz ?? 80,
        noiseGateThreshold: v.noise_gate_threshold ?? 0.01,
        silenceDurationMs: v.silence_duration_ms ?? 2000,
        inputDeviceId: v.input_device_id || "",
      });
    }
    engine.updateSettings({
      muted: Boolean(v.mic_muted),
      noiseSuppression: v.noise_suppression !== false,
      echoCancellation: v.echo_cancellation !== false,
      autoGain: v.auto_gain !== false,
      highpassHz: v.highpass_hz ?? 80,
      noiseGateThreshold: v.noise_gate_threshold ?? 0.01,
      silenceDurationMs: v.silence_duration_ms ?? 2000,
      inputDeviceId: v.input_device_id || "",
    });
    speechFallbackRef.current?.setPauseCommitMs(v.silence_duration_ms ?? 2000);

    const theme = getHudTheme(config.ui.theme_id);
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--jarvis-accent", theme.accent);
    rootStyle.setProperty("--jarvis-bg", theme.bgBase);
    rootStyle.setProperty("--jarvis-panel", theme.bgPanel);
    rootStyle.setProperty("--jarvis-border", theme.border);
  }, [config]);

  const sendPromptRef = useRef<(prompt: string, confirmed?: boolean) => Promise<void>>(async () => {});
  const chatAbortRef = useRef<AbortController | null>(null);
  const lastSpokenCommitRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  const manualDictationCommittedRef = useRef(false);
  const manualInterimTranscriptRef = useRef("");
  const ttsStartedAtRef = useRef(0);
  const speakingTtsRef = useRef(false);
  speakingTtsRef.current = speakingTts;
  const isStreamingRef = useRef(false);
  isStreamingRef.current = isStreaming;
  const isDictatingRef = useRef(false);
  isDictatingRef.current = isDictating;
  const webSpeechBrokenRef = useRef(false);

  const commitVoiceTranscript = useCallback(
    (rawText: string) => {
      const finalPrompt = String(rawText || "").trim();
      if (!finalPrompt || finalPrompt.length < 2) return false;
      const normalized = finalPrompt.toLowerCase();
      const now = Date.now();
      const isStopCommand = /^(?:jarvis\s+)?(?:stop|abort|cancel|quiet|shut up|silence)$/i.test(normalized);
      if (speakingTtsRef.current && now - ttsStartedAtRef.current < 700 && !isStopCommand) {
        return false;
      }
      if (
        lastSpokenCommitRef.current.text === normalized &&
        now - lastSpokenCommitRef.current.at < 1800
      ) {
        return false;
      }
      lastSpokenCommitRef.current = { text: normalized, at: now };

      setLiveTranscript(finalPrompt);
      if (config?.voice.barge_in_enabled !== false) {
        stopJarvisSpeech();
        audioEngineRef.current?.setSpeakingTts(false);
        setSpeakingTts(false);
      }
      unlockPlaybackFromGesture();
      audioEngineRef.current?.triggerVoicePulse(1400);
      void sendPromptRef.current(finalPrompt, false);
      setTimeout(() => setLiveTranscript((prev) => (prev === finalPrompt ? "" : prev)), 2200);
      return true;
    },
    [config?.voice.barge_in_enabled]
  );

  const commitVoiceRef = useRef(commitVoiceTranscript);
  commitVoiceRef.current = commitVoiceTranscript;

  const transcribeAndExecuteClip = useCallback(
    async (clip: { base64: string; mimeType: string; durationMs?: number; peakRms?: number; manual?: boolean }) => {
      if (manualDictationCommittedRef.current && clip.manual) {
        return;
      }
      if (!clip.manual && Date.now() - lastSpokenCommitRef.current.at < 500) {
        return;
      }
      const savedInterim = clip.manual ? manualInterimTranscriptRef.current.trim() : "";
      const commitSavedInterim = () => {
        if (clip.manual && !manualDictationCommittedRef.current && savedInterim.length >= 2) {
          manualDictationCommittedRef.current = true;
          manualInterimTranscriptRef.current = "";
          commitVoiceRef.current(savedInterim);
          return true;
        }
        return false;
      };
      try {
        setLiveTranscript("Transcribing voice...");
        const resp = await fetch("/api/audio/transcribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            audioBase64: clip.base64,
            mimeType: clip.mimeType,
            language: config?.ui.language || "en",
            manual: Boolean(clip.manual),
          }),
        });
        if (!resp.ok) {
          if (commitSavedInterim()) return;
          if (clip.manual && !manualDictationCommittedRef.current) {
            const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
            setLiveTranscript(errPayload.error || "Voice recognition unavailable — check mic or type command");
            setTimeout(() => setLiveTranscript(""), 2600);
          } else {
            setLiveTranscript((prev) => (prev === "Transcribing voice..." ? "" : prev));
          }
          return;
        }
        const data = (await resp.json()) as { text?: string; empty?: boolean; fallback?: string };
        const finalPrompt = String(data.text || "").trim();
        if (!finalPrompt || finalPrompt.length < 2) {
          if (commitSavedInterim()) return;
          if (!manualDictationCommittedRef.current && (data.fallback === "browser_speech" || clip.manual)) {
            const speech = speechFallbackRef.current;
            if (speech && isBrowserSpeechRecognitionSupported() && !speech.isActive()) {
              speech.start({
                lang: config?.ui.language || "en",
                continuousLoop: !clip.manual,
                pauseCommitMs: config?.voice.silence_duration_ms ?? 2000,
                onInterim: (txt) => setLiveTranscript(txt),
                onFinal: (txt) => commitVoiceRef.current(txt),
              });
            }
            const speechOk = speech?.isActive();
            if (!speechOk) {
              setLiveTranscript(
                clip.manual
                  ? "No clear speech detected — speak closer to the mic or tap again"
                  : "Voice audio quiet or STT busy — speak closer to mic or tap Core pill"
              );
              setTimeout(() => setLiveTranscript(""), 2600);
            } else {
              setLiveTranscript((prev) => (prev === "Transcribing voice..." ? "" : prev));
            }
          } else {
            setLiveTranscript((prev) => (prev === "Transcribing voice..." ? "" : prev));
          }
          return;
        }
        if (clip.manual) {
          manualDictationCommittedRef.current = true;
          manualInterimTranscriptRef.current = "";
        }
        commitVoiceRef.current(finalPrompt);
      } catch {
        if (commitSavedInterim()) return;
        if (clip.manual && !manualDictationCommittedRef.current) {
          setLiveTranscript("Could not reach transcription server");
          setTimeout(() => setLiveTranscript(""), 2000);
        } else {
          setLiveTranscript((prev) => (prev === "Transcribing voice..." ? "" : prev));
        }
      }
    },
    [config?.ui.language]
  );

  const transcribeClipRef = useRef(transcribeAndExecuteClip);
  transcribeClipRef.current = transcribeAndExecuteClip;

  // Explicit deterministic post-TTS echo-cooldown timer (no dependency deadlock)
  const [postTtsCooldown, setPostTtsCooldown] = useState(false);
  const postTtsCooldownRef = useRef(false);
  postTtsCooldownRef.current = postTtsCooldown;
  const wasSpeakingRef = useRef(false);
  const cooldownTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    speechFallbackRef.current?.setPaused(speakingTts || postTtsCooldown || isStreaming || isDictating);
  }, [speakingTts, postTtsCooldown, isStreaming, isDictating]);

  useEffect(() => {
    if (speakingTts) {
      wasSpeakingRef.current = true;
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
      setPostTtsCooldown(false);
      return;
    }
    if (!wasSpeakingRef.current) return;
    wasSpeakingRef.current = false;
    setPostTtsCooldown(true);
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = setTimeout(() => {
      cooldownTimerRef.current = null;
      setPostTtsCooldown(false);
    }, 220);
  }, [speakingTts]);

  useEffect(() => {
    if (!speakingTts) return;
    const watchdog = setTimeout(() => {
      stopJarvisSpeech();
      setSpeakingTts(false);
      audioEngineRef.current?.setSpeakingTts(false);
    }, 28_000);
    return () => clearTimeout(watchdog);
  }, [speakingTts]);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
    };
  }, []);

  // Continuous Always-On Hardware Voice Pipeline
  // Uses native continuous Web Speech API when available (matching Google AI Studio mic accuracy)
  // and cleanly falls back to 16kHz PCM + MediaRecorder VAD when Web Speech is unavailable.
  useEffect(() => {
    const engine = audioEngineRef.current;
    const speech = speechFallbackRef.current;
    if (typeof window === "undefined" || !config || !engine) return;
    if (config.voice.always_on_mic === false || config.voice.mic_muted) {
      engine.setVadClipHandler(false, null, null);
      if (!isDictatingRef.current && speech?.isActive()) {
        speech.stop();
      }
      return;
    }

    const enableHardwareVadFallback = () => {
      engine.setVadClipHandler(
        true,
        (clip) => {
          if (speakingTtsRef.current || isStreamingRef.current || isDictatingRef.current) {
            return;
          }
          if (postTtsCooldownRef.current && (clip.durationMs ?? 0) < 420) {
            return;
          }
          void transcribeClipRef.current(clip);
        },
        (speaking) => {
          if (
            speaking &&
            !speakingTtsRef.current &&
            !isStreamingRef.current &&
            !isDictatingRef.current
          ) {
            setLiveTranscript((prev) => (prev ? prev : "Capturing voice..."));
          } else {
            setLiveTranscript((prev) => (prev === "Capturing voice..." ? "" : prev));
          }
        }
      );
    };

    if (speech && !shouldPreferHardwareVadPrimary(webSpeechBrokenRef.current) && !isDictatingRef.current) {
      // Primary when Chromium cloud speech is available; immediately fails over to PCM+MediaRecorder on any network/permission error
      engine.setVadClipHandler(false, null, null);
      const ok = speech.start({
        lang: config.ui.language || "en",
        continuousLoop: true,
        pauseCommitMs: config.voice.silence_duration_ms ?? 2000,
        onInterim: (txt) => {
          if (!speakingTtsRef.current && !isStreamingRef.current && !isDictatingRef.current) {
            setLiveTranscript(txt);
          }
        },
        onFinal: (finalText) => {
          if (!speakingTtsRef.current && !isStreamingRef.current && !isDictatingRef.current) {
            commitVoiceRef.current(finalText);
          }
        },
        onFatalError: () => {
          webSpeechBrokenRef.current = true;
          if (!isDictatingRef.current) {
            enableHardwareVadFallback();
          }
        },
      });
      if (ok) {
        speech.setPaused(
          speakingTtsRef.current || postTtsCooldownRef.current || isStreamingRef.current || isDictatingRef.current
        );
      } else {
        enableHardwareVadFallback();
      }
    } else {
      enableHardwareVadFallback();
    }

    return () => {
      engine.setVadClipHandler(false, null, null);
      if (!isDictatingRef.current) {
        speech?.stop();
      }
    };
  }, [
    config?.ui.language,
    config?.voice.always_on_mic,
    config?.voice.mic_muted,
  ]);

  const handleUpdateConfig = useCallback(async (patch: Record<string, unknown>) => {
    try {
      const resp = await fetch("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!resp.ok) return;
      const updated = (await resp.json()) as JarvisConfig;
      setConfig(updated);
      try {
        const provResp = await fetch("/api/providers/status");
        if (provResp.ok) {
          setProviderRouteInfo(await provResp.json());
        }
      } catch {
        // ignore
      }
    } catch {
      // Ignore transient network errors when saving config
    }
  }, []);

  const handleToggleMicMute = useCallback(() => {
    if (!config) return;
    audioEngineRef.current?.unlockFromGesture();
    unlockPlaybackFromGesture();
    const nextMuted = !config.voice.mic_muted;
    audioEngineRef.current?.updateSettings({ muted: nextMuted });
    if (!nextMuted) {
      void audioEngineRef.current?.ensureMicAccess();
    } else {
      speechFallbackRef.current?.stop();
    }
    setConfig({
      ...config,
      voice: { ...config.voice, mic_muted: nextMuted },
    });
    void handleUpdateConfig({ voice: { ...config.voice, mic_muted: nextMuted } });
  }, [config, handleUpdateConfig]);

  const handleToggleDictation = useCallback(async () => {
    const engine = audioEngineRef.current;
    const speechFallback = speechFallbackRef.current;
    if (!engine) return;

    // MUST stay synchronous before any await so Chromium keeps user gesture activation
    engine.unlockFromGesture();
    unlockPlaybackFromGesture();

    if (isDictating) {
      isDictatingRef.current = false;
      setIsDictating(false);
      const speechBuffered = speechFallback?.getLatestTranscript() || "";
      const pendingText =
        speechBuffered ||
        manualInterimTranscriptRef.current.trim() ||
        liveTranscript.replace(/^(?:Listening|Capturing|Transcribing).*$/i, "").trim();
      speechFallback?.stop();
      const clip = await engine.stopManualRecording();
      if (!manualDictationCommittedRef.current && pendingText.length >= 2) {
        manualDictationCommittedRef.current = true;
        manualInterimTranscriptRef.current = "";
        commitVoiceRef.current(pendingText);
      } else if (clip && !manualDictationCommittedRef.current) {
        manualInterimTranscriptRef.current = pendingText;
        await transcribeClipRef.current({ ...clip, manual: true });
      } else if (!manualDictationCommittedRef.current) {
        manualInterimTranscriptRef.current = "";
        setLiveTranscript("No speech captured — speak closer to mic or check browser permission");
        setTimeout(() => setLiveTranscript(""), 2200);
      }
      return;
    }

    stopJarvisSpeech();
    engine.setSpeakingTts(false);
    setSpeakingTts(false);
    manualDictationCommittedRef.current = false;
    manualInterimTranscriptRef.current = "";

    if (config?.voice.mic_muted) {
      engine.updateSettings({ muted: false });
      setConfig({
        ...config,
        voice: { ...config.voice, mic_muted: false },
      });
      void handleUpdateConfig({ voice: { ...config.voice, mic_muted: false } });
    }

    // Acquire hardware mic stream for live orb waveform visualization & fallback recording
    const micOk = await engine.ensureMicAccess();

    const preferVad = shouldPreferHardwareVadPrimary(webSpeechBrokenRef.current);
    let speechStarted = false;
    if (speechFallback && !preferVad) {
      speechStarted = speechFallback.start({
        lang: config?.ui.language || "en",
        continuousLoop: false,
        pauseCommitMs: config?.voice.silence_duration_ms ?? 2000,
        onInterim: (txt) => {
          if (!manualDictationCommittedRef.current) {
            manualInterimTranscriptRef.current = txt;
            setLiveTranscript(txt);
          }
        },
        onFinal: (finalText) => {
          if (manualDictationCommittedRef.current) return;
          manualDictationCommittedRef.current = true;
          manualInterimTranscriptRef.current = "";
          isDictatingRef.current = false;
          setIsDictating(false);
          void engine.stopManualRecording();
          commitVoiceRef.current(finalText);
        },
        onFatalError: () => {
          webSpeechBrokenRef.current = true;
          // Web Speech blocked/network-failed (e.g. Brave / Linux Chromium): hand over cleanly to hardware PCM recording
          if (isDictatingRef.current && !engine.isManualRecording() && micOk) {
            void engine.startManualRecording((autoClip) => {
              isDictatingRef.current = false;
              setIsDictating(false);
              if (!manualDictationCommittedRef.current && autoClip) {
                void transcribeClipRef.current({ ...autoClip, manual: true });
              }
            });
          }
        },
      });
    }

    let started = false;
    if (micOk) {
      // Keep manual hardware PCM+MediaRecorder armed even when Web Speech runs so silence/tap fallback never loses speech
      started = await engine.startManualRecording((autoClip) => {
        if (manualDictationCommittedRef.current) return;
        // If Web Speech is actively receiving live words, don't cut off prematurely
        if (speechStarted && !webSpeechBrokenRef.current && speechFallback?.isActive() && speechFallback.getLatestTranscript()) {
          return;
        }
        isDictatingRef.current = false;
        setIsDictating(false);
        speechFallback?.stop();
        if (autoClip) {
          void transcribeClipRef.current({ ...autoClip, manual: true });
        } else if (manualInterimTranscriptRef.current.trim().length >= 2) {
          const fallbackTxt = manualInterimTranscriptRef.current.trim();
          manualDictationCommittedRef.current = true;
          manualInterimTranscriptRef.current = "";
          commitVoiceRef.current(fallbackTxt);
        }
      });
    }

    if (started || speechStarted) {
      isDictatingRef.current = true;
      setIsDictating(true);
      setLiveTranscript("Listening · speak now (pause or tap mic to send)");
      return;
    }

    setLiveTranscript(engine.getPermissionError() || "Microphone access blocked — allow permission in browser");
    setTimeout(() => setLiveTranscript(""), 3200);
  }, [
    config,
    handleUpdateConfig,
    isDictating,
    liveTranscript,
  ]);

  const handleTriggerVoicePulse = useCallback((durationMs = 1800) => {
    audioEngineRef.current?.triggerVoicePulse(durationMs);
  }, []);

  const handleAbort = useCallback(async () => {
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    stopJarvisSpeech();
    audioEngineRef.current?.setSpeakingTts(false);
    setSpeakingTts(false);
    setIsStreaming(false);
    void fetch("/api/abort", { method: "POST" }).catch(() => {});
  }, []);

  const handleToggleBrowserFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => {});
      setIsBrowserFullscreen(true);
    } else {
      void document.exitFullscreen?.().catch(() => {});
      setIsBrowserFullscreen(false);
    }
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    try {
      if (!document.fullscreenElement) {
        if (document.documentElement.requestFullscreen) {
          void document.documentElement
            .requestFullscreen()
            .then(() => setIsBrowserFullscreen(true))
            .catch(() => {
              if (config) {
                void handleUpdateConfig({
                  ui: { ...config.ui, core_only_fullscreen: !config.ui.core_only_fullscreen },
                });
              }
            });
        } else if (config) {
          void handleUpdateConfig({
            ui: { ...config.ui, core_only_fullscreen: !config.ui.core_only_fullscreen },
          });
        }
      } else {
        void document.exitFullscreen?.().then(() => setIsBrowserFullscreen(false)).catch(() => {});
      }
    } catch {
      // Headless environment fallback
    }
  }, [config, handleUpdateConfig]);

  useEffect(() => {
    const onFsChange = () => setIsBrowserFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Keyboard Shortcuts: F4 Mute, F11 Fullscreen, ESC Interrupt/Close, Ctrl+K Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F4") {
        e.preventDefault();
        handleToggleMicMute();
      } else if (e.key === "F11") {
        e.preventDefault();
        handleToggleFullscreen();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        if (paletteOpen) {
          setPaletteOpen(false);
        } else if (studio3dOpen) {
          setStudio3dOpen(false);
        } else if (settingsOpen) {
          setSettingsOpen(false);
        } else {
          void handleAbort();
        }
      } else if (e.ctrlKey && e.altKey && e.key === "Backspace") {
        e.preventDefault();
        void handleAbort();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleAbort, handleToggleFullscreen, handleToggleMicMute, paletteOpen, settingsOpen, studio3dOpen]);

  const handleRefreshSummary = async (activeFile?: string) => {
    if (activeFile && config) {
      setConfig({ ...config, ui: { ...config.ui, active_file: activeFile } });
    }
    try {
      const resp = await fetch("/api/project-summary/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: activeConversationId,
          activeFile: activeFile ?? config?.ui.active_file,
          force: true,
        }),
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as { summary: ProjectSummarySnapshot | null };
      if (data.summary) setProjectSummary(data.summary);
    } catch {
      // ignore transient network errors
    }
  };

  const handleGenerateHologram = async (subject?: string) => {
    try {
      const resp = await fetch("/api/hologram/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subject || "" }),
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as { blueprint: HologramBlueprint };
      if (data.blueprint) {
        setBlueprint(data.blueprint);
        setPartOverrides({});
        setSelectedPartId(data.blueprint.parts[0]?.id ?? null);
        setExplodeFactor(0.55);
        setHologramMode("project");
      }
    } catch {
      // ignore transient network errors
    }
  };

  const handleClearHologram = async () => {
    try {
      await fetch("/api/hologram", { method: "DELETE" });
    } catch {
      // ignore transient network errors
    }
    setBlueprint(null);
    setSelectedPartId(null);
    setPartOverrides({});
  };

  const handleProjectImportedBlueprint = useCallback((nextBp: HologramBlueprint) => {
    setBlueprint(nextBp);
    setPartOverrides({});
    setSelectedPartId(nextBp.parts[0]?.id ?? null);
    setExplodeFactor(0);
    setSettingsOpen(false);
    setStudio3dOpen(false);
    setPaletteOpen(false);
    setHologramMode("project");
    // Persist only non-blob URLs so reloading keeps server-saved imported 3D assets
    if (!nextBp.importedModel?.url?.startsWith("blob:")) {
      void fetch("/api/hologram", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blueprint: nextBp }),
      }).catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onProject = (evt: Event) => {
      const bp = (evt as CustomEvent<HologramBlueprint>).detail;
      if (bp && bp.id) {
        handleProjectImportedBlueprint(bp);
      }
    };
    window.addEventListener("jarvis-project-hologram", onProject);
    return () => window.removeEventListener("jarvis-project-hologram", onProject);
  }, [handleProjectImportedBlueprint]);

  const handleUpdateBlueprintPart = (
    partId: string,
    patch: Partial<Pick<HologramPart, "basePosition" | "baseRotation" | "scale" | "color" | "wireframeColor" | "visible">>
  ) => {
    setPartOverrides((prev) => ({
      ...prev,
      [partId]: { ...(prev[partId] || {}), ...patch },
    }));
    if (blueprint) {
      const updatedBp: HologramBlueprint = {
        ...blueprint,
        parts: blueprint.parts.map((p) => (p.id === partId ? { ...p, ...patch } : p)),
      };
      setBlueprint(updatedBp);
      void fetch("/api/hologram", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blueprint: updatedBp }),
      }).catch(() => {});
    }
  };

  const handleCreateConversation = async () => {
    try {
      const resp = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `Session ${conversations.length + 1}` }),
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as { conversation: ConversationSummary };
      setConversations((prev) => [data.conversation, ...prev]);
      setActiveConversationId(data.conversation.id);
      setMessages([]);
    } catch {
      // ignore transient network errors
    }
  };

  const handleSendPrompt = async (prompt: string, confirmed = false) => {
    unlockPlaybackFromGesture();
    chatAbortRef.current?.abort();
    const abortCtrl = new AbortController();
    chatAbortRef.current = abortCtrl;
    setIsStreaming(true);
    setStreamingText("");
    setStreamingTools([]);

    const optimisticUser: ChatMessageRecord = {
      id: `local-${Date.now()}`,
      conversation_id: activeConversationId,
      role: "user",
      content: prompt,
      model_used: "",
      tier_used: "",
      tool_calls: [],
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    let finalReplyText = "";
    let spokenSentenceBuf = "";
    let startedAnyTts = false;
    let aborted = false;

    const ttsEnabled = config?.voice.tts_output_enabled !== false;
    const speechOpts = ttsEnabled
      ? {
          enabled: true,
          voiceId: config?.voice.piper_voice_model,
          rate: config?.voice.tts_speed ?? 1.0,
          pitch: config?.voice.tts_pitch ?? 1.0,
          changer: config?.voice.voice_changer_preset,
          fastWhisper: Boolean(config?.voice.fast_whispering_enabled),
          lang: config?.ui.language,
        }
      : null;

    const ttsSession = speechOpts
      ? beginJarvisSpeechStream(() => {
          setSpeakingTts(false);
          audioEngineRef.current?.setSpeakingTts(false);
        })
      : null;

    const onFirstTtsStart = () => {
      if (!startedAnyTts) {
        startedAnyTts = true;
        ttsStartedAtRef.current = Date.now();
        setSpeakingTts(true);
        audioEngineRef.current?.setSpeakingTts(true);
      }
    };

    const reasoningFilter = new StreamingReasoningFilter();

    try {
      const resp = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
        body: JSON.stringify({
          conversationId: activeConversationId,
          prompt,
          confirmed,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
        setStreamingText(`Connection notice (${resp.status}): ${errText}`);
        return;
      }

      const reader = resp.body?.getReader();
      const decoder = new TextDecoder();
      let buf = "";

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() || "";

        for (const block of parts) {
          const line = block.trim();
          if (!line.startsWith("data:")) continue;
          const payload = JSON.parse(line.slice(5).trim()) as {
            type: string;
            text?: string;
            error?: string;
            action?: string;
            query?: string;
            tab?: SettingsTabId;
            config?: JarvisConfig;
            url?: string;
            filename?: string;
            label?: string;
            tool?: ToolExecutionRecord;
            blueprint?: HologramBlueprint;
            scene?: unknown;
          };

          if (payload.type === "delta" && payload.text) {
            const visibleDelta = reasoningFilter.feed(payload.text);
            if (visibleDelta) {
              finalReplyText += visibleDelta;
              setStreamingText((prev) => prev + visibleDelta);
              if (ttsSession !== null && speechOpts) {
                spokenSentenceBuf += visibleDelta;
                const [sentences, rest] = takeCompleteSentences(spokenSentenceBuf);
                spokenSentenceBuf = rest;
                for (const sentence of sentences) {
                  if (!sentence.startsWith("Gemini API error")) {
                    enqueueJarvisSpeechChunk(sentence, speechOpts, ttsSession, onFirstTtsStart);
                  }
                }
              }
            }
          } else if (payload.type === "tool_status" && payload.tool) {
            setStreamingTools((prev) => {
              const idx = prev.findIndex((t) => t.id === payload.tool!.id);
              if (idx >= 0) {
                const next = [...prev];
                next[idx] = payload.tool!;
                return next;
              }
              return [...prev, payload.tool!];
            });
          } else if (payload.type === "config_updated" && payload.config) {
            setConfig(payload.config);
          } else if (payload.type === "studio_3d_updated") {
            window.dispatchEvent(new CustomEvent("jarvis-studio-3d-updated", { detail: payload.scene }));
          } else if (payload.type === "download_action" && payload.url) {
            const anchor = document.createElement("a");
            anchor.href = payload.url;
            if (payload.filename) {
              anchor.download = payload.filename;
            }
            anchor.style.display = "none";
            document.body.appendChild(anchor);
            anchor.click();
            anchor.remove();
          } else if (payload.type === "hologram" && payload.blueprint) {
            setBlueprint(payload.blueprint);
            setPartOverrides({});
            setSelectedPartId(payload.blueprint.parts[0]?.id ?? null);
            setExplodeFactor(0.65);
            setHologramMode("project");
          } else if (payload.type === "ui_action" && payload.action) {
            if (payload.action === "switch_to_hand_tracking") {
              setHandTrackingInline(true);
            } else if (payload.action === "close_hand_tracking") {
              setHandTrackingInline(false);
            } else if (payload.action === "open_globe_hologram") {
              if (typeof payload.query === "string" && payload.query.trim()) {
                setGlobeFocusQuery(payload.query.trim());
              }
              setHologramMode("globe");
            } else if (payload.action === "close_to_core") {
              setHologramMode("core");
              setHandTrackingInline(false);
            } else if (payload.action === "open_settings") {
              setSettingsTab(payload.tab || "general");
              setSettingsOpen(true);
            } else if (payload.action === "open_3d_studio") {
              setSettingsOpen(false);
              setStudio3dOpen(true);
            } else if (payload.action === "open_os_assistant") {
              setSettingsTab("os_assistant");
              setSettingsOpen(true);
            } else if (payload.action === "enter_core_only_fullscreen" && config) {
              setHologramMode("core");
              void handleUpdateConfig({ ui: { ...config.ui, core_only_fullscreen: true } });
            } else if (payload.action === "exit_core_only_fullscreen" && config) {
              void handleUpdateConfig({ ui: { ...config.ui, core_only_fullscreen: false } });
            } else if (payload.action === "mute_mic" && config) {
              audioEngineRef.current?.updateSettings({ muted: true });
              void handleUpdateConfig({ voice: { ...config.voice, mic_muted: true } });
            } else if (payload.action === "unmute_mic" && config) {
              audioEngineRef.current?.updateSettings({ muted: false });
              void handleUpdateConfig({ voice: { ...config.voice, mic_muted: false } });
            }
          } else if (payload.type === "error" && payload.error) {
            setStreamingText((prev) => `${prev}\nError: ${payload.error}`);
          }
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        aborted = true;
        stopJarvisSpeech();
      }
    } finally {
      if (chatAbortRef.current === abortCtrl) {
        chatAbortRef.current = null;
      }
      setIsStreaming(false);
      setStreamingText("");
      setStreamingTools([]);

      const flushedTail = reasoningFilter.flush();
      if (flushedTail) {
        finalReplyText += flushedTail;
        spokenSentenceBuf += flushedTail;
      }

      if (!aborted && ttsSession !== null && speechOpts) {
        if (spokenSentenceBuf.trim() && !finalReplyText.startsWith("Gemini API error")) {
          enqueueJarvisSpeechChunk(spokenSentenceBuf, speechOpts, ttsSession, onFirstTtsStart);
        }
        finishJarvisSpeechStream(ttsSession);
      }

      void loadMessages(activeConversationId);
    }
  };

  sendPromptRef.current = handleSendPrompt;

  const lastCursorClickAtRef = useRef(0);

  // Drive Hologram, Mouse Cursor & HUD actions from Hand Tracking Studio frames
  // Uses direct DOM positioning + quantized rotation updates to eliminate per-frame React re-render lag
  const handleHandFrame = (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => {
    const prevMeta = handCursorMetaRef.current;
    prevMeta.x = frame.cursorX;
    prevMeta.y = frame.cursorY;

    const cursorEl = globalCursorRef.current;
    if (cursorEl && frame.detected) {
      cursorEl.style.left = `${frame.cursorX * 100}%`;
      cursorEl.style.top = `${frame.cursorY * 100}%`;
    }
    window.dispatchEvent(
      new CustomEvent("jarvis-hand-cursor", {
        detail: { x: frame.cursorX, y: frame.cursorY, active: frame.detected },
      })
    );

    prevMeta.gesture = frame.gesture;
    if (prevMeta.active !== frame.detected) {
      prevMeta.active = frame.detected;
      setHandCursor({
        x: frame.cursorX,
        y: frame.cursorY,
        active: frame.detected,
        gesture: frame.gesture,
      });
    }

    const effectiveAction =
      matchedRule?.action ||
      (frame.detected && frame.gesture !== "none" ? config?.vision.gesture_bindings?.[frame.gesture] : undefined);
    if (!effectiveAction) return;

    const pushQuantizedRotation = (nextYaw: number, nextPitch: number, nextZoom?: number) => {
      const now = performance.now();
      const prev = lastRotUpdateRef.current;
      const targetZoom = nextZoom ?? prev.zoom;
      const delta =
        Math.abs(nextYaw - prev.yaw) +
        Math.abs(nextPitch - prev.pitch) +
        Math.abs(targetZoom - prev.zoom);
      if (now - prev.at < 32 || delta < 0.025) return;
      lastRotUpdateRef.current = { at: now, yaw: nextYaw, pitch: nextPitch, zoom: targetZoom };
      window.dispatchEvent(
        new CustomEvent("jarvis-hand-transform", {
          detail: { yaw: nextYaw, pitch: nextPitch, zoom: targetZoom },
        })
      );
    };

    const dispatchDomClick = (buttonType: "left" | "right") => {
      const now = Date.now();
      if (now - lastCursorClickAtRef.current < 420) return;
      lastCursorClickAtRef.current = now;
      const clientX = Math.max(2, Math.min(window.innerWidth - 2, frame.cursorX * window.innerWidth));
      const clientY = Math.max(2, Math.min(window.innerHeight - 2, frame.cursorY * window.innerHeight));
      const target = document.elementFromPoint(clientX, clientY);
      if (!target) return;
      if (buttonType === "right") {
        target.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY, button: 2 })
        );
        return;
      }
      target.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
      );
      target.dispatchEvent(
        new MouseEvent("mouseup", { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
      );
      if (target instanceof HTMLElement) {
        target.click();
      } else {
        target.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true, clientX, clientY, button: 0 })
        );
      }
    };

    switch (effectiveAction) {
      case "cursor_move":
        if (config?.vision.hologram_control_enabled && hologramMode === "project") {
          pushQuantizedRotation((frame.cursorX - 0.5) * Math.PI * 0.9, (frame.cursorY - 0.5) * 0.5);
        }
        break;
      case "left_click":
        dispatchDomClick("left");
        break;
      case "right_click":
        dispatchDomClick("right");
        break;
      case "window_minimize":
        setTrayMinimized(true);
        break;
      case "volume_up":
        void fetch("/api/tools/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "media_control", arguments: { action: "volume_up", delta: 10 }, confirmed: true }),
        }).catch(() => {});
        break;
      case "volume_down":
        void fetch("/api/tools/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "media_control", arguments: { action: "volume_down", delta: -10 }, confirmed: true }),
        }).catch(() => {});
        break;
      case "media_play_pause":
        void fetch("/api/tools/execute", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "media_control", arguments: { action: "play_pause" }, confirmed: true }),
        }).catch(() => {});
        break;
      case "workspace_prev":
        setHologramMode((m) => (m === "project" ? "globe" : m === "globe" ? "core" : "project"));
        break;
      case "workspace_next":
        setHologramMode((m) => (m === "core" ? "globe" : m === "globe" ? "project" : "core"));
        break;
      case "hologram_explode":
        if (!config?.vision.hologram_control_enabled) break;
        setHologramMode("project");
        setExplodeFactor((prev) => {
          const next = Number(frame.spreadFactor.toFixed(2));
          return Math.abs(prev - next) >= 0.03 ? next : prev;
        });
        break;
      case "hologram_collapse":
        if (!config?.vision.hologram_control_enabled) break;
        setExplodeFactor(0);
        break;
      case "hologram_reset":
        if (speakingTtsRef.current) {
          stopJarvisSpeech();
          audioEngineRef.current?.setSpeakingTts(false);
          setSpeakingTts(false);
        }
        if (!config?.vision.hologram_control_enabled) break;
        setExplodeFactor(0.25);
        lastRotUpdateRef.current = { at: performance.now(), yaw: 0, pitch: 0, zoom: 1 };
        window.dispatchEvent(
          new CustomEvent("jarvis-hand-transform", { detail: { yaw: 0, pitch: 0, zoom: 1 } })
        );
        setHandRotationOffset({ yaw: 0, pitch: 0, zoom: 1 });
        break;
      case "hologram_zoom":
        if (!config?.vision.hologram_control_enabled) break;
        pushQuantizedRotation(
          lastRotUpdateRef.current.yaw,
          lastRotUpdateRef.current.pitch,
          Math.max(0.55, Math.min(2.1, 0.65 + frame.spreadFactor * 1.1))
        );
        break;
      case "hologram_rotate":
        if (!config?.vision.hologram_control_enabled) break;
        pushQuantizedRotation((frame.cursorX - 0.5) * Math.PI * 1.6, (frame.cursorY - 0.5) * 0.9);
        break;
      case "hologram_select_part":
        if (!config?.vision.hologram_control_enabled) break;
        if (blueprint?.parts.length) {
          const curIdx = blueprint.parts.findIndex((p) => p.id === selectedPartId);
          const next = blueprint.parts[(curIdx + 1) % blueprint.parts.length];
          setSelectedPartId(next.id);
          setHologramMode("project");
        }
        break;
      case "voice_toggle":
        handleToggleMicMute();
        break;
      case "kill_switch":
        void handleAbort();
        break;
      default:
        break;
    }
  };

  if (!config) {
    return (
      <div className="flex h-screen items-center justify-center bg-black text-white font-mono text-sm">
        INITIALIZING JARVIS MARK LVI...
      </div>
    );
  }

  const theme = getHudTheme(config.ui.theme_id);
  const micMuted = Boolean(config.voice.mic_muted);
  const coreOnly = Boolean(config.ui.core_only_fullscreen);

  const routingLabel =
    config.providers.routing_mode === "offline_only"
      ? "OFFLINE · LOCAL AI"
      : config.providers.routing_mode === "online_only"
      ? "ONLINE PRIORITY"
      : providerRouteInfo?.automatic_decision?.tier === "tier_2_cloud"
      ? "AUTO · CLOUD API"
      : "AUTO · LOCAL AI";

  const quickCommands = [
    {
      label: handTrackingInline ? "Close Inline Hand Tracking Camera" : "Switch to Hand Tracking Camera Feed",
      shortcut: "HANDS",
      run: () => setHandTrackingInline((v) => !v),
    },
    {
      label: "Open 3D Earth Globe Hologram",
      shortcut: "GLOBE",
      run: () => setHologramMode("globe"),
    },
    {
      label: "Open Native 3D Model Reader & Blender Studio",
      shortcut: "3D",
      run: () => setStudio3dOpen(true),
    },
    {
      label: "Open OS Suite, Darija Translate, Games & Linux AppImage",
      shortcut: "OS",
      run: () => {
        setSettingsTab("os_assistant");
        setSettingsOpen(true);
      },
    },
    {
      label: coreOnly ? "Exit Core-Only Fullscreen" : "Enter Core-Only Fullscreen (Hide Sidebars)",
      shortcut: "CORE",
      run: () =>
        void handleUpdateConfig({ ui: { ...config.ui, core_only_fullscreen: !coreOnly } }),
    },
    {
      label: micMuted ? "Unmute Microphone" : "Mute Microphone (Turns Sphere Crimson Red)",
      shortcut: "F4",
      run: handleToggleMicMute,
    },
    {
      label: "Test Voice Reactivity Pulse",
      shortcut: "AUDIO",
      run: () => handleTriggerVoicePulse(2200),
    },
    {
      label: "Generate Project 3D Hologram",
      shortcut: "HOLO",
      run: () => void handleGenerateHologram(config.ui.active_file),
    },
    {
      label: "Open Local AI Web Explorer (Hugging Face GGUF & GPU Fit)",
      shortcut: "MODELS",
      run: () => {
        setSettingsTab("web_explorer");
        setSettingsOpen(true);
      },
    },
    {
      label: "Open Appearance & 20 Themes",
      shortcut: "THEMES",
      run: () => {
        setSettingsTab("appearance");
        setSettingsOpen(true);
      },
    },
    {
      label: "Open JARVIS Standalone Website (/website)",
      shortcut: "SITE",
      run: () => {
        window.location.assign("/website");
      },
    },
    {
      label: trayMinimized ? "Restore Window from Tray" : "Minimize Window to Background Tray",
      shortcut: "TRAY",
      run: () => setTrayMinimized((v) => !v),
    },
    {
      label: isBrowserFullscreen ? "Exit Fullscreen" : "Enter Fullscreen",
      shortcut: "F11",
      run: handleToggleFullscreen,
    },
  ].filter((c) => c.label.toLowerCase().includes(paletteQuery.trim().toLowerCase()));

  return (
    <div
      data-device-edition={deviceEdition}
      className="flex flex-col h-[100dvh] w-full max-w-[100vw] overflow-hidden"
      style={{
        backgroundColor: theme.bgBase,
        color: theme.textPrimary,
        opacity: config.ui.window_opacity,
      }}
    >
      {/* Adaptive MARK LVI Top Header Bar (PC / Tablet / Phone Editions) */}
      <header
        className={`${
          deviceEdition === "phone" ? "h-12 px-3 gap-2" : deviceEdition === "tablet" ? "h-11 px-3.5 gap-3" : "h-11 px-4 gap-4"
        } flex items-center justify-between border-b shrink-0`}
        style={{ backgroundColor: theme.bgPanel, borderColor: theme.border }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`font-display font-bold tracking-[0.28em] sm:tracking-[0.34em] ${
              deviceEdition === "phone" ? "text-sm" : "text-base"
            }`}
            style={{ color: theme.accent }}
          >
            J.A.R.V.I.S
          </span>
        </div>

        {/* Right Icon Strip */}
        <div className="flex items-center gap-1.5 shrink-0">
          {deviceEdition === "phone" && (
            <button
              type="button"
              data-testid="phone-header-mute-btn"
              onClick={handleToggleMicMute}
              aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
              className="min-h-[44px] min-w-[44px] rounded-lg border flex items-center justify-center transition-colors"
              style={{
                borderColor: micMuted ? "rgba(244,63,94,0.65)" : theme.border,
                backgroundColor: micMuted ? "rgba(127,29,29,0.35)" : theme.bgCard,
                color: micMuted ? "#FB7185" : theme.accent,
              }}
            >
              {micMuted ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
            </button>
          )}

          <button
            type="button"
            data-testid="go-home-orb-btn"
            onClick={() => {
              setSettingsOpen(false);
              setStudio3dOpen(false);
              setPaletteOpen(false);
              setHologramMode("core");
            }}
            aria-label="Return to Home Core Orb"
            title="Home — Core Orb"
            className={`${
              deviceEdition === "phone" ? "min-h-[44px] min-w-[44px]" : "w-8 h-8"
            } rounded-lg border flex items-center justify-center transition-colors hover:bg-white/5`}
            style={{
              borderColor: hologramMode === "core" && !settingsOpen ? theme.borderStrong : theme.border,
              backgroundColor: hologramMode === "core" && !settingsOpen ? theme.accentSoft : "transparent",
              color: theme.accent,
            }}
          >
            <Home className={deviceEdition === "phone" ? "w-4 h-4" : "w-3.5 h-3.5"} />
          </button>

          <button
            type="button"
            data-testid="open-settings-btn"
            onClick={() => {
              setSettingsTab("general");
              setSettingsOpen(true);
            }}
            aria-label="Open Settings"
            title="Settings"
            className={`${
              deviceEdition === "phone" ? "min-h-[44px] min-w-[44px]" : "w-8 h-8"
            } rounded-lg border flex items-center justify-center transition-colors hover:bg-white/5`}
            style={{ borderColor: theme.border, color: theme.accent }}
          >
            <Settings className={deviceEdition === "phone" ? "w-4 h-4" : "w-3.5 h-3.5"} />
          </button>

          {deviceEdition === "pc" && (
            <button
              type="button"
              data-testid="toggle-left-panel-btn"
              onClick={() =>
                void handleUpdateConfig({
                  ui: {
                    ...config.ui,
                    core_only_fullscreen: false,
                    show_left_panel: !config.ui.show_left_panel,
                  },
                })
              }
              aria-label="Toggle System Monitor Panel"
              title="Toggle Left System Monitor Panel"
              className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors"
              style={{
                borderColor: !coreOnly && config.ui.show_left_panel ? theme.borderStrong : theme.border,
                backgroundColor: !coreOnly && config.ui.show_left_panel ? theme.accentSoft : "transparent",
                color: !coreOnly && config.ui.show_left_panel ? theme.accent : theme.textMuted,
              }}
            >
              <PanelLeft className="w-3.5 h-3.5" />
            </button>
          )}

          {deviceEdition !== "phone" && (
            <>
              <button
                type="button"
                data-testid="toggle-core-only-btn"
                onClick={() =>
                  void handleUpdateConfig({
                    ui: { ...config.ui, core_only_fullscreen: !coreOnly },
                  })
                }
                aria-label="Toggle Core-Only Fullscreen Mode"
                title="Core-Only Fullscreen Mode (Hide Sidebars)"
                className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors"
                style={{
                  borderColor: coreOnly ? theme.borderStrong : theme.border,
                  backgroundColor: coreOnly ? theme.accentSoft : "transparent",
                  color: coreOnly ? theme.accent : theme.textMuted,
                }}
              >
                <Orbit className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="toggle-right-panel-btn"
                onClick={() =>
                  void handleUpdateConfig({
                    ui: {
                      ...config.ui,
                      core_only_fullscreen: false,
                      show_right_panel: !config.ui.show_right_panel,
                    },
                  })
                }
                aria-label="Toggle Chat Panel"
                title="Toggle Right Chat Panel"
                className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors"
                style={{
                  borderColor: !coreOnly && config.ui.show_right_panel ? theme.borderStrong : theme.border,
                  backgroundColor: !coreOnly && config.ui.show_right_panel ? theme.accentSoft : "transparent",
                  color: !coreOnly && config.ui.show_right_panel ? theme.accent : theme.textMuted,
                }}
              >
                <PanelRight className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {deviceEdition === "pc" && (
            <button
              type="button"
              onClick={handleToggleFullscreen}
              aria-label="Toggle Browser Fullscreen [F11]"
              title="Fullscreen [F11]"
              className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors hover:bg-white/5"
              style={{ borderColor: theme.border, color: theme.accent }}
            >
              {isBrowserFullscreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          {deviceEdition !== "phone" && (
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Command Palette [Ctrl+K]"
              title="Command Palette [Ctrl+K]"
              className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors hover:bg-white/5"
              style={{ borderColor: theme.border, color: theme.accent }}
            >
              <Command className="w-3.5 h-3.5" />
            </button>
          )}

          {deviceEdition === "pc" && (
            <>
              <button
                type="button"
                data-testid="minimize-to-tray-btn"
                onClick={() => setTrayMinimized(true)}
                aria-label="Minimize Window to Background Tray"
                title="Minimize Window to Background Tray"
                className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors hover:bg-white/5"
                style={{ borderColor: theme.border, color: theme.accent }}
              >
                <Minus className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                data-testid="close-to-tray-btn"
                onClick={() => setTrayMinimized(true)}
                aria-label="Close Window (Keep JARVIS Running in Background)"
                title="Close Window to Background (Shows Floating JARVIS Icon)"
                className="w-8 h-8 rounded-lg border flex items-center justify-center transition-colors hover:bg-red-500/15"
                style={{ borderColor: theme.border, color: theme.textPrimary }}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {deviceEdition !== "phone" && <HeaderClock theme={theme} />}
        </div>
      </header>

      {/* Main Workspace: Tray Minimized | Product Website Showcase | Live 3-Column HUD */}
      <main className="flex-1 min-h-0 overflow-hidden">
        {trayMinimized ? (
          <div
            data-testid="tray-minimized-overlay"
            className="h-full w-full flex flex-col items-center justify-center px-6 text-center gap-5"
            style={{ backgroundColor: theme.bgBase }}
          >
            <div
              className="max-w-md w-full rounded-xl border p-6 space-y-4 shadow-xl"
              style={{ backgroundColor: theme.bgPanel, borderColor: theme.borderStrong }}
            >
              <div className="font-display text-sm tracking-[0.26em] font-bold" style={{ color: theme.accent }}>
                J.A.R.V.I.S · BACKGROUND TRAY MODE
              </div>
              <p className="text-xs leading-relaxed" style={{ color: theme.textMuted }}>
                JARVIS stays active in the background like Steam—listening for voice triggers, summarizing pages from the draggable floating orb, and auto-answering Windows & Linux notifications.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
                <button
                  type="button"
                  data-testid="restore-from-tray-btn"
                  onClick={() => setTrayMinimized(false)}
                  className="px-4 py-2 rounded-lg text-xs font-semibold"
                  style={{
                    backgroundColor: theme.accent,
                    color: theme.isLight ? "#FFFFFF" : "#09090B",
                  }}
                >
                  Restore JARVIS Window
                </button>
                <a
                  href="/website"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-4 py-2 rounded-lg border text-xs font-medium inline-flex items-center"
                  style={{ borderColor: theme.border, color: theme.textPrimary, backgroundColor: theme.bgCard }}
                >
                  Open Website & Downloads
                </a>
              </div>
            </div>
          </div>
        ) : (
          <CommandCenterView
            config={config}
            theme={theme}
            telemetry={telemetry}
            telemetryHistory={telemetryHistory}
            alerts={alerts}
            projectSummary={projectSummary}
            workspaceFiles={workspaceFiles}
            onRefreshSummary={handleRefreshSummary}
            onToggleAutoScan={(enabled) =>
              handleUpdateConfig({ ui: { ...config.ui, project_summary_auto_scan: enabled } })
            }
            conversations={conversations}
            activeConversationId={activeConversationId}
            onSelectConversation={setActiveConversationId}
            onCreateConversation={handleCreateConversation}
            messages={messages}
            streamingText={streamingText}
            streamingTools={streamingTools}
            isStreaming={isStreaming}
            onSendPrompt={handleSendPrompt}
            onAbort={handleAbort}
            hologramMode={hologramMode}
            onSetHologramMode={setHologramMode}
            blueprint={blueprint}
            onClearHologram={handleClearHologram}
            onUpdateBlueprintPart={handleUpdateBlueprintPart}
            explodeFactor={explodeFactor}
            onChangeExplodeFactor={setExplodeFactor}
            selectedPartId={selectedPartId}
            onSelectPart={setSelectedPartId}
            partOverrides={partOverrides}
            onResetHologramModifications={() => {
              setPartOverrides({});
              setExplodeFactor(0.45);
              setHandRotationOffset({ yaw: 0, pitch: 0, zoom: 1 });
            }}
            micMuted={micMuted}
            onToggleMicMute={handleToggleMicMute}
            sampleAudio={() => audioEngineRef.current!.sample()}
            speakingTts={speakingTts}
            liveTranscript={liveTranscript}
            isDictating={isDictating}
            onToggleDictation={() => void handleToggleDictation()}
            handCursor={handCursor}
            handRotationOffset={handRotationOffset}
            globeFocusQuery={globeFocusQuery}
            handTrackingInline={handTrackingInline}
            onSetHandTrackingInline={setHandTrackingInline}
            onHandFrame={handleHandFrame}
            onOpenSettingsTab={(tab) => {
              setSettingsTab(tab);
              setSettingsOpen(true);
            }}
            routingLabel={routingLabel}
            deviceEdition={deviceEdition}
            onUpdateConfig={handleUpdateConfig}
            audioPlaybackBlocked={audioPlaybackBlocked}
            onUnlockAudioPlayback={() => {
              audioEngineRef.current?.unlockFromGesture();
              replayBlockedSpeechIfAny();
            }}
          />
        )}
      </main>

      {/* Thin MARK LVI Bottom Hotkey Bar (Hidden on Phone Edition where bottom 5-tab bar sits) */}
      <footer
        className={`${
          deviceEdition === "phone" ? "hidden" : "h-7 px-4 border-t flex items-center justify-between text-[11px] font-mono shrink-0"
        }`}
        style={{ backgroundColor: theme.bgPanel, borderColor: theme.border, color: theme.accent }}
      >
        <div className="flex items-center gap-2 overflow-x-auto whitespace-nowrap">
          <button type="button" onClick={handleToggleMicMute} className="hover:underline" data-testid="footer-f4-mic-btn">
            [F4] {micMuted ? "Unmute Mic" : "Mute Mic"}
          </button>
          <span className="opacity-40">·</span>
          <button type="button" onClick={handleToggleFullscreen} className="hover:underline">
            [F11] Fullscreen
          </button>
          <span className="opacity-40">·</span>
          <button type="button" onClick={() => void handleAbort()} className="hover:underline">
            [ESC] Interrupt
          </button>
          <span className="opacity-40">·</span>
          <button type="button" onClick={() => setPaletteOpen(true)} className="hover:underline">
            [Ctrl+K] Commands
          </button>
        </div>

        <div className="hidden sm:flex items-center gap-3 text-[10px]" style={{ color: theme.textMuted }}>
          <span style={{ color: micMuted ? "#FB7185" : theme.accent }}>
            {micMuted ? "MIC MUTED · TTS ON" : "MIC ALWAYS-ON"}
          </span>
          <span>·</span>
          <span>{theme.name}</span>
        </div>
      </footer>

      {/* Categorized Settings Overlay Modal (Screenshot 4) */}
      <SettingsModal
        open={settingsOpen}
        activeTab={settingsTab}
        onSelectTab={setSettingsTab}
        onClose={() => setSettingsOpen(false)}
        config={config}
        theme={theme}
        telemetry={telemetry}
        isFullscreen={isBrowserFullscreen}
        onToggleFullscreen={handleToggleFullscreen}
        onUpdateConfig={handleUpdateConfig}
        onTriggerVoicePulse={handleTriggerVoicePulse}
        onTriggerKillSwitch={handleAbort}
        onConversationsSynced={async () => {
          await loadBootstrap();
          await loadMessages(activeConversationId);
        }}
        onHandFrame={handleHandFrame}
        onTriggerMacro={(prompt) => {
          setSettingsOpen(false);
          void handleSendPrompt(prompt);
        }}
        onGenerateHologram={handleGenerateHologram}
        sampleAudio={() => audioEngineRef.current!.sample()}
        onRestartMicDevice={async (deviceId) => {
          audioEngineRef.current?.unlockFromGesture();
          return audioEngineRef.current ? audioEngineRef.current.restartWithDevice(deviceId) : false;
        }}
      />

      {/* Standalone 3D & Blender Studio Overlay (Triggered exclusively by voice/chat/palette commands) */}
      {studio3dOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="3D & Blender Studio"
          data-testid="standalone-3d-studio-modal"
          className="fixed inset-0 z-[920] bg-black/80 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6"
          onClick={() => setStudio3dOpen(false)}
        >
          <div
            className="w-full max-w-6xl max-h-[90vh] rounded-2xl border overflow-hidden flex flex-col shadow-2xl"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.borderStrong }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center justify-between px-4 py-3 border-b"
              style={{ borderColor: theme.border, backgroundColor: theme.bgCard }}
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-mono uppercase tracking-[0.2em]" style={{ color: theme.accent }}>
                  3D &amp; BLENDER STUDIO
                </span>
                <span className="text-[11px] font-mono" style={{ color: theme.textMuted }}>
                  Voice &amp; Chat Controlled Scene Workspace
                </span>
              </div>
              <button
                type="button"
                aria-label="Close 3D & Blender Studio"
                onClick={() => setStudio3dOpen(false)}
                className="w-8 h-8 rounded-lg border flex items-center justify-center hover:bg-white/10"
                style={{ borderColor: theme.border, color: theme.textPrimary }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 sm:p-5">
              <ModelStudio3DView
                config={config}
                accentColor={theme.accent}
                onUpdateConfig={handleUpdateConfig}
                onSendPromptToAi={(prompt) => {
                  setStudio3dOpen(false);
                  void handleSendPrompt(prompt);
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Quick Command Palette [Ctrl+K] */}
      {paletteOpen && (
        <div
          data-testid="command-palette"
          className="fixed inset-0 z-[950] bg-black/70 flex items-start justify-center pt-20 px-4"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            className="w-full max-w-lg rounded-xl border overflow-hidden shadow-2xl"
            style={{ backgroundColor: theme.bgPanel, borderColor: theme.borderStrong }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="flex items-center gap-2 px-3.5 py-2.5 border-b"
              style={{ borderColor: theme.border }}
            >
              <Search className="w-4 h-4 shrink-0" style={{ color: theme.accent }} />
              <input
                type="text"
                autoFocus
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="Type a JARVIS command..."
                aria-label="Command palette search"
                className="flex-1 bg-transparent text-xs focus:outline-none"
                style={{ color: theme.textPrimary }}
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                style={{ color: theme.textMuted }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto p-1.5 space-y-1">
              {quickCommands.map((cmd) => (
                <button
                  key={cmd.label}
                  type="button"
                  onClick={() => {
                    cmd.run();
                    setPaletteOpen(false);
                  }}
                  className="w-full flex items-center justify-between px-3 py-2 rounded-lg text-left text-xs hover:bg-white/5"
                >
                  <span style={{ color: theme.textPrimary }}>{cmd.label}</span>
                  <span className="text-[10px] font-mono" style={{ color: theme.accent }}>
                    {cmd.shortcut}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* App-Wide Spatial Mouse Cursor Reticle when Hand Tracking is Active */}
      {handCursor?.active && !trayMinimized && (
        <div
          ref={globalCursorRef}
          data-testid="global-spatial-cursor"
          className="pointer-events-none fixed z-[90] -ml-3 -mt-3 w-6 h-6 rounded-full border-2 flex items-center justify-center shadow-lg"
          style={{
            left: `${handCursor.x * 100}%`,
            top: `${handCursor.y * 100}%`,
            borderColor: theme.accent,
            backgroundColor: theme.accentSoft,
          }}
        >
          <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: theme.accent }} />
        </div>
      )}

      {/* Draggable Floating JARVIS Companion Orb (Visible ONLY when window is closed/minimized to background) */}
      <FloatingJarvisOrb
        config={config}
        theme={theme}
        trayMinimized={trayMinimized}
        onToggleTrayMinimized={() => setTrayMinimized((v) => !v)}
        onUpdateUi={(patch) => handleUpdateConfig({ ui: { ...config.ui, ...patch } })}
        onOpenSettings={() => {
          setTrayMinimized(false);
          setSettingsTab("general");
          setSettingsOpen(true);
        }}
        onToggleDictation={() => void handleToggleDictation()}
        onSendSummaryToChat={(summaryText) => {
          setTrayMinimized(false);
          void handleSendPrompt(`Save this webpage summary note to memory:\n${summaryText}`);
        }}
      />
    </div>
  );
}
