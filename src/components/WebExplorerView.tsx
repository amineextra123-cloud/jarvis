import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  HardDrive,
  Info,
  Pause,
  Play,
  RotateCw,
  Search,
  Sparkles,
  Star,
  Terminal,
  Wrench,
  X,
} from "lucide-react";
import type {
  HardwareFitProfile,
  HubModelEntry,
  ModelDownloadJob,
  ModelFitAssessment,
} from "../types/jarvis";
import type { HudTheme } from "../lib/themes";

interface WebExplorerViewProps {
  accentColor: string;
  theme?: HudTheme;
  activeLocalModel?: string;
  onModelActivated?: () => Promise<void>;
}

interface ExplorerNotice {
  id: string;
  level: "success" | "info" | "warning" | "error";
  title: string;
  detail: string;
}

interface ResolvedQuantOption {
  filename: string;
  download_url: string;
  format: string;
  quant: string;
  sizeGb: number;
  sizeLabel: string;
  fit?: ModelFitAssessment;
}

interface ClientPcSpecs {
  gpuName: string;
  vramGb: string;
  ramGb: string;
}

const PC_SPECS_STORAGE_KEY = "jarvis_pc_specs_v1";

function inferVramFromGpuString(renderer: string): number {
  const r = renderer.toLowerCase();
  if (/4090|3090|5090|7900\s*xtx|w7900|a6000|a100|h100/.test(r)) return 24;
  if (/5080|4080|7900\s*xt|4070\s*ti\s*super|6950|6900|6800|7800/.test(r)) return 16;
  if (/4070|3080|3060(?!\s*ti)|7700|6750|6700|arc\s*a770/.test(r)) return 12;
  if (/5060|4060|3070|3060\s*ti|2080|2070|7600|6650|6600|arc\s*a750/.test(r)) return 8;
  if (/3050|2060|1660|1650|arc\s*a580/.test(r)) return 6;
  if (/apple\s*m[1-9]/i.test(r)) return 16;
  if (/nvidia|geforce|rtx|gtx|radeon\s*rx/i.test(r)) return 8;
  return 0;
}

