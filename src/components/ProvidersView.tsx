import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  KeyRound,
  RefreshCw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Wifi,
  WifiOff,
  Zap,
} from "lucide-react";
import type {
  DetectedLocalModel,
  JarvisConfig,
  LocalBackendType,
  RoutingMode,
} from "../types/jarvis";

interface ProvidersViewProps {
  config: JarvisConfig;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  onOpenExplorer?: () => void;
  accentColor: string;
}

interface ProviderStatusPayload {
  routing_mode: RoutingMode;
  active_local_backend: LocalBackendType;
  active_local_model?: string;
  preferred_cloud_provider?: string;
  network_online: boolean;
  simulate_offline: boolean;
  automatic_decision?: { tier: string; reason: string };
  bionic: { available: boolean; endpoint: string; models: Array<{ id: string }>; error?: string };
  lm_studio: { available: boolean; endpoint: string; models: Array<{ id: string }>; error?: string };
  cloud_gemini: { configured: boolean; model: string };
}

export function ProvidersView({
  config,
  onUpdateConfig,
  onOpenExplorer,
  accentColor,
}: ProvidersViewProps) {
  const [routingMode, setRoutingMode] = useState<RoutingMode>(config.providers.routing_mode);
  const [activeLocal, setActiveLocal] = useState<LocalBackendType>(config.providers.active_local_backend);
  const [bionicUrl, setBionicUrl] = useState(config.providers.bionic_base_url);
  const [lmUrl, setLmUrl] = useState(config.providers.lm_studio_base_url);
  const [bionicModel, setBionicModel] = useState(config.providers.bionic_model);
  const [lmModel, setLmModel] = useState(config.providers.lm_studio_model);
  const [geminiModel, setGeminiModel] = useState(config.providers.gemini_model || "gemini-4-hydrogen");
  const [preferredCloudProvider, setPreferredCloudProvider] = useState(
    config.providers.preferred_cloud_provider || "gemini"
  );
  const [activeLocalModel, setActiveLocalModel] = useState(
    config.providers.active_local_model || "Qwen/Qwen2.5-7B-Instruct-GGUF"
  );
  const [fastPathInOnline, setFastPathInOnline] = useState(
    config.providers.enable_fast_path_in_online_mode !== false
  );
  const [temperature, setTemperature] = useState(config.providers.temperature);
  const [contextWindow, setContextWindow] = useState(config.providers.context_window);
  const [simulateOffline, setSimulateOffline] = useState(Boolean(config.providers.simulate_offline));
  const [allowSelfMod, setAllowSelfMod] = useState(Boolean(config.providers.allow_ai_self_modify));

  const [status, setStatus] = useState<ProviderStatusPayload | null>(null);
  const [detectedModels, setDetectedModels] = useState<DetectedLocalModel[]>([]);
  const [scannedDirs, setScannedDirs] = useState<string[]>([]);
  const [probing, setProbing] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [testResult, setTestResult] = useState<string>("");
  const [savedNotice, setSavedNotice] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingApiKey, setSavingApiKey] = useState(false);

  const showCloudSection = routingMode !== "offline_only";
  const showLocalSection = routingMode !== "online_only";

  useEffect(() => {
    setRoutingMode(config.providers.routing_mode);
    setActiveLocal(config.providers.active_local_backend);
    setBionicUrl(config.providers.bionic_base_url);
    setLmUrl(config.providers.lm_studio_base_url);
    setBionicModel(config.providers.bionic_model);
    setLmModel(config.providers.lm_studio_model);
    setGeminiModel(config.providers.gemini_model || "gemini-4-hydrogen");
    setPreferredCloudProvider(config.providers.preferred_cloud_provider || "gemini");
    setActiveLocalModel(config.providers.active_local_model || "Qwen/Qwen2.5-7B-Instruct-GGUF");
    setFastPathInOnline(config.providers.enable_fast_path_in_online_mode !== false);
    setTemperature(config.providers.temperature);
    setContextWindow(config.providers.context_window);
    setSimulateOffline(Boolean(config.providers.simulate_offline));
    setAllowSelfMod(Boolean(config.providers.allow_ai_self_modify));
  }, [config]);

  const probeProviders = useCallback(async () => {
    setProbing(true);
    try {
      const [provResp, scanResp] = await Promise.all([
        fetch("/api/providers/status"),
        fetch("/api/models/local-scan"),
      ]);
      setStatus(await provResp.json());
      const scanData = (await scanResp.json()) as {
        disk_models?: DetectedLocalModel[];
        scanned_dirs?: string[];
      };
      setDetectedModels(scanData.disk_models || []);
      setScannedDirs(scanData.scanned_dirs || []);
    } finally {
      setProbing(false);
    }
  }, []);

  useEffect(() => {
    void probeProviders();
  }, [probeProviders]);

  const handleSelectRoutingMode = async (mode: RoutingMode) => {
    setRoutingMode(mode);
    await onUpdateConfig({
      providers: {
        ...config.providers,
        routing_mode: mode,
      },
    });
    const modeLabel =
      mode === "offline_only"
        ? "Offline Only (Local Engine)"
        : mode === "online_only"
        ? "Online Priority (Cloud Primary)"
        : "Automatic Mode (Hybrid Failover)";
    setSavedNotice(`Switched active routing to ${modeLabel}`);
    await probeProviders();
    setTimeout(() => setSavedNotice(""), 3000);
  };

  const handleToggleOfflineTest = async (offline: boolean) => {
    setSimulateOffline(offline);
    await onUpdateConfig({
      providers: {
        ...config.providers,
        simulate_offline: offline,
      },
    });
    await probeProviders();
  };

  const handleToggleSelfMod = async (enabled: boolean) => {
    setAllowSelfMod(enabled);
    await onUpdateConfig({
      providers: {
        ...config.providers,
        allow_ai_self_modify: enabled,
      },
    });
  };

  const handleActivateDetectedModel = async (m: DetectedLocalModel) => {
    const targetBackend: LocalBackendType =
      m.backend_hint === "lm_studio" ? "lm_studio" : activeLocal;
    setActiveLocal(targetBackend);
    setActiveLocalModel(m.name);
    if (targetBackend === "lm_studio") {
      setLmModel(m.name);
      await onUpdateConfig({
        providers: {
          ...config.providers,
          active_local_backend: "lm_studio",
          lm_studio_model: m.name,
          active_local_model: m.name,
        },
      });
    } else {
      setBionicModel(m.name);
      await onUpdateConfig({
        providers: {
          ...config.providers,
          active_local_backend: "bionic",
          bionic_model: m.name,
          active_local_model: m.name,
        },
      });
    }
    setSavedNotice(`Activated local AI model: ${m.name}`);
    await probeProviders();
    setTimeout(() => setSavedNotice(""), 3000);
  };

  const handleTestProviderConnection = async () => {
    setTestingConn(true);
    setTestResult("");
    try {
      const resp = await fetch("/api/providers/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: geminiModel }),
      });
      const data = (await resp.json()) as {
        cloud_ok?: boolean;
        cloud_detail?: string;
        local_ok?: boolean;
        local_detail?: string;
      };
      setTestResult(
        `Cloud: ${data.cloud_ok ? "OK" : "Unavailable"} (${data.cloud_detail || "n/a"}) · Local: ${
          data.local_ok ? "Online" : "Standby"
        } (${data.local_detail || "localhost"})`
      );
    } catch {
      setTestResult("Provider connection check failed.");
    } finally {
      setTestingConn(false);
    }
  };

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (trimmed.length < 24) {
      setTestResult("Enter a valid Gemini API key (minimum 24 characters).");
      return;
    }
    setSavingApiKey(true);
    setTestResult("");
    try {
      const resp = await fetch("/api/config/api-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ api_key: trimmed }),
      });
      const data = (await resp.json()) as { saved?: boolean; error?: string };
      if (!resp.ok || !data.saved) {
        setTestResult(data.error || "Failed to save API key.");
        return;
      }
      setApiKeyInput("");
      setSavedNotice("Server GEMINI_API_KEY updated safely (stored on server only).");
      await probeProviders();
      setTimeout(() => setSavedNotice(""), 3200);
    } catch {
      setTestResult("Failed to save API key.");
    } finally {
      setSavingApiKey(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await onUpdateConfig({
      providers: {
        routing_mode: routingMode,
        active_local_backend: activeLocal,
        bionic_base_url: bionicUrl,
        lm_studio_base_url: lmUrl,
        bionic_model: bionicModel,
        lm_studio_model: lmModel,
        gemini_model: geminiModel,
        preferred_cloud_provider: preferredCloudProvider,
        active_local_model: activeLocalModel,
        enable_fast_path_in_online_mode: fastPathInOnline,
        temperature,
        context_window: contextWindow,
        simulate_offline: simulateOffline,
        allow_ai_self_modify: allowSelfMod,
      },
    });
    setSavedNotice("Routing mode, preferred cloud/local models, and self-modification settings saved.");
    void probeProviders();
    setTimeout(() => setSavedNotice(""), 3000);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-50 tracking-wide">
            AI Providers, Routing Modes & Server Credentials
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Switch immediately between Automatic Hybrid, Offline Local AI, and Online Priority cloud routing.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer border border-white/15 bg-black/30 px-3 py-1.5 rounded-lg">
            <input
              type="checkbox"
              checked={simulateOffline}
              onChange={(e) => void handleToggleOfflineTest(e.target.checked)}
              className="accent-amber-400"
            />
            Simulate Offline
          </label>

          <button
            type="button"
            onClick={() => void probeProviders()}
            disabled={probing}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-white/15 text-xs font-medium text-slate-100 hover:bg-white/5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probing ? "animate-spin" : ""}`} />
            Scan & Probe
          </button>
        </div>
      </div>

      {/* Live Routing Decision Banner */}
      <div className="rounded-xl border border-white/10 bg-black/35 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {status?.network_online ? (
            <Wifi className="w-5 h-5 text-emerald-400 shrink-0" />
          ) : (
            <WifiOff className="w-5 h-5 text-amber-400 shrink-0" />
          )}
          <div>
            <div className="text-xs font-mono uppercase" style={{ color: accentColor }}>
              Active Route:{" "}
              {status?.automatic_decision?.tier === "tier_2_cloud"
                ? `CLOUD PRIORITY (${status?.cloud_gemini.model || geminiModel})`
                : `LOCAL OFFLINE AI (${activeLocalModel || "Qwen2.5-7B-Instruct"})`}
            </div>
            <div className="text-xs text-slate-300 mt-0.5">
              {status?.automatic_decision?.reason || "Checking connectivity and API key status..."}
            </div>
          </div>
        </div>
        <div className="text-xs font-mono text-slate-400">
          Mode: {routingMode.toUpperCase()} · Wi-Fi: {status?.network_online ? "CONNECTED" : "OFFLINE"} · Server Key:{" "}
          {status?.cloud_gemini.configured ? "ACTIVE" : "NONE"}
        </div>
      </div>

      {/* Live Routing Mode Switcher (Immediate Save + Mode-Specific Panel) */}
      <form
        onSubmit={handleSave}
        className="rounded-xl border border-white/10 bg-black/35 p-5 space-y-5"
      >
        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <label className="text-sm font-medium text-slate-100">Routing Mode (Applies Immediately)</label>
            {savedNotice && <span className="text-xs text-emerald-400 font-mono">{savedNotice}</span>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                {
                  id: "hybrid_auto",
                  title: "Automatic Mode",
                  desc: "Online + Server Key -> Cloud Gemini; Offline or No Key -> Local AI",
                },
                {
                  id: "offline_only",
                  title: "Offline Only",
                  desc: "Strictly run your local GGUF / Bionic / LM Studio AI with zero cloud calls",
                },
                {
                  id: "online_only",
                  title: "Online Priority",
                  desc: "Prioritize preferred cloud model first with automatic local fallback",
                },
              ] as const
            ).map((opt) => {
              const isSelected = routingMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`routing-mode-${opt.id}`}
                  onClick={() => void handleSelectRoutingMode(opt.id)}
                  className={`text-left p-3.5 rounded-lg border transition-all ${
                    isSelected
                      ? "bg-white/10 text-slate-50"
                      : "border-white/10 bg-black/30 text-slate-300 hover:border-white/25"
                  }`}
                  style={{
                    borderColor: isSelected ? accentColor : undefined,
                    boxShadow: isSelected ? `0 0 14px ${accentColor}22` : "none",
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">{opt.title}</span>
                    {isSelected && (
                      <span
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                        style={{ backgroundColor: `${accentColor}25`, color: accentColor }}
                      >
                        ACTIVE
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 mt-1">{opt.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Mode-Specific Panel Content */}
        <div
          data-testid={`mode-panel-${routingMode}`}
          className="rounded-lg border border-white/10 bg-black/45 p-4 space-y-3"
        >
          {routingMode === "hybrid_auto" && (
            <>
              <div className="flex items-center gap-2 text-xs font-mono uppercase" style={{ color: accentColor }}>
                <Zap className="w-3.5 h-3.5" />
                Automatic Hybrid Policy
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Fast OS commands execute locally at 0ms. Complex queries automatically route to{" "}
                <span className="font-mono text-white">{geminiModel}</span> when online with a server key, or seamlessly fail over to{" "}
                <span className="font-mono text-white">{activeLocalModel}</span> via{" "}
                <span className="font-mono text-white">{activeLocal === "bionic" ? "Bionic LLM" : "LM Studio"}</span>.
              </p>
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fastPathInOnline}
                  onChange={(e) => setFastPathInOnline(e.target.checked)}
                  style={{ accentColor }}
                />
                Enable instant Tier-0 fast-path OS responses before cloud calls
              </label>
            </>
          )}

          {routingMode === "offline_only" && (
            <>
              <div className="flex items-center gap-2 text-xs font-mono uppercase" style={{ color: "#34D399" }}>
                <HardDrive className="w-3.5 h-3.5" />
                Sovereign Air-Gapped Local Execution
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                All cloud API traffic is suppressed for chat turns. Active recommended/downloaded model:{" "}
                <span className="font-mono text-emerald-300">{activeLocalModel || "Qwen/Qwen2.5-7B-Instruct-GGUF"}</span>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {onOpenExplorer && (
                  <button
                    type="button"
                    onClick={onOpenExplorer}
                    className="px-3 py-1.5 rounded border text-xs font-mono hover:bg-white/5"
                    style={{ borderColor: accentColor, color: accentColor }}
                  >
                    Browse / Download Local GGUF Models
                  </button>
                )}
              </div>
            </>
          )}

          {routingMode === "online_only" && (
            <>
              <div className="flex items-center gap-2 text-xs font-mono uppercase" style={{ color: accentColor }}>
                <Wifi className="w-3.5 h-3.5" />
                Online Priority Cloud Engine
              </div>
              <p className="text-xs text-slate-300 leading-relaxed">
                Prioritizes your selected high-speed cloud model (<span className="font-mono text-white">{geminiModel}</span>) with streaming tool calls and falls back to local AI only if the network drops.
              </p>
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fastPathInOnline}
                  onChange={(e) => setFastPathInOnline(e.target.checked)}
                  style={{ accentColor }}
                />
                Allow Tier-0 OS fast-path shortcuts in Online Priority mode
              </label>
            </>
          )}
        </div>

        {/* Preferred Cloud Provider, Active Cloud Model & Server Environment Secret Status (Hidden in Offline Only) */}
        {showCloudSection && (
          <div
            data-testid="providers-cloud-section"
            className="rounded-lg border border-white/10 bg-black/40 p-4 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-mono uppercase" style={{ color: accentColor }}>
                <KeyRound className="w-4 h-4" />
                Preferred Cloud Model &amp; Server API Key Status
              </div>
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[11px] font-mono border"
                style={{
                  borderColor: status?.cloud_gemini.configured ? "#10B981" : "#F59E0B",
                  color: status?.cloud_gemini.configured ? "#34D399" : "#FBBF24",
                }}
              >
                {status?.cloud_gemini.configured ? (
                  <>
                    <CheckCircle2 className="w-3 h-3" /> Server Key Active (GEMINI_API_KEY)
                  </>
                ) : (
                  <>
                    <ShieldAlert className="w-3 h-3" /> No Server Key Configured
                  </>
                )}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="preferred-cloud-provider" className="text-xs font-medium text-slate-300">
                  Preferred Cloud Provider
                </label>
                <select
                  id="preferred-cloud-provider"
                  value={preferredCloudProvider}
                  onChange={(e) => setPreferredCloudProvider(e.target.value as "gemini" | "auto")}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100"
                >
                  <option value="gemini">Google Gemini API (Recommended)</option>
                  <option value="auto">Automatic Failover (Gemini + Local)</option>
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="preferred-gemini-model" className="text-xs font-medium text-slate-300">
                  Preferred Cloud Model
                </label>
                <select
                  id="preferred-gemini-model"
                  value={geminiModel === "gemini-3.1-flash-lite" ? "gemini-3.5-flash-lite" : geminiModel}
                  onChange={(e) => setGeminiModel(e.target.value)}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono"
                >
                  <option value="gemini-4-hydrogen">gemini-4-hydrogen (Balanced Reasoning + Tools)</option>
                  <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Ultra-Low Latency)</option>
                </select>
              </div>
            </div>

            <div className="rounded-lg border border-white/10 bg-black/50 p-3 text-xs text-slate-300 space-y-2.5">
              <div>
                Enter or rotate your <code className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-white">GEMINI_API_KEY</code> on the backend server (encrypted at rest in <code className="px-1 py-0.5 rounded bg-white/10 font-mono text-white">.jarvis-data</code>, never returned to browser state).
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="Paste Gemini API Key (AIza...) to save or replace"
                  aria-label="Gemini API Key Input"
                  className="flex-1 bg-black/60 border border-white/15 rounded-lg px-3 py-1.5 text-xs text-slate-100 font-mono"
                />
                <button
                  type="button"
                  disabled={savingApiKey}
                  onClick={() => void handleSaveApiKey()}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-950 shrink-0"
                  style={{ backgroundColor: accentColor }}
                >
                  {savingApiKey ? "Saving Key..." : "Save / Update API Key"}
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => void handleTestProviderConnection()}
                  disabled={testingConn}
                  className="px-3 py-1.5 rounded border text-xs font-mono hover:bg-white/5"
                  style={{ borderColor: accentColor, color: accentColor }}
                >
                  {testingConn ? "Testing..." : "Test Provider Connection"}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await fetch("/api/config/clear-api-key", { method: "POST" });
                    setSavedNotice("Cleared server GEMINI_API_KEY for this session & switched to Offline Only.");
                    await onUpdateConfig({
                      providers: {
                        ...config.providers,
                        routing_mode: "offline_only",
                        simulate_offline: true,
                      },
                    });
                    await probeProviders();
                  }}
                  className="px-3 py-1.5 rounded border border-rose-500/40 bg-rose-950/25 text-xs text-rose-300 font-mono hover:bg-rose-900/35"
                >
                  Remove API Key &amp; Go Offline
                </button>
                {testResult && <span className="text-[11px] font-mono text-slate-300">{testResult}</span>}
              </div>
            </div>
          </div>
        )}

        {/* Local Backend Endpoints & Default Local Model (Hidden in Online Only) */}
        {showLocalSection && (
          <div data-testid="providers-local-section" className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="bionic-url" className="text-xs font-medium text-slate-300">
                  Bionic LLM Studio Base URL
                </label>
                <input
                  id="bionic-url"
                  type="url"
                  value={bionicUrl}
                  onChange={(e) => setBionicUrl(e.target.value)}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="bionic-model" className="text-xs font-medium text-slate-300">
                  Bionic Active Model
                </label>
                <input
                  id="bionic-model"
                  type="text"
                  value={bionicModel}
                  onChange={(e) => setBionicModel(e.target.value)}
                  placeholder={status?.bionic.models?.[0]?.id || "auto-discover via /v1/models"}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="lm-url" className="text-xs font-medium text-slate-300">
                  LM Studio Base URL
                </label>
                <input
                  id="lm-url"
                  type="url"
                  value={lmUrl}
                  onChange={(e) => setLmUrl(e.target.value)}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor="lm-model" className="text-xs font-medium text-slate-300">
                  LM Studio Active Model
                </label>
                <input
                  id="lm-model"
                  type="text"
                  value={lmModel}
                  onChange={(e) => setLmModel(e.target.value)}
                  placeholder={status?.lm_studio.models?.[0]?.id || "auto-discover via /v1/models"}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-sm text-slate-100 font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-1">
              <div className="space-y-1.5">
                <label htmlFor="preferred-local" className="text-xs font-medium text-slate-300">
                  Selected Local AI Backend
                </label>
                <select
                  id="preferred-local"
                  value={activeLocal}
                  onChange={(e) => setActiveLocal(e.target.value as LocalBackendType)}
                  className="w-full bg-black/50 border border-white/15 rounded-lg px-3 py-2 text-sm text-slate-100"
                >
                  <option value="bionic">Bionic LLM Studio</option>
                  <option value="lm_studio">LM Studio</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-300">
                  <label htmlFor="temp-slider">Local Temperature</label>
                  <span className="font-mono tabular-nums">{temperature.toFixed(2)}</span>
                </div>
                <input
                  id="temp-slider"
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex justify-between text-xs text-slate-300">
                  <label htmlFor="ctx-slider">Local Context Window</label>
                  <span className="font-mono tabular-nums">{contextWindow}</span>
                </div>
                <input
                  id="ctx-slider"
                  type="range"
                  min={4096}
                  max={65536}
                  step={2048}
                  value={contextWindow}
                  onChange={(e) => setContextWindow(Number(e.target.value))}
                  className="w-full accent-cyan-400"
                />
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between pt-2 border-t border-white/10">
          <span className="text-xs font-mono text-slate-400">
            {showLocalSection ? (
              <>
                Recommended Default Local Model: <span className="text-slate-200">{activeLocalModel}</span>
              </>
            ) : (
              <>
                Active Cloud Priority Model: <span className="text-slate-200">{geminiModel}</span>
              </>
            )}
          </span>
          <button
            type="submit"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-slate-950"
            style={{ backgroundColor: accentColor }}
          >
            <Save className="w-4 h-4" />
            Save All Provider Settings
          </button>
        </div>
      </form>

      {/* Auto-Detected Downloaded Local AI Models (Hidden in Online Only) */}
      {showLocalSection && (
      <div
        data-testid="providers-local-models-card"
        className="rounded-xl border border-white/10 bg-black/35 p-4 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <HardDrive className="w-4 h-4" style={{ color: accentColor }} />
            <span className="text-sm font-semibold text-slate-100">
              Auto-Detected Local AI Models on Disk ({detectedModels.length})
            </span>
          </div>
          {onOpenExplorer && (
            <button
              type="button"
              onClick={onOpenExplorer}
              className="px-2.5 py-1 rounded border border-white/15 text-xs font-mono hover:bg-white/5"
              style={{ color: accentColor }}
            >
              Open Local AI Web Explorer
            </button>
          )}
        </div>

        <div className="text-[11px] font-mono text-slate-400 break-all">
          Scanned: {scannedDirs.join(" · ") || ".jarvis-data/models, ~/models, ~/.lmstudio/models, ~/.cache/huggingface/hub, ~/.ollama/models/manifests"}
        </div>

        {detectedModels.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {detectedModels.map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-slate-100 truncate font-medium">{m.name}</div>
                  <div className="text-[10px] font-mono text-slate-400">
                    {m.format.toUpperCase()} · {(m.size_bytes / (1024 * 1024)).toFixed(1)} MB · {m.quantization || m.backend_hint}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleActivateDetectedModel(m)}
                  className="px-2.5 py-1 rounded text-[11px] font-semibold text-slate-950 shrink-0"
                  style={{ backgroundColor: accentColor }}
                >
                  Use Model
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-lg border border-white/10 bg-black/30 p-3 text-xs text-slate-400">
            Default quick-start target: <span className="font-mono text-slate-200">{activeLocalModel}</span>. Open Local AI Web Explorer to stream a GGUF straight into `.jarvis-data/models` (JARVIS switches to it automatically on completion).
          </div>
        )}
      </div>
      )}

      {/* Live Endpoint Probes & Self-Modification */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {showLocalSection && (
          <>
            <div className="rounded-xl border border-white/10 bg-black/35 p-4 space-y-1">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" /> Tier 1 · Bionic LLM Studio
              </div>
              <div className="text-sm font-semibold text-slate-100">
                {status?.bionic.available ? "Online" : "Standby"}
              </div>
              <div className="text-xs font-mono text-slate-400 truncate">{bionicUrl}</div>
            </div>

            <div className="rounded-xl border border-white/10 bg-black/35 p-4 space-y-1">
              <div className="text-xs text-slate-400 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5" /> Tier 1 · LM Studio
              </div>
              <div className="text-sm font-semibold text-slate-100">
                {status?.lm_studio.available ? "Online" : "Standby"}
              </div>
              <div className="text-xs font-mono text-slate-400 truncate">{lmUrl}</div>
            </div>
          </>
        )}

        <div className="rounded-xl border border-white/10 bg-black/35 p-4 flex items-center justify-between gap-2">
          <div>
            <div className="text-xs text-slate-400 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5" style={{ color: accentColor }} /> Self-Modification
            </div>
            <div className="text-xs font-semibold text-slate-100 mt-1">
              {allowSelfMod ? "Enabled (Backed up)" : "Disabled"}
            </div>
          </div>
          <input
            type="checkbox"
            aria-label="Allow AI self-modification"
            checked={allowSelfMod}
            onChange={(e) => void handleToggleSelfMod(e.target.checked)}
            className="w-4 h-4"
            style={{ accentColor }}
          />
        </div>
      </div>
    </div>
  );
}