function detectInitialPcSpecs(): ClientPcSpecs {
  if (typeof window !== "undefined") {
    try {
      const saved = window.localStorage.getItem(PC_SPECS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<ClientPcSpecs>;
        if (parsed && (parsed.gpuName || parsed.vramGb || parsed.ramGb)) {
          return {
            gpuName: String(parsed.gpuName || ""),
            vramGb: String(parsed.vramGb || ""),
            ramGb: String(parsed.ramGb || ""),
          };
        }
      }
    } catch {
      // ignore storage error
    }
    try {
      const canvas = document.createElement("canvas");
      const gl = canvas.getContext("webgl") || canvas.getContext("experimental-webgl");
      if (gl && "getExtension" in gl) {
        const webgl = gl as WebGLRenderingContext;
        const dbg = webgl.getExtension("WEBGL_debug_renderer_info");
        const rawRenderer = dbg ? String(webgl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
        const isSoftware = /swiftshader|llvmpipe|softpipe|mesa\s+offscreen|basic\s+render/i.test(rawRenderer);
        if (rawRenderer && !isSoftware) {
          const cleanName = rawRenderer
            .replace(/^ANGLE\s*\([^,]+,\s*/i, "")
            .replace(/\s*(Direct3D11|Vulkan|OpenGL|Metal).*$/i, "")
            .replace(/\)$/, "")
            .trim();
          const estVram = inferVramFromGpuString(cleanName);
          const navMem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
          return {
            gpuName: cleanName,
            vramGb: estVram > 0 ? String(estVram) : "",
            ramGb: navMem && navMem >= 8 ? String(navMem >= 8 ? 16 : navMem) : "",
          };
        }
      }
    } catch {
      // ignore WebGL probe failure
    }
  }
  return { gpuName: "", vramGb: "", ramGb: "" };
}

function ModelAvatar({
  author,
  title,
  avatarUrl,
  size = "md",
}: {
  author: string;
  modelId?: string;
  title: string;
  avatarUrl?: string;
  size?: "sm" | "md" | "lg";
}) {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const dim = size === "lg" ? "w-16 h-16 rounded-2xl" : size === "sm" ? "w-9 h-9 rounded-lg" : "w-11 h-11 rounded-xl";
  const textSize = size === "lg" ? "text-base" : size === "sm" ? "text-[11px]" : "text-xs";
  const initials = (author || title || "HF").replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "HF";

  if (avatarUrl && !imgFailed) {
    return (
      <div className={`${dim} relative shrink-0 overflow-hidden border border-white/15 bg-zinc-900 p-0.5 flex items-center justify-center`}>
        <img
          src={avatarUrl}
          alt={`${author} — ${title}`}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-contain rounded-lg"
        />
      </div>
    );
  }

  return (
    <div
      aria-label={`${author || title} avatar`}
      className={`${dim} flex items-center justify-center shrink-0 border border-white/15 bg-zinc-900 text-zinc-200 font-mono font-bold tracking-wider ${textSize}`}
      title={author || title}
    >
      {initials}
    </div>
  );
}

function formatBytesHuman(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / 1024 ** 2;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function WebExplorerView({
  accentColor,
  theme,
  activeLocalModel: propActiveLocalModel,
  onModelActivated,
}: WebExplorerViewProps) {
  const [models, setModels] = useState<HubModelEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [recommendedQuickId, setRecommendedQuickId] = useState<string>("Qwen/Qwen2.5-7B-Instruct-GGUF");
  const [currentActiveModel, setCurrentActiveModel] = useState<string>(
    propActiveLocalModel || "Qwen/Qwen2.5-7B-Instruct-GGUF"
  );
  const [detailCache, setDetailCache] = useState<
    Record<
      string,
      {
        avatar_url?: string;
        readme_excerpt?: string;
        updated_ago?: string;
        downloads?: number;
        likes?: number;
        gguf_files?: HubModelEntry["gguf_files"];
      }
    >
  >({});
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(true);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);
  const [hubOnline, setHubOnline] = useState<boolean>(true);
  const [hubError, setHubError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sortFilter, setSortFilter] = useState<"compatible" | "downloads" | "params">("compatible");
  const [compatibleOnly, setCompatibleOnly] = useState(true);
  const [showAllCatalog, setShowAllCatalog] = useState(false);
  const [hardware, setHardware] = useState<HardwareFitProfile | null>(null);

  const [selectedQuantIdx, setSelectedQuantIdx] = useState(0);
  const [jobs, setJobs] = useState<ModelDownloadJob[]>([]);
  const [showDownloads, setShowDownloads] = useState(false);
  const [notices, setNotices] = useState<ExplorerNotice[]>([]);
  const [scanBusy, setScanBusy] = useState(false);
  const [downloadBusy, setDownloadBusy] = useState(false);
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [pcSpecs, setPcSpecs] = useState<ClientPcSpecs>(() => detectInitialPcSpecs());
  const [appliedPcSpecs, setAppliedPcSpecs] = useState<ClientPcSpecs>(() => detectInitialPcSpecs());
  const [detailRefreshSeq, setDetailRefreshSeq] = useState(0);
  const [editingSpecs, setEditingSpecs] = useState(false);

  const onModelActivatedRef = useRef(onModelActivated);
  onModelActivatedRef.current = onModelActivated;
  const fetchedDetailsRef = useRef<Set<string>>(new Set());
  const lastJobsSigRef = useRef<string>("");

  const bgBase = theme?.bgBase || "#09090b";
  const bgPanel = theme?.bgPanel || "#0d0d10";
  const bgCard = theme?.bgCard || "#111114";
  const borderCol = theme?.border || "rgba(63,63,70,0.65)";
  const accent = theme?.accent || accentColor || "#3b82f6";

  useEffect(() => {
    if (propActiveLocalModel) {
      setCurrentActiveModel(propActiveLocalModel);
    }
  }, [propActiveLocalModel]);

  const pushNotice = useCallback((level: ExplorerNotice["level"], title: string, detail: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setNotices((prev) => [{ id, level, title, detail }, ...prev].slice(0, 3));
    window.setTimeout(() => {
      setNotices((prev) => prev.filter((n) => n.id !== id));
    }, 6500);
  }, []);

  const pushNoticeRef = useRef(pushNotice);
  pushNoticeRef.current = pushNotice;

  const appendSpecsParams = useCallback(
    (params: URLSearchParams, specsOverride?: ClientPcSpecs) => {
      const s = specsOverride || appliedPcSpecs;
      const ram = Number.parseFloat(s.ramGb);
      const vram = Number.parseFloat(s.vramGb);
      if (Number.isFinite(ram) && ram > 0) params.set("ramGb", String(ram));
      if (s.vramGb.trim() !== "" && Number.isFinite(vram) && vram >= 0) params.set("vramGb", String(vram));
      if (s.gpuName.trim()) params.set("gpuName", s.gpuName.trim());
      return params;
    },
    [appliedPcSpecs]
  );

  const fetchCatalog = useCallback(
    async (queryText: string, specsOverride?: ClientPcSpecs) => {
      setLoadingCatalog(true);
      setHubError(null);
      try {
        const params = new URLSearchParams();
        if (queryText.trim()) params.set("q", queryText.trim());
        appendSpecsParams(params, specsOverride);
        const resp = await fetch(`/api/models/hub-search?${params.toString()}`);
        const d = await resp.json();
        if (d.hardware) setHardware(d.hardware);
        if (d.recommended_quick_id) setRecommendedQuickId(d.recommended_quick_id);
        if (d.active_local_model) setCurrentActiveModel(d.active_local_model);
        setHubOnline(d.online !== false);
        if (d.error && d.online === false) {
          setHubError("Live Hugging Face search unavailable — showing verified local-compatible catalog.");
        }
        if (Array.isArray(d.models)) {
          setModels(d.models);
          if (d.models.length > 0) {
            setSelectedId((prev) => {
              if (prev && d.models.some((m: HubModelEntry) => m.id === prev)) return prev;
              const rec = d.recommended_quick_id;
              return rec && d.models.some((m: HubModelEntry) => m.id === rec) ? rec : d.models[0].id;
            });
          }
        }
      } catch (err) {
        setHubOnline(false);
        setHubError(String(err));
        pushNoticeRef.current("error", "Catalog Fetch Failed", "Unable to reach local model hub service.");
      } finally {
        setLoadingCatalog(false);
      }
    },
    [appendSpecsParams]
  );

  const handleApplyPcSpecs = () => {
    const nextSpecs = { ...pcSpecs };
    try {
      window.localStorage.setItem(PC_SPECS_STORAGE_KEY, JSON.stringify(nextSpecs));
    } catch {
      // ignore storage error
    }
    fetchedDetailsRef.current.clear();
    setDetailCache({});
    setAppliedPcSpecs(nextSpecs);
    setDetailRefreshSeq((n) => n + 1);
    setEditingSpecs(false);
    void fetchCatalog(searchQuery, nextSpecs);
    pushNotice("success", "PC Specs Updated", "Model fit compatibility recalculated for your hardware.");
  };

  // Initial load + local hardware + download completion auto-switch polling (mounted once; never resets on parent re-renders)
  useEffect(() => {
    void fetchCatalog("");

    const scanParams = appendSpecsParams(new URLSearchParams());
    fetch(`/api/models/local-scan?${scanParams.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (d.hardware) setHardware(d.hardware);
      })
      .catch(() => {});

    const announcedCompleted = new Set<string>();
    const fetchJobs = () => {
      fetch("/api/models/downloads")
        .then((r) => r.json())
        .then((d) => {
          if (Array.isArray(d.jobs)) {
            const incoming = d.jobs as ModelDownloadJob[];
            const sig = incoming
              .map((j) => `${j.id}:${j.status}:${j.progress_pct}:${j.bytes_downloaded}`)
              .join("|");
            if (sig !== lastJobsSigRef.current) {
              lastJobsSigRef.current = sig;
              setJobs(incoming);
            }
            for (const j of incoming) {
              if (j.status === "completed" && !announcedCompleted.has(j.id)) {
                announcedCompleted.add(j.id);
                setCurrentActiveModel(j.filename);
                pushNoticeRef.current(
                  "success",
                  "Model Downloaded & Activated",
                  `JARVIS automatically switched active local model to ${j.filename}.`
                );
                void onModelActivatedRef.current?.();
              }
            }
          }
        })
        .catch(() => {});
    };
    fetchJobs();
    const timer = setInterval(fetchJobs, 2500);
    return () => clearInterval(timer);
  }, [fetchCatalog, appendSpecsParams]);

  // Debounced live Hugging Face search
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) return;
    const handle = window.setTimeout(() => {
      void fetchCatalog(trimmed);
    }, 420);
    return () => window.clearTimeout(handle);
  }, [searchQuery, fetchCatalog]);

  // Hydrate real Hugging Face .gguf siblings, sizes, README excerpt, and avatar when selecting a model
  useEffect(() => {
    if (!selectedId || fetchedDetailsRef.current.has(selectedId)) return;
    fetchedDetailsRef.current.add(selectedId);
    let cancelled = false;
    setLoadingDetail(true);
    const detailParams = appendSpecsParams(new URLSearchParams({ id: selectedId }));
    fetch(`/api/models/hub-detail?${detailParams.toString()}`)
      .then((r) => r.json())
      .then((d) => {
        if (cancelled || !d || d.error) {
          fetchedDetailsRef.current.delete(selectedId);
          return;
        }
        setDetailCache((prev) => ({
          ...prev,
          [selectedId]: {
            avatar_url: d.avatar_url,
            readme_excerpt: d.readme_excerpt,
            updated_ago: d.updated_ago,
            downloads: d.downloads,
            likes: d.likes,
            gguf_files: Array.isArray(d.gguf_files) && d.gguf_files.length > 0 ? d.gguf_files : undefined,
          },
        }));
      })
      .catch(() => {
        fetchedDetailsRef.current.delete(selectedId);
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, appendSpecsParams, detailRefreshSeq]);

  const handleAutoScan = async () => {
    setScanBusy(true);
    try {
      const resp = await fetch("/api/models/auto-scan");
      const data = await resp.json();
      if (data.success) {
        pushNotice(
          "success",
          "Local AI Scan Complete",
          `Detected ${data.count} local GGUF/Ollama models and synced jarvis_instructions.txt.`
        );
      } else {
        pushNotice("warning", "Local Scan Finished", "No downloadable weights detected in local model directory yet.");
      }
    } catch (err) {
      pushNotice("error", "Local Scan Error", String(err));
    } finally {
      setScanBusy(false);
    }
  };

  const filteredModels = useMemo(() => {
    const list = models
      .filter((m) => {
        if (compatibleOnly && m.compatible === false) return false;
        if (categoryFilter === "coding" && m.task !== "coding" && !m.tags?.includes("coding")) return false;
        if (categoryFilter === "vision" && !m.capabilities?.vision && m.task !== "vision") return false;
        if (categoryFilter === "reasoning" && !m.capabilities?.reasoning && m.task !== "reasoning") return false;
        if (categoryFilter === "quick" && !m.recommended_quick_chat) return false;
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const matchId = m.id.toLowerCase().includes(q);
          const matchTitle = (m.title || "").toLowerCase().includes(q);
          const matchAuthor = m.author.toLowerCase().includes(q);
          const matchTags = m.tags?.some((t) => t.toLowerCase().includes(q));
          if (!matchId && !matchTitle && !matchAuthor && !matchTags) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortFilter === "downloads") return (b.downloads || 0) - (a.downloads || 0);
        if (sortFilter === "params") return (a.params_b || 0) - (b.params_b || 0);
        const sa = (a.compatibility_score || 0) + (a.recommended_quick_chat ? 10 : 0);
        const sb = (b.compatibility_score || 0) + (b.recommended_quick_chat ? 10 : 0);
        if (sb !== sa) return sb - sa;
        return (b.downloads || 0) - (a.downloads || 0);
      });

    // Show the top 4 system-compatible models by default unless browsing all or filtering/searching
    const isDefaultSlice = !searchQuery.trim() && categoryFilter === "all" && !showAllCatalog;
    return isDefaultSlice ? list.slice(0, 4) : list;
  }, [models, compatibleOnly, categoryFilter, sortFilter, searchQuery, showAllCatalog]);

  const totalCompatibleCount = useMemo(
    () => models.filter((m) => m.compatible !== false).length,
    [models]
  );

  const selectedModel = useMemo(() => {
    const base = models.find((m) => m.id === selectedId) || filteredModels[0] || models[0] || null;
    if (!base) return null;
    const extra = detailCache[base.id];
    if (!extra) return base;
    return {
      ...base,
      avatar_url: extra.avatar_url || base.avatar_url,
      readme_excerpt: extra.readme_excerpt || base.readme_excerpt,
      updated_ago: extra.updated_ago || base.updated_ago,
      downloads: extra.downloads ?? base.downloads,
      likes: extra.likes ?? base.likes,
      gguf_files: extra.gguf_files && extra.gguf_files.length > 0 ? extra.gguf_files : base.gguf_files,
    };
  }, [models, selectedId, filteredModels, detailCache]);

  const quantOptions: ResolvedQuantOption[] = useMemo(() => {
    if (!selectedModel) return [];
    const files = selectedModel.gguf_files || [];
    if (files.length > 0) {
      return files.map((f) => {
        const gb = f.size_bytes
          ? Number((f.size_bytes / 1024 ** 3).toFixed(2))
          : f.fit?.weights_gb || Number(((selectedModel.params_b || 7) * 0.58).toFixed(2));
        return {
          filename: f.filename,
          download_url: f.download_url,
          format: f.format || "GGUF",
          quant: f.quantization,
          sizeGb: gb,
          sizeLabel: f.size_label || `${gb} GB`,
          fit: f.fit,
        };
      });
    }
    return [];
  }, [selectedModel]);

  useEffect(() => {
    setSelectedQuantIdx(0);
  }, [selectedId]);

  const currentQuant = quantOptions[selectedQuantIdx] || quantOptions[0] || null;
  const activeFit = currentQuant?.fit || selectedModel?.fit;

  const handleActivateModel = async (modelName: string) => {
    try {
      const resp = await fetch("/api/models/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelName }),
      });
      if (resp.ok) {
        setCurrentActiveModel(modelName);
        pushNotice("success", "Default Local AI Updated", `JARVIS now routes local turns to ${modelName}.`);
        await onModelActivated?.();
      }
    } catch (err) {
      pushNotice("error", "Activation Failed", String(err));
    }
  };

  const handleStartDownload = async () => {
    if (!selectedModel || !currentQuant) {
      pushNotice("warning", "No Direct GGUF File", "Select a repository with verified .gguf weights or open on Hugging Face.");
      return;
    }
    setDownloadBusy(true);
    try {
      const resp = await fetch("/api/models/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: currentQuant.download_url,
          filename: currentQuant.filename,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || data.error) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      if (data.job) {
        setJobs((prev) => [data.job, ...prev.filter((j) => j.id !== data.job.id)]);
      }
      setShowDownloads(true);
      pushNotice(
        "success",
        "Download Queued",
        `Streaming ${currentQuant.filename} (${currentQuant.sizeLabel}) from Hugging Face — JARVIS will switch to it once ready.`
      );
      void fetch("/api/models/auto-scan").catch(() => {});
    } catch (err) {
      pushNotice("error", "Download Request Failed", String(err));
    } finally {
      setDownloadBusy(false);
    }
  };

  return (
    <div
      className="relative flex flex-col h-full w-full text-[#f4f4f5] select-none overflow-hidden font-sans rounded-xl border"
      style={{ backgroundColor: bgBase, borderColor: borderCol }}
    >
      {/* Structured Toast Notification Feed */}
      {notices.length > 0 && (
        <div className="absolute top-14 right-5 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-auto">
          {notices.map((n) => {
            const borderCls =
              n.level === "error"
                ? "border-rose-500/60 bg-rose-950/90 text-rose-100"
                : n.level === "warning"
                ? "border-amber-500/60 bg-amber-950/90 text-amber-100"
                : n.level === "success"
                ? "border-emerald-500/60 bg-emerald-950/90 text-emerald-100"
                : "border-sky-500/60 bg-slate-900/95 text-sky-100";
            return (
              <div key={n.id} className={`flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg border shadow-xl text-xs ${borderCls}`}>
                {n.level === "error" ? (
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                ) : n.level === "success" ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <Info className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                )}
                <div className="flex-1 min-w-0">
                  <div className="font-semibold">{n.title}</div>
                  <div className="text-[11px] opacity-85 mt-0.5 leading-snug">{n.detail}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setNotices((prev) => prev.filter((item) => item.id !== n.id))}
                  className="opacity-70 hover:opacity-100 p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Top Application Bar */}
      <header
        className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 border-b shrink-0"
        style={{ backgroundColor: bgBase, borderColor: borderCol }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="text-sm font-semibold tracking-wide text-zinc-100 whitespace-nowrap">
            Local AI Web Explorer
          </span>
          <span data-testid="explorer-hardware-summary" className="text-xs text-zinc-400 font-mono truncate hidden sm:inline">
            {hardware
              ? `${hardware.gpu_present ? `${hardware.gpu_name} (${hardware.gpu_vram_gb.toFixed(1)} GB VRAM)` : "CPU Mode"} · ${hardware.system_ram_gb.toFixed(0)} GB RAM`
              : "Scanning host hardware..."}
          </span>
          <button
            type="button"
            data-testid="explorer-edit-specs-btn"
            onClick={() => setEditingSpecs((v) => !v)}
            className="px-2 py-0.5 rounded border border-zinc-700 bg-zinc-900/80 hover:bg-zinc-800 text-[11px] font-mono text-zinc-200 shrink-0"
          >
            {editingSpecs ? "Close Specs" : "Your PC Specs"}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setSearchQuery("");
              setCategoryFilter("all");
              setCompatibleOnly(true);
              setShowAllCatalog(false);
              void fetchCatalog("");
              pushNotice("info", "Showing Top 4 Compatible", "Sorted strictly for verified compatibility with your system memory.");
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap"
            style={{
              borderColor: `${accent}66`,
              backgroundColor: `${accent}18`,
              color: accent,
            }}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Top 4 Compatible</span>
          </button>

          <button
            type="button"
            onClick={handleAutoScan}
            disabled={scanBusy}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-zinc-700/80 bg-zinc-900/80 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap"
          >
            <RotateCw className={`w-3.5 h-3.5 ${scanBusy ? "animate-spin text-blue-400" : "text-zinc-400"}`} />
            <span>{scanBusy ? "Scanning..." : "Auto-Scan Local AI"}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDownloads((v) => !v)}
            className="flex items-center gap-2 text-xs text-zinc-200 px-3 py-1.5 rounded-lg border border-zinc-800 hover:bg-zinc-900 whitespace-nowrap tabular-nums"
          >
            <Download className="w-3.5 h-3.5 text-zinc-400" />
            <span>Downloads ({jobs.length})</span>
          </button>
        </div>
      </header>

      {/* Editable Your PC Specs Bar */}
      {editingSpecs && (
        <div
          data-testid="explorer-pc-specs-panel"
          className="px-5 py-3 border-b flex flex-wrap items-end gap-3 text-xs shrink-0"
          style={{ backgroundColor: bgCard, borderColor: borderCol }}
        >
          <div className="space-y-1 flex-1 min-w-[180px]">
            <label htmlFor="pc-spec-gpu" className="text-[11px] font-mono text-zinc-400">
              Your GPU Model (Auto-detected via WebGL or custom)
            </label>
            <input
              id="pc-spec-gpu"
              type="text"
              value={pcSpecs.gpuName}
              onChange={(e) => setPcSpecs((s) => ({ ...s, gpuName: e.target.value }))}
              placeholder="e.g. NVIDIA GeForce RTX 4070"
              className="w-full bg-black/50 border border-zinc-700 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
            />
          </div>
          <div className="space-y-1 w-28">
            <label htmlFor="pc-spec-vram" className="text-[11px] font-mono text-zinc-400">
              GPU VRAM (GB)
            </label>
            <input
              id="pc-spec-vram"
              type="number"
              min={0}
              max={256}
              step={1}
              value={pcSpecs.vramGb}
              onChange={(e) => setPcSpecs((s) => ({ ...s, vramGb: e.target.value }))}
              placeholder="e.g. 12"
              className="w-full bg-black/50 border border-zinc-700 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
            />
          </div>
          <div className="space-y-1 w-28">
            <label htmlFor="pc-spec-ram" className="text-[11px] font-mono text-zinc-400">
              System RAM (GB)
            </label>
            <input
              id="pc-spec-ram"
              type="number"
              min={4}
              max={1024}
              step={4}
              value={pcSpecs.ramGb}
              onChange={(e) => setPcSpecs((s) => ({ ...s, ramGb: e.target.value }))}
              placeholder="e.g. 32"
              className="w-full bg-black/50 border border-zinc-700 rounded-md px-2.5 py-1.5 text-xs text-zinc-100 font-mono"
            />
          </div>
          <button
            type="button"
            data-testid="explorer-apply-specs-btn"
            onClick={handleApplyPcSpecs}
            className="px-3.5 py-1.5 rounded-md text-xs font-semibold text-slate-950"
            style={{ backgroundColor: accent }}
          >
            Apply Specs
          </button>
        </div>
      )}

      {/* Recommended Quickest & Default Active Model Strip */}
      <div
        data-testid="recommended-local-banner"
        className="px-5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
        style={{ backgroundColor: bgPanel, borderColor: borderCol }}
      >
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span
            className="px-2 py-0.5 rounded font-mono text-[10px] font-bold uppercase"
            style={{ backgroundColor: `${accent}22`, color: accent }}
          >
            Latest & Quickest Pick
          </span>
          <span className="font-mono text-zinc-100 truncate">{recommendedQuickId}</span>
          <span className="text-zinc-500">·</span>
          <span className="text-zinc-400">
            Active Default: <strong className="font-mono text-emerald-400">{currentActiveModel}</strong>
          </span>
        </div>
        {currentActiveModel !== recommendedQuickId && (
          <button
            type="button"
            onClick={() => void handleActivateModel(recommendedQuickId)}
            className="px-2.5 py-1 rounded border text-[11px] font-mono hover:bg-white/5 shrink-0"
            style={{ borderColor: accent, color: accent }}
          >
            Use Recommended Default
          </button>
        )}
      </div>

      {/* Active Downloads Drawer */}
      {showDownloads && (
        <div
          className="px-5 py-3 border-b space-y-2 text-xs shrink-0"
          style={{ backgroundColor: bgCard, borderColor: borderCol }}
        >
          <div className="flex items-center justify-between">
            <span className="font-mono text-[11px] uppercase tracking-wider" style={{ color: accent }}>
              Model Download Queue (.jarvis-data/models)
            </span>
            <button type="button" onClick={() => setShowDownloads(false)} className="text-zinc-400 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {jobs.length === 0 ? (
            <div className="text-zinc-400 text-[11px]">
              No active downloads yet. Choose any compatible .gguf file below and click Download to fetch real weights directly from Hugging Face.
            </div>
          ) : (
            <div className="space-y-2 max-h-40 overflow-y-auto">
              {jobs.map((j) => (
                <div key={j.id} className="bg-black/40 border border-zinc-800 rounded-lg px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-mono text-[11px] text-zinc-100 truncate">{j.filename}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[11px] tabular-nums" style={{ color: j.status === "error" ? "#fb7185" : accent }}>
                        {j.status.toUpperCase()} · {Math.round(j.progress_pct || 0)}% ({formatBytesHuman(j.bytes_downloaded)}
                        {j.total_bytes > 0 ? ` / ${formatBytesHuman(j.total_bytes)}` : ""})
                      </span>
                      {j.status === "downloading" ? (
                        <button
                          type="button"
                          onClick={() => void fetch(`/api/models/download/${j.id}/pause`, { method: "POST" })}
                          className="p-1 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                          title="Pause download"
                        >
                          <Pause className="w-3 h-3" />
                        </button>
                      ) : j.status === "paused" || j.status === "error" ? (
                        <button
                          type="button"
                          onClick={() => void fetch(`/api/models/download/${j.id}/resume`, { method: "POST" })}
                          className="p-1 rounded border border-zinc-700 text-zinc-300 hover:text-white"
                          title="Resume download"
                        >
                          <Play className="w-3 h-3" />
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full transition-all duration-200"
                      style={{
                        width: `${Math.min(100, Math.max(2, j.progress_pct || 0))}%`,
                        backgroundColor: j.status === "error" ? "#f43f5e" : j.status === "completed" ? "#10b981" : accent,
                      }}
                    />
                  </div>
                  {j.error && <div className="text-[11px] text-rose-400 font-mono">{j.error}</div>}
                  {j.verified && j.sha256 && (
                    <div className="text-[10px] text-emerald-400 font-mono truncate">
                      Verified SHA-256: {j.sha256.slice(0, 24)}...
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Hub Status / Offline Warning Banner */}
      {hubError && (
        <div className="px-5 py-2 border-b border-amber-500/30 bg-amber-950/30 text-amber-200 text-xs flex items-center justify-between gap-2 shrink-0">
          <span>{hubError}</span>
          <button
            type="button"
            onClick={() => void fetchCatalog(searchQuery)}
            className="text-xs font-mono underline hover:text-white shrink-0"
          >
            Retry Hub Sync
          </button>
        </div>
      )}

      {/* Main Two-Pane Body (Responsive master/detail on Phone, side-by-side on Tablet/PC) */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        {/* Left Pane: System-Compatible Catalog */}
        <aside
          className={`${mobileShowDetail ? "hidden md:flex" : "flex"} w-full md:w-[360px] lg:w-[410px] md:max-w-[44%] flex-1 md:flex-initial border-b md:border-b-0 md:border-r flex-col min-h-0 shrink-0`}
          style={{ backgroundColor: bgPanel, borderColor: borderCol }}
        >
          <div className="p-3 border-b border-zinc-800/70 space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-zinc-500 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void fetchCatalog(searchQuery);
                }}
                placeholder="Search Hugging Face GGUF models (e.g. Qwen, Llama, DeepSeek)..."
                className="w-full bg-[#18181b] border border-zinc-700/60 rounded-lg pl-9 pr-8 py-2 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-blue-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    void fetchCatalog("");
                  }}
                  className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-zinc-300"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setCompatibleOnly((prev) => !prev)}
                className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors ${
                  compatibleOnly
                    ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-300"
                    : "bg-[#18181b] border-zinc-700/60 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {compatibleOnly ? "System Compatible" : "Including Heavy"}
              </button>

              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    aria-label="Category filter"
                    className="appearance-none bg-[#18181b] border border-zinc-700/60 rounded-md pl-2.5 pr-6 py-1 text-[11px] text-zinc-300 focus:outline-none cursor-pointer"
                  >
                    <option value="all">All tasks</option>
                    <option value="quick">Quick Chat</option>
                    <option value="coding">Coding</option>
                    <option value="vision">Vision</option>
                    <option value="reasoning">Reasoning</option>
                  </select>
                  <ChevronDown className="w-3 h-3 absolute right-1.5 top-2 text-zinc-500 pointer-events-none" />
                </div>

                <div className="relative">
                  <select
                    value={sortFilter}
                    onChange={(e) => setSortFilter(e.target.value as typeof sortFilter)}
                    aria-label="Sort models"
                    className="appearance-none bg-[#18181b] border border-zinc-700/60 rounded-md pl-2.5 pr-6 py-1 text-[11px] text-zinc-300 focus:outline-none cursor-pointer"
                  >
                    <option value="compatible">Best System Fit</option>
                    <option value="downloads">Most Downloaded</option>
                    <option value="params">Smallest Size</option>
                  </select>
                  <ChevronDown className="w-3 h-3 absolute right-1.5 top-2 text-zinc-500 pointer-events-none" />
                </div>
              </div>
            </div>

            {!searchQuery.trim() && categoryFilter === "all" && (
              <div className="flex items-center justify-between text-[11px] text-zinc-400 pt-0.5">
                <span>
                  {showAllCatalog
                    ? `Showing ${filteredModels.length} verified models`
                    : `Default Top ${filteredModels.length} Compatible for This PC`}
                </span>
                {models.length > 4 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCatalog((v) => !v)}
                    className="font-mono hover:underline"
                    style={{ color: accent }}
                  >
                    {showAllCatalog ? "Show Top 4 Only" : `Browse All (${totalCompatibleCount})`}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Model List */}
          <div className="flex-1 overflow-y-auto divide-y divide-zinc-800/40 p-2 space-y-1">
            {loadingCatalog ? (
              <div className="p-6 text-center text-xs text-zinc-400 font-mono">
                Querying Hugging Face Hub & checking system memory fit...
              </div>
            ) : filteredModels.length === 0 ? (
              <div className="p-6 text-center space-y-2 text-xs text-zinc-400">
                <div>No models matched your current filter.</div>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setCategoryFilter("all");
                    setCompatibleOnly(false);
                    setShowAllCatalog(true);
                    void fetchCatalog("");
                  }}
                  className="px-3 py-1.5 rounded border border-zinc-700 text-zinc-200 hover:bg-zinc-800"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              filteredModels.map((model) => {
                const isSelected = selectedModel?.id === model.id;
                const hydrated = detailCache[model.id];
                const avatar = hydrated?.avatar_url || model.avatar_url;
                const fitLabel = model.fit?.badge || "Compatible";
                return (
                  <button
                    key={model.id}
                    type="button"
                    data-testid={`explorer-model-card-${model.id}`}
                    onClick={() => {
                      setSelectedId(model.id);
                      setMobileShowDetail(true);
                    }}
                    className={`w-full text-left flex items-start gap-3 p-3 rounded-xl transition-all min-h-[56px] ${
                      isSelected
                        ? "bg-blue-600/15 border border-blue-500/70"
                        : "hover:bg-zinc-800/40 border border-transparent"
                    }`}
                  >
                    <ModelAvatar
                      author={model.author}
                      modelId={model.id}
                      title={model.title || model.id}
                      avatarUrl={avatar}
                      size="md"
                    />

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-xs text-zinc-100 truncate">
                          {model.title || model.id}
                        </span>
                        <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                          {model.parameters || `${model.params_b}B`}
                        </span>
                      </div>

                      <div className="text-[11px] font-mono text-zinc-500 truncate mt-0.5">{model.id}</div>

                      <p className="text-[11px] text-zinc-400 line-clamp-1 mt-1">{model.description}</p>

                      <div className="flex items-center gap-2 mt-1.5 text-[10px] text-zinc-400 tabular-nums">
                        <span className={model.compatible === false ? "text-rose-400" : "text-emerald-400"}>
                          {fitLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{(model.downloads || 0).toLocaleString()} pulls</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0 text-zinc-400 pt-0.5">
                      {model.capabilities?.vision && (
                        <span title="Vision">
                          <Eye className="w-3.5 h-3.5" />
                        </span>
                      )}
                      {model.capabilities?.tools && (
                        <span title="Tool Calling">
                          <Wrench className="w-3.5 h-3.5" />
                        </span>
                      )}
                      {model.capabilities?.reasoning && (
                        <span title="Reasoning">
                          <Brain className="w-3.5 h-3.5" />
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right Pane: Real Model Details & Direct Download */}
        <main
          className={`${mobileShowDetail ? "flex" : "hidden md:flex"} flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 lg:p-8 flex-col space-y-5 sm:space-y-6`}
          style={{ backgroundColor: bgBase }}
        >
          <div className="md:hidden flex items-center justify-between gap-2 pb-2 border-b border-zinc-800/80 shrink-0">
            <button
              type="button"
              onClick={() => setMobileShowDetail(false)}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3 py-2 rounded-lg border border-zinc-700 text-xs font-medium text-zinc-100"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>All Models</span>
            </button>
            <span className="text-[11px] font-mono text-zinc-400 truncate">{selectedModel?.id || ""}</span>
          </div>
          {!selectedModel ? (
            <div className="flex-1 flex items-center justify-center text-xs text-zinc-400 font-mono">
              Select a compatible AI model from the left list to inspect repository weights.
            </div>
          ) : (
            <>
              {/* Header Row */}
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-4 min-w-0">
                  <ModelAvatar
                    author={selectedModel.author}
                    modelId={selectedModel.id}
                    title={selectedModel.title || selectedModel.id}
                    avatarUrl={selectedModel.avatar_url}
                    size="lg"
                  />

                  <div className="min-w-0">
                    <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-white">
                      {selectedModel.title || selectedModel.id}
                    </h1>
                    <div className="text-xs text-zinc-400 mt-1 font-mono break-all">
                      {selectedModel.id} · By {selectedModel.author}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400 mt-2 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Download className="w-3.5 h-3.5 text-zinc-500" />
                        {(selectedModel.downloads || 0).toLocaleString()} downloads
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <Star className="w-3.5 h-3.5 text-zinc-500" />
                        {(selectedModel.likes || 0).toLocaleString()} likes
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{selectedModel.updated_ago || "Verified"}</span>
                      <span aria-hidden="true">·</span>
                      <span className={hubOnline ? "text-emerald-400" : "text-amber-400"}>
                        {hubOnline ? "Live Hugging Face Repo" : "Offline Seed"}
                      </span>
                    </div>
                  </div>
                </div>

                <a
                  href={`https://huggingface.co/${selectedModel.id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-2 px-3.5 py-2 rounded-lg border border-zinc-700/80 bg-zinc-900/70 hover:bg-zinc-800 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap"
                >
                  <span>Open on Hugging Face</span>
                  <ExternalLink className="w-3.5 h-3.5 text-zinc-400" />
                </a>
              </div>

              {/* Download & Compatibility Section */}
              <div className="rounded-xl border p-5 space-y-4" style={{ backgroundColor: bgCard, borderColor: borderCol }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-zinc-100">
                    Verified GGUF Weights & Hardware Fit
                    {loadingDetail ? " (syncing file list...)" : ""}
                  </span>
                  <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                    <HardDrive className="w-3.5 h-3.5 text-zinc-500" />
                    <span>Target:</span>
                    <span className="text-zinc-200 font-mono">.jarvis-data/models</span>
                  </div>
                </div>

                {quantOptions.length > 0 ? (
                  <div className="relative">
                    <select
                      value={selectedQuantIdx}
                      onChange={(e) => setSelectedQuantIdx(Number(e.target.value))}
                      aria-label="Select GGUF file"
                      className="w-full appearance-none bg-[#18181b] border border-zinc-700/80 rounded-lg px-4 py-2.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-blue-500 cursor-pointer"
                    >
                      {quantOptions.map((opt, idx) => (
                        <option key={`${opt.filename}-${idx}`} value={idx}>
                          {opt.filename} · {opt.quant} · {opt.sizeLabel} ({opt.fit?.badge || "Compatible"})
                        </option>
                      ))}
                    </select>
                    <ChevronDown className="w-4 h-4 absolute right-3 top-3 text-zinc-400 pointer-events-none" />
                  </div>
                ) : (
                  <div className="rounded-lg border border-zinc-800 bg-black/30 px-4 py-3 text-xs text-zinc-400">
                    No single-file .gguf artifacts listed in repo root. Click "Open on Hugging Face" to inspect sharded weights.
                  </div>
                )}

                {activeFit && (
                  <div className="text-xs text-zinc-300 flex flex-wrap items-center justify-between gap-3 pt-1">
                    <div className="space-y-1">
                      <div className="font-medium flex items-center gap-2">
                        <Cpu className="w-3.5 h-3.5 text-zinc-400" />
                        <span className={activeFit.tier === "too_heavy" ? "text-rose-300" : "text-emerald-300"}>
                          {activeFit.badge}
                        </span>
                        <span className="text-zinc-500">·</span>
                        <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                          Weights {activeFit.weights_gb} GB + KV {activeFit.kv_cache_gb} GB = {activeFit.total_footprint_gb} GB
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400">{activeFit.summary}</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleActivateModel(currentQuant?.filename || selectedModel.id)}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition-colors hover:bg-white/5"
                        style={{ borderColor: accent, color: accent }}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Set Active Default</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleStartDownload()}
                        disabled={downloadBusy || !currentQuant}
                        className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold text-slate-950 transition-colors disabled:opacity-50"
                        style={{ backgroundColor: accent }}
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{currentQuant ? `Download ${currentQuant.sizeLabel}` : "Unavailable"}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleAutoScan()}
                        className="flex items-center gap-1.5 px-3 py-2 rounded-lg border border-zinc-700 bg-zinc-800/80 hover:bg-zinc-700 text-xs font-medium text-zinc-200 transition-colors"
                      >
                        <Terminal className="w-3.5 h-3.5 text-zinc-300" />
                        <span>Link Engine</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Specifications Grid */}
              <div className="space-y-3">
                <h2 className="text-sm font-semibold text-zinc-200">Model Summary & Specifications</h2>
                <p className="text-xs text-zinc-300 leading-relaxed">{selectedModel.description}</p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  <div className="p-3 rounded-lg border border-zinc-800 bg-[#111114]">
                    <div className="text-[11px] text-zinc-500">Parameters</div>
                    <div className="text-xs font-mono font-semibold text-zinc-100 mt-1 tabular-nums">
                      {selectedModel.parameters || `${selectedModel.params_b}B`}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-zinc-800 bg-[#111114]">
                    <div className="text-[11px] text-zinc-500">Architecture</div>
                    <div className="text-xs font-mono font-semibold text-zinc-100 mt-1">
                      {selectedModel.architecture || "transformer"}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-zinc-800 bg-[#111114]">
                    <div className="text-[11px] text-zinc-500">Quantization</div>
                    <div className="text-xs font-mono font-semibold text-zinc-100 mt-1">
                      {currentQuant?.quant || selectedModel.quantization || "Q4_K_M"}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg border border-zinc-800 bg-[#111114]">
                    <div className="text-[11px] text-zinc-500">Capabilities</div>
                    <div className="text-xs text-zinc-200 mt-1 font-mono truncate">
                      {[
                        selectedModel.capabilities?.tools ? "Tools" : null,
                        selectedModel.capabilities?.reasoning ? "Reasoning" : null,
                        selectedModel.capabilities?.vision ? "Vision" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || "Text Chat"}
                    </div>
                  </div>
                </div>
              </div>

              {/* Live README / Highlights */}
              <div className="space-y-3 pt-3 border-t border-zinc-800/80">
                <h2 className="text-sm font-semibold text-zinc-200">Repository Information</h2>
                {selectedModel.readme_excerpt ? (
                  <pre className="whitespace-pre-wrap font-sans text-xs text-zinc-300 leading-relaxed bg-[#111114] border border-zinc-800 rounded-lg p-4 max-h-60 overflow-y-auto">
                    {selectedModel.readme_excerpt}
                  </pre>
                ) : null}

                {selectedModel.highlights && selectedModel.highlights.length > 0 && (
                  <ul className="space-y-2 text-xs text-zinc-400">
                    {selectedModel.highlights.map((highlight, idx) => {
                      const parts = highlight.split(":");
                      if (parts.length > 1) {
                        return (
                          <li key={idx} className="flex items-start gap-2">
                            <span className="text-zinc-600 select-none">•</span>
                            <div>
                              <strong className="text-zinc-200 font-semibold">{parts[0]}:</strong>
                              <span>{parts.slice(1).join(":")}</span>
                            </div>
                          </li>
                        );
                      }
                      return (
                        <li key={idx} className="flex items-start gap-2">
                          <span className="text-zinc-600 select-none">•</span>
                          <span>{highlight}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
