import crypto from "node:crypto";
import { GoogleGenAI, ThinkingLevel, type FunctionDeclaration } from "@google/genai";
import { buildPersonalityDirective } from "../src/lib/personality.ts";
import { matchFastPath, matchNativeGreeting, matchVoiceConfirmDecision } from "../src/lib/fastPath.ts";
import {
  buildGeminiConversationContents,
  extractHermesToolCalls,
  isHologramPrompt,
  sanitizeJsonSchemaForGemini,
  selectInferenceTierWithReason,
} from "../src/lib/routerLogic.ts";
import type { InferenceTier, ToolDescriptor, ToolExecutionRecord } from "../src/types/jarvis.ts";
import { getUiLocale } from "../src/lib/i18n.ts";
import { scanConnectedFolder } from "./models3d.ts";
import { collectSystemTelemetry, scanLocalAiModels } from "./telemetry.ts";
import type { McpManager } from "./mcp.ts";
import type { JarvisStorage } from "./storage.ts";
import { BUILTIN_TOOLS, type ToolExecutor } from "./tools.ts";

export interface LocalProviderProbe {
  available: boolean;
  provider: string;
  endpoint: string;
  models: Array<{ id: string; supports_vision: boolean }>;
  error?: string;
}

export function isValidCloudApiKey(raw?: string): boolean {
  const k = String(raw || "").trim();
  if (!k || k.length < 24) return false;
  if (/^(?:my[_-]?gemini|your[_-]?|placeholder|example|changeme|null|undefined)/i.test(k)) {
    return false;
  }
  return true;
}

function isSafeLocalEndpoint(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1";
  } catch {
    return false;
  }
}

export function isQuotaExhaustedError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return /(?:429|resource_exhausted|quota exceeded|generate_content_free_tier_requests|limit:\s*\d+)/i.test(raw);
}

export function isTransientCloudError(err: unknown): boolean {
  if (isQuotaExhaustedError(err)) return false;
  const raw = err instanceof Error ? err.message : String(err);
  return /(?:503|unavailable|high demand|overloaded|timed out|timeout|econnreset|etimedout|fetch failed)/i.test(
    raw
  );
}

function humanizeCloudError(errMsg: string): string {
  const lower = errMsg.toLowerCase();
  if (/(?:503|unavailable|high demand|overloaded)/.test(lower)) {
    return "Cloud servers are experiencing temporary high demand right now. Please try again in a moment, or switch to a Local AI model.";
  }
  if (/(?:429|rate limit|resource_exhausted|quota)/.test(lower)) {
    return "Daily cloud API quota has been reached for this key. Switch to Offline / Local AI mode or try again after your quota resets.";
  }
  if (/(?:timeout|timed out)/.test(lower)) {
    return "The cloud response timed out. Please ask again or use a shorter prompt.";
  }
  if (/(?:api key|api_key|permission_denied|401|403)/.test(lower)) {
    return "Cloud API key authentication failed. Check GEMINI_API_KEY in Settings > Secrets.";
  }
  const cleanText = errMsg
    .replace(/\{[\s\S]*\}/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleanText || "I ran into a temporary connection issue. Please try asking again.";
}

export function stripReasoningBlocks(text: string): string {
  return String(text || "")
    .replace(/<(?:think|thinking|reasoning)>[\s\S]*?<\/(?:think|thinking|reasoning)>/gi, "")
    .trim();
}

export function toolCallSignature(name: string, args: Record<string, unknown>): string {
  const keys = Object.keys(args || {}).sort();
  const sorted: Record<string, unknown> = {};
  for (const k of keys) sorted[k] = args[k];
  return `${name}::${JSON.stringify(sorted)}`;
}

export class CognitiveRouterService {
  private storage: JarvisStorage;
  private tools: ToolExecutor;
  private mcp: McpManager;
  private activeAborts: Set<string> = new Set();

  private cachedApiKey = "";
  private cachedCloudAi: GoogleGenAI | null = null;
  private cachedStatus: Awaited<ReturnType<CognitiveRouterService["computeProvidersStatus"]>> | null = null;
  private cachedStatusAt = 0;
  private cachedStatusKey = "";
  private cachedDeclKey = "";
  private cachedDecls: FunctionDeclaration[] = [];
  private modelCooldownUntil = new Map<string, number>();
  private pendingCloseActions = new Map<
    string,
    { toolName: string; args: Record<string, unknown>; targetLabel: string; summaryTemplate: string }
  >();

  constructor(storage: JarvisStorage, tools: ToolExecutor, mcp: McpManager) {
    this.storage = storage;
    this.tools = tools;
    this.mcp = mcp;
  }

  private getGeminiClient(): GoogleGenAI | null {
    const key = (process.env.GEMINI_API_KEY || "").trim();
    if (!isValidCloudApiKey(key)) {
      this.cachedApiKey = "";
      this.cachedCloudAi = null;
      return null;
    }
    if (key !== this.cachedApiKey || !this.cachedCloudAi) {
      this.cachedApiKey = key;
      this.cachedCloudAi = new GoogleGenAI({
        apiKey: key,
        httpOptions: { headers: { "User-Agent": "aistudio-build" } },
      });
    }
    return this.cachedCloudAi;
  }

  abortAll() {
    this.activeAborts.add("global");
  }

  clearAbort() {
    this.activeAborts.clear();
  }

  invalidateStatusCache() {
    this.cachedStatus = null;
    this.cachedStatusAt = 0;
    this.cachedStatusKey = "";
  }

  async probeLocalEndpoint(baseUrl: string, provider: string): Promise<LocalProviderProbe> {
    if (!isSafeLocalEndpoint(baseUrl)) {
      return {
        available: false,
        provider,
        endpoint: baseUrl,
        models: [],
        error: "Local inference endpoints must target localhost / 127.0.0.1.",
      };
    }
    try {
      const resp = await fetch(`${baseUrl.replace(/\/$/, "")}/models`, {
        signal: AbortSignal.timeout(250),
      });
      if (!resp.ok) {
        return { available: false, provider, endpoint: baseUrl, models: [], error: `HTTP ${resp.status}` };
      }
      const data = (await resp.json()) as { data?: Array<{ id?: string }> };
      const models = (data.data || [])
        .filter((m) => typeof m.id === "string" && m.id.length > 0)
        .map((m) => {
          const id = String(m.id);
          const lower = id.toLowerCase();
          return {
            id,
            supports_vision: /vl|vision|llava|pixtral|gemma-3/.test(lower),
          };
        });
      return { available: true, provider, endpoint: baseUrl, models };
    } catch (err) {
      return { available: false, provider, endpoint: baseUrl, models: [], error: String(err) };
    }
  }

  async probeInternetConnectivity(): Promise<boolean> {
    const cfg = this.storage.getConfig();
    if (cfg.providers.simulate_offline) {
      return false;
    }
    try {
      await Promise.any([
        fetch("https://generativelanguage.googleapis.com", {
          method: "HEAD",
          signal: AbortSignal.timeout(1100),
        }),
        fetch("https://www.google.com/generate_204", {
          method: "HEAD",
          signal: AbortSignal.timeout(1100),
        }),
      ]);
      return true;
    } catch {
      return false;
    }
  }

  private async computeProvidersStatus() {
    const cfg = this.storage.getConfig();
    const hasApiKey = isValidCloudApiKey(process.env.GEMINI_API_KEY);
    const offlineProbeFallback = (provider: string, endpoint: string): LocalProviderProbe => ({
      available: false,
      provider,
      endpoint,
      models: [],
    });

    const skipLocalProbes = cfg.providers.routing_mode === "online_only" && hasApiKey && !cfg.providers.simulate_offline;
    const [bionic, lmStudio, networkOnline] = await Promise.all([
      skipLocalProbes
        ? Promise.resolve(offlineProbeFallback("Bionic LLM Studio", cfg.providers.bionic_base_url))
        : this.probeLocalEndpoint(cfg.providers.bionic_base_url, "Bionic LLM Studio"),
      skipLocalProbes
        ? Promise.resolve(offlineProbeFallback("LM Studio", cfg.providers.lm_studio_base_url))
        : this.probeLocalEndpoint(cfg.providers.lm_studio_base_url, "LM Studio"),
      cfg.providers.simulate_offline ? Promise.resolve(false) : this.probeInternetConnectivity(),
    ]);
    const primaryLocal =
      cfg.providers.active_local_backend === "bionic" ? bionic : lmStudio;
    const secondaryLocal =
      cfg.providers.active_local_backend === "bionic" ? lmStudio : bionic;
    const activeLocal = primaryLocal.available ? primaryLocal : secondaryLocal;

    const decision = selectInferenceTierWithReason({
      mode: cfg.providers.routing_mode,
      prompt: "",
      historyCount: 0,
      hasAttachments: false,
      localAvailable: activeLocal.available,
      localSupportsVision: activeLocal.models.some((m) => m.supports_vision),
      cloudAvailable: hasApiKey,
      networkOnline,
    });

    return {
      routing_mode: cfg.providers.routing_mode,
      active_local_backend: cfg.providers.active_local_backend,
      active_local_model: cfg.providers.active_local_model || "",
      preferred_cloud_provider: cfg.providers.preferred_cloud_provider || "gemini",
      simulate_offline: cfg.providers.simulate_offline,
      network_online: networkOnline,
      automatic_decision: decision,
      bionic,
      lm_studio: lmStudio,
      cloud_gemini: {
        configured: hasApiKey,
        model: cfg.providers.gemini_model || "gemini-3.5-flash-lite",
      },
    };
  }

  async getProvidersStatus(force = false) {
    const cfg = this.storage.getConfig();
    const fingerprint = [
      isValidCloudApiKey(process.env.GEMINI_API_KEY),
      cfg.providers.routing_mode,
      cfg.providers.simulate_offline,
      cfg.providers.active_local_backend,
      cfg.providers.bionic_base_url,
      cfg.providers.lm_studio_base_url,
      cfg.providers.gemini_model,
      cfg.providers.active_local_model || "",
      cfg.providers.preferred_cloud_provider || "gemini",
    ].join("|");

    const cacheTtl = this.cachedStatus?.network_online ? 45000 : 4000;
    if (
      !force &&
      this.cachedStatus &&
      this.cachedStatusKey === fingerprint &&
      Date.now() - this.cachedStatusAt < cacheTtl
    ) {
      return this.cachedStatus;
    }

    const fresh = await this.computeProvidersStatus();
    this.cachedStatus = fresh;
    this.cachedStatusAt = Date.now();
    this.cachedStatusKey = fingerprint;
    return fresh;
  }


  private getAllTools(): ToolDescriptor[] {
    return [...BUILTIN_TOOLS, ...this.mcp.listTools()];
  }

  private buildSystemPrompt(userPrompt: string): string {
    const cfg = this.storage.getConfig();
    const personality = buildPersonalityDirective(cfg.voice);
    const locale = getUiLocale(cfg.ui.language);
    const memories = this.storage.recallMemories(userPrompt, 8);
    const memBlock =
      memories.length > 0
        ? memories.map((m) => `- [${m.category}] ${m.key}: ${m.value}`).join("\n")
        : "No prior matching facts recalled.";

    const enabledPlugins = this.storage
      .listPlugins()
      .filter((p) => p.enabled && typeof p.prompt_instructions === "string" && p.prompt_instructions.trim().length > 0);
    const pluginSkillsBlock =
      enabledPlugins.length > 0
        ? `\nEnabled Claude Code Plugin Skills:\n${enabledPlugins
            .slice(0, 8)
            .map((p) => `- [${p.name}]: ${p.prompt_instructions.slice(0, 700)}`)
            .join("\n")}`
        : "";

    return [
      "You are JARVIS, an intelligent, fast, voice-capable desktop AI co-pilot and operating system assistant.",
      `Active Interface Language: ${locale.langName}. ${locale.replyHint}`,
      "Be direct, accurate, and genuinely helpful. Answer in clear, natural spoken sentences (no decorative formatting clutter unless the user explicitly asks for code or structured lists).",
      "Execute user requests and tools directly without asking confirmation. Only ask confirmation before closing or terminating an open application.",
      "Always use your tools for real actions instead of guessing or inventing answers: get_jarvis_settings & update_jarvis_settings to view or modify your own live settings (switch theme by exact/partial name, switch back to male or female or named voice personas, change language, mute/unmute mic, switch between auto/phone/tablet/pc layout editions, tone, orb style), download_artifact to download source code zip, Linux AppImage, Windows bundle, Android APK, or Hugging Face GGUF AI models when requested, github_inspect_repo and github_read_file for GitHub repositories/files, fetch_webpage for public URLs, geocode_and_route for places/routes/weather, read_workspace_file and search_workspace_files for local codebase files, inspect_connected_folder and create_blender_3d_model for 3D assets, generate_project_hologram for 3D holograms, get_thermal_telemetry / get_battery_telemetry / get_network_status / execute_os_action for live PC telemetry, memory_remember for saving facts, and ui_mode_switch for opening Globe, Hand Tracking, 3D Studio, or Settings.",
      "",
      personality,
      "",
      `Recalled Long-Term Memory:\n${memBlock}${pluginSkillsBlock}`,
    ].join("\n");
  }

  private async buildIntelligentOfflineReply(
    userPrompt: string,
    routingReason: string
  ): Promise<{ text: string; toolRecord?: ToolExecutionRecord }> {
    const cfg = this.storage.getConfig();
    const lower = userPrompt.toLowerCase();
    const lang = cfg.ui.language || "en";

    // Detect Darija / Arabic / French greetings or questions directly
    const isDarija =
      lang === "ary" ||
      /\b(salam|labas|bikhir|chno|kifach|chhal|fin|wash|mzyan|cv|bghit)\b/i.test(userPrompt);
    const isFrench =
      lang === "fr" || /\b(bonjour|salut|comment|merci|ça va|quel|système)\b/i.test(userPrompt);
    const isArabic = lang === "ar" || /[\u0600-\u06FF]/.test(userPrompt);

    // Inspect connected folder or project files if user asks about folder/files/3D models
    if (/(folder|directory|files|3d|blend|glb|dossier|fichier|ملف)/i.test(lower)) {
      const scan = scanConnectedFolder(cfg.ui.connected_folder);
      const modelList = scan.models3d.slice(0, 6).map((m) => m.relPath).join(", ");
      const fileList = scan.files.slice(0, 8).map((f) => f.relPath).join(", ");
      const text = isDarija
        ? `الأنظمة متصلة بالمجلد: ${scan.folder}\nلقيت ${scan.files.length} ملف(ات) و ${scan.models3d.length} موديل 3D.\n${modelList ? `الموديلات: ${modelList}\n` : ""}الملفات: ${fileList}`
        : `Connected Folder: ${scan.folder}\nDetected ${scan.files.length} file(s) and ${scan.models3d.length} 3D asset(s) (.blend/.glb/.obj/.stl).\n${
            modelList ? `3D Models: ${modelList}\n` : ""
          }Top files: ${fileList || "empty folder"}`;
      return {
        text,
        toolRecord: {
          id: `off_${crypto.randomUUID().slice(0, 8)}`,
          name: "inspect_connected_folder",
          arguments: { folder: cfg.ui.connected_folder },
          result: { folder: scan.folder, total_files: scan.files.length, models_3d_count: scan.models3d.length },
          risk_tier: "T0",
          status: "done",
        },
      };
    }

    // Live hardware / status queries
    if (/(status|cpu|ram|mem|gpu|temp|health|system|time|battery|حالة|نظام|pc)/i.test(lower)) {
      const tel = await collectSystemTelemetry();
      const models = scanLocalAiModels([cfg.ui.models_download_dir]);
      const text = isDarija
        ? `كلشي خدام مزيان أ سيدي. المعالج CPU فـ ${tel.cpu.usage_pct}% والذاكرة RAM فـ ${tel.memory.used_pct}% (${tel.process_count ?? "N/A"} عملية شغالة). كاين ${models.length} موديل محلي واجد.`
        : isFrench
        ? `Tous les systèmes sont opérationnels. CPU à ${tel.cpu.usage_pct}%, RAM à ${tel.memory.used_pct}% (${tel.process_count ?? "N/A"} processus actifs), ${models.length} modèle(s) local détecté(s).`
        : `All systems nominal (${tel.hostname}). CPU load is ${tel.cpu.usage_pct}% across ${tel.cpu.cores} cores, memory usage is ${tel.memory.used_pct}%, running ${
            tel.process_count ?? "N/A"
          } active processes, with ${models.length} local AI model(s) detected on disk.`;
      return {
        text,
        toolRecord: {
          id: `off_${crypto.randomUUID().slice(0, 8)}`,
          name: "get_thermal_telemetry",
          arguments: {},
          result: { cpu_usage_pct: tel.cpu.usage_pct, memory_used_pct: tel.memory.used_pct, processes: tel.process_count },
          risk_tier: "T0",
          status: "done",
        },
      };
    }

    if (isDarija) {
      return {
        text: `وعليكم السلام! أنا جارفيس واجد باش نعاونك. تقدر تطلب مني: "switch to hand tracking" لتتبع اليد، "show earth hologram" للكرة الأرضية، "open 3d studio" لملفات Blender و GLB، أو تسولني على ملفات المجلد والنظام.`,
      };
    }
    if (isFrench) {
      return {
        text: `Bonjour, JARVIS à votre écoute (${routingReason}). Je peux analyser votre dossier connecté, ouvrir la caméra Hand Tracking ("switch to hand tracking"), afficher le Globe 3D ("show earth hologram"), générer des modèles Blender/GLB ou contrôler le système.`,
      };
    }
    if (isArabic) {
      return {
        text: `أهلاً بك، أنا جارفيس في الخدمة. يمكنك تجربة: "switch to hand tracking" لتفعيل تتبع اليد، أو "show earth hologram" لعرض الكرة الأرضية، أو سؤالي عن ملفات المجلد وحالة النظام.`,
      };
    }

    const summary = this.storage.getProjectSummary();
    const localModels = scanLocalAiModels([cfg.ui.models_download_dir]);
    return {
      text: `Offline mode (${routingReason}). Active context: ${summary?.title || cfg.ui.active_file} (${localModels.length} local models on disk). No local inference server is running on localhost, so try a direct OS/tool command or start Bionic/LM Studio.`,
    };
  }

  async runTurn(
    conversationId: string,
    userPrompt: string,
    emit: (event: Record<string, unknown>) => void,
    confirmedToolCalls = false
  ) {
    this.clearAbort();
    const cfg = this.storage.getConfig();
    const effectiveConfirmed = Boolean(confirmedToolCalls);
    this.storage.addMessage(conversationId, "user", userPrompt);

    // 0.5 Handle Voice/Text Confirmation or Cancellation for Pending Close-App Action
    const pendingClose = this.pendingCloseActions.get(conversationId);
    if (pendingClose) {
      const voiceDecision = confirmedToolCalls ? "confirm" : matchVoiceConfirmDecision(userPrompt);
      if (voiceDecision === "confirm") {
        this.pendingCloseActions.delete(conversationId);
        const tcId = `cfm_${crypto.randomUUID().slice(0, 8)}`;
        emit({ type: "meta", tier_used: "tier_0_fast_path", model_used: "voice-confirmation" });
        emit({
          type: "tool_status",
          tool: { id: tcId, name: pendingClose.toolName, arguments: pendingClose.args, status: "running" },
        });
        const execRes = await this.tools.execute(pendingClose.toolName, pendingClose.args, {
          confirmed: true,
          externalTools: this.mcp.listTools(),
        });
        const rec: ToolExecutionRecord = {
          id: tcId,
          name: pendingClose.toolName,
          arguments: pendingClose.args,
          result: execRes.data,
          risk_tier: execRes.risk_tier,
          status: execRes.status === "ok" ? "done" : "blocked",
        };
        emit({ type: "tool_status", tool: rec });
        const reply = `Confirmed. Closed ${pendingClose.targetLabel}.`;
        emit({ type: "delta", text: reply });
        this.storage.addMessage(conversationId, "assistant", reply, "voice-confirmation", "tier_0_fast_path", [rec]);
        emit({ type: "done", tier_used: "tier_0_fast_path", model_used: "voice-confirmation" });
        return;
      }
      if (voiceDecision === "cancel") {
        this.pendingCloseActions.delete(conversationId);
        emit({ type: "meta", tier_used: "tier_0_fast_path", model_used: "voice-confirmation" });
        const reply = `Cancelled. Keeping ${pendingClose.targetLabel} open.`;
        emit({ type: "delta", text: reply });
        this.storage.addMessage(conversationId, "assistant", reply, "voice-confirmation", "tier_0_fast_path", []);
        emit({ type: "done", tier_used: "tier_0_fast_path", model_used: "voice-confirmation" });
        return;
      }
      this.pendingCloseActions.delete(conversationId);
    }

    // 1. Tier 0 Fast-Path
    const allowFastPath =
      cfg.providers.routing_mode !== "online_only" || cfg.providers.enable_fast_path_in_online_mode;
    if (allowFastPath) {
      const fp = matchFastPath(userPrompt);
      if (fp) {
        const tcId = `fp_${crypto.randomUUID().slice(0, 8)}`;
        emit({ type: "meta", tier_used: "tier_0_fast_path", model_used: "fast-path-regex" });
        emit({
          type: "tool_status",
          tool: { id: tcId, name: fp.tool_name, arguments: fp.arguments, status: "running" },
        });

        const execRes = await this.tools.execute(fp.tool_name, fp.arguments, {
          confirmed: effectiveConfirmed || Boolean(fp.ui_action),
          externalTools: this.mcp.listTools(),
        });
        if (fp.ui_action && execRes.status === "ok") {
          emit({
            type: "ui_action",
            action: fp.ui_action,
            ...(typeof fp.arguments?.query === "string" && fp.arguments.query
              ? { query: fp.arguments.query }
              : {}),
            ...(typeof fp.arguments?.tab === "string" && fp.arguments.tab
              ? { tab: fp.arguments.tab }
              : {}),
          });
        }
        if (fp.tool_name === "update_jarvis_settings" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        }
        if (fp.tool_name === "manage_3d_studio" && execRes.status === "ok" && execRes.data.scene) {
          emit({ type: "studio_3d_updated", scene: execRes.data.scene });
        }
        if (fp.tool_name === "social_auto_responder" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        }
        if (
          fp.tool_name === "download_artifact" &&
          execRes.status === "ok" &&
          execRes.data.kind === "browser_download" &&
          execRes.data.download_url
        ) {
          emit({
            type: "download_action",
            url: execRes.data.download_url,
            filename: execRes.data.filename,
            label: execRes.data.label,
          });
        }
        const record: ToolExecutionRecord = {
          id: tcId,
          name: fp.tool_name,
          arguments: fp.arguments,
          result: execRes.data,
          risk_tier: execRes.risk_tier,
          status:
            execRes.status === "ok"
              ? "done"
              : execRes.status === "confirmation_required"
              ? "awaiting_confirmation"
              : "blocked",
        };
        emit({ type: "tool_status", tool: record });

        let reply: string;
        if (execRes.status === "confirmation_required") {
          const targetLabel = String(
            execRes.data?.target || fp.arguments?.target || (fp.arguments?.action === "close_steam" ? "Steam" : "this app")
          );
          this.pendingCloseActions.set(conversationId, {
            toolName: fp.tool_name,
            args: fp.arguments,
            targetLabel,
            summaryTemplate: fp.summary_template,
          });
          reply = `Do you want me to close ${targetLabel}? Say yes or confirm to close it, or cancel to keep it open.`;
        } else {
          const dataObj = execRes.data || {};
          const conciseMsg =
            typeof dataObj.message === "string" && dataObj.message.trim()
              ? dataObj.message.trim()
              : typeof dataObj.reason === "string" && dataObj.reason.trim()
              ? dataObj.reason.trim()
              : "";
          const formattedResult = conciseMsg
            ? conciseMsg
            : JSON.stringify(dataObj, null, 2);
          reply = fp.summary_template.replace("{result}", formattedResult);
        }

        emit({ type: "delta", text: reply });
        this.storage.addMessage(conversationId, "assistant", reply, "fast-path-regex", "tier_0_fast_path", [record]);
        emit({ type: "done", tier_used: "tier_0_fast_path", model_used: "fast-path-regex" });
        return;
      }
    }

    // 1.25 Native Conversational Greetings & Direct Voice Check (instant 0ms response)
    const nativeGreeting = matchNativeGreeting(userPrompt, cfg.voice.tone_mode, cfg.ui.language);
    if (nativeGreeting) {
      emit({ type: "meta", tier_used: "tier_0_fast_path", model_used: "jarvis-native-voice" });
      emit({ type: "delta", text: nativeGreeting });
      this.storage.addMessage(conversationId, "assistant", nativeGreeting, "jarvis-native-voice", "tier_0_fast_path", []);
      emit({ type: "done", tier_used: "tier_0_fast_path", model_used: "jarvis-native-voice" });
      return;
    }

    // 1.5 Instant Hologram Intent Shortcut (runs BEFORE network/local endpoint probes for <10ms render)
    const holoMatch = isHologramPrompt(userPrompt);
    if (holoMatch.matched) {
      const tcId = `holo_${crypto.randomUUID().slice(0, 8)}`;
      const holoRes = await this.tools.execute(
        "generate_project_hologram",
        { subject: holoMatch.subject },
        { confirmed: true }
      );
      if (holoRes.status === "ok" && holoRes.data.blueprint) {
        const bp = holoRes.data.blueprint as { title: string; category: string; summary: string; parts: unknown[] };
        const rec: ToolExecutionRecord = {
          id: tcId,
          name: "generate_project_hologram",
          arguments: { subject: holoMatch.subject },
          result: { title: bp.title, category: bp.category, parts_count: bp.parts.length },
          risk_tier: "T0",
          status: "done",
        };
        const instantTier: InferenceTier = cfg.providers.routing_mode === "online_only" ? "tier_2_cloud" : "tier_0_fast_path";
        emit({
          type: "meta",
          tier_used: instantTier,
          model_used: "hologram-engine",
          routing_reason: "Instant Hologram Core",
        });
        emit({ type: "tool_status", tool: rec });
        emit({ type: "hologram", blueprint: bp });
        const reply = `Project hologram ${bp.title} (${bp.category}) rendered with ${bp.parts.length} separable 3D subsystems.\n\n${bp.summary}\n\nUse the Separate slider, click any 3D part, or spread your hand in Hand Tracking to separate and modify individual objects.`;
        emit({ type: "delta", text: reply });
        this.storage.addMessage(conversationId, "assistant", reply, "hologram-engine", instantTier, [rec]);
        emit({ type: "done", tier_used: instantTier, model_used: "hologram-engine", routing_reason: "Instant Hologram Core" });
        return;
      }
    }

    let status = await this.getProvidersStatus();
    if (
      !status.network_online &&
      !cfg.providers.simulate_offline &&
      cfg.providers.routing_mode !== "offline_only"
    ) {
      status = await this.getProvidersStatus(true);
    }
    const primaryLocal =
      cfg.providers.active_local_backend === "bionic" ? status.bionic : status.lm_studio;
    const secondaryLocal =
      cfg.providers.active_local_backend === "bionic" ? status.lm_studio : status.bionic;
    const activeLocal = primaryLocal.available ? primaryLocal : secondaryLocal;

    const history = this.storage.getMessages(conversationId, 16);
    const decision = selectInferenceTierWithReason({
      mode: cfg.providers.routing_mode,
      prompt: userPrompt,
      historyCount: history.length,
      hasAttachments: false,
      localAvailable: activeLocal.available,
      localSupportsVision: activeLocal.models.some((m) => m.supports_vision),
      cloudAvailable: status.cloud_gemini.configured,
      networkOnline: status.network_online,
    });
    const tier: InferenceTier = decision.tier;

    const systemPrompt = this.buildSystemPrompt(userPrompt);
    const allTools = this.getAllTools();
    const recordedTools: ToolExecutionRecord[] = [];
    let fullText = "";
    let activeModel = "";

    try {
      if (tier === "tier_1_local" && activeLocal.available) {
        activeModel =
          (cfg.providers.active_local_backend === "bionic"
            ? cfg.providers.bionic_model
            : cfg.providers.lm_studio_model) ||
          activeLocal.models[0]?.id ||
          "local-model";

        emit({ type: "meta", tier_used: "tier_1_local", model_used: activeModel, routing_reason: decision.reason });
        fullText = await this.runLocalTurn(
          conversationId,
          activeLocal.endpoint,
          activeModel,
          systemPrompt,
          history,
          allTools,
          emit,
          recordedTools,
          effectiveConfirmed
        );
      } else if (tier === "tier_2_cloud" && isValidCloudApiKey(process.env.GEMINI_API_KEY)) {
        const turnTools = allTools;
        const rawPreferred = cfg.providers.gemini_model || "gemini-3.5-flash-lite";
        const defaultFastFirst = "gemini-3.5-flash-lite";
        const preferredCloudModel =
          rawPreferred === "gemini-3.1-flash-lite" ? defaultFastFirst : rawPreferred;
        const secondaryCloudModel =
          preferredCloudModel === "gemini-3.5-flash-lite" ? "gemini-4-hydrogen" : "gemini-3.5-flash-lite";
        const orderedBase = [preferredCloudModel, secondaryCloudModel];

        const nowMs = Date.now();
        const availableFirst = orderedBase.filter((m) => (this.modelCooldownUntil.get(m) ?? 0) <= nowMs);
        const cooledDown = orderedBase.filter((m) => (this.modelCooldownUntil.get(m) ?? 0) > nowMs);
        const cloudCandidates = availableFirst.length ? [...availableFirst, ...cooledDown] : orderedBase;

        let lastCloudErr: unknown = null;
        let emittedAnyDelta = false;

        const trackedEmit = (ev: Record<string, unknown>) => {
          if (ev.type === "delta" && typeof ev.text === "string" && ev.text.length > 0) {
            emittedAnyDelta = true;
          }
          emit(ev);
        };

        for (let mIdx = 0; mIdx < cloudCandidates.length; mIdx++) {
          const candidateModel = cloudCandidates[mIdx];
          const maxAttempts = 1;
          const timeoutMs = candidateModel === "gemini-3.5-flash-lite" ? 10_500 : 12_500;

          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            if (this.activeAborts.has("global")) break;
            activeModel = candidateModel;
            emit({
              type: "meta",
              tier_used: "tier_2_cloud",
              model_used: activeModel,
              routing_reason:
                mIdx === 0
                  ? decision.reason
                  : `Auto-fallback to ${activeModel}`,
            });

            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(new Error(`Cloud inference timed out after ${timeoutMs / 1000}s`)), timeoutMs);
            try {
              fullText = await Promise.race([
                this.runGeminiTurn(
                  conversationId,
                  activeModel,
                  systemPrompt,
                  history,
                  turnTools,
                  trackedEmit,
                  recordedTools,
                  effectiveConfirmed,
                  ac.signal
                ),
                new Promise<string>((_, reject) => {
                  ac.signal.addEventListener("abort", () => {
                    reject(new Error(`Cloud inference timed out after ${timeoutMs / 1000}s`));
                  }, { once: true });
                }),
              ]);
              lastCloudErr = null;
              break;
            } catch (cloudErr) {
              lastCloudErr = cloudErr;
              if (isQuotaExhaustedError(cloudErr)) {
                this.modelCooldownUntil.set(activeModel, Date.now() + 10 * 60_000);
                break;
              }
              const errStr = cloudErr instanceof Error ? cloudErr.message : String(cloudErr);
              if (/(?:503|unavailable|high demand|overloaded)/i.test(errStr)) {
                this.modelCooldownUntil.set(activeModel, Date.now() + 60_000);
                if (mIdx + 1 < cloudCandidates.length && !emittedAnyDelta) {
                  break;
                }
              }
              if (emittedAnyDelta || !isTransientCloudError(cloudErr)) {
                break;
              }
              if (attempt + 1 < maxAttempts) {
                await new Promise((r) => setTimeout(r, 250));
              }
            } finally {
              clearTimeout(timer);
            }
          }

          if (!lastCloudErr || emittedAnyDelta) {
            break;
          }
          if (!isTransientCloudError(lastCloudErr) && !isQuotaExhaustedError(lastCloudErr)) {
            break;
          }
        }

        if (lastCloudErr && !fullText.trim()) {
          if (activeLocal.available) {
            activeModel =
              (cfg.providers.active_local_backend === "bionic"
                ? cfg.providers.bionic_model
                : cfg.providers.lm_studio_model) ||
              activeLocal.models[0]?.id ||
              "local-model";
            emit({
              type: "meta",
              tier_used: "tier_1_local",
              model_used: activeModel,
              routing_reason: "Local fallback while cloud is busy",
            });
            fullText = await this.runLocalTurn(
              conversationId,
              activeLocal.endpoint,
              activeModel,
              systemPrompt,
              history,
              allTools,
              emit,
              recordedTools,
              effectiveConfirmed
            );
          } else {
            throw lastCloudErr;
          }
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (tier === "tier_2_cloud" && isValidCloudApiKey(process.env.GEMINI_API_KEY)) {
        if (!fullText.trim()) {
          // Answer system/folder/telemetry questions directly even if cloud is busy
          if (/(folder|directory|files|3d|blend|glb|status|cpu|ram|mem|gpu|temp|health|system|battery)/i.test(userPrompt)) {
            const fb = await this.buildIntelligentOfflineReply(userPrompt, "Cloud busy — live host fallback");
            if (fb.toolRecord) {
              recordedTools.push(fb.toolRecord);
              emit({ type: "tool_status", tool: fb.toolRecord });
            }
            fullText = fb.text;
            activeModel = "jarvis-sovereign-copilot";
          } else {
            fullText = humanizeCloudError(errMsg);
            activeModel = "jarvis-cloud-recovery";
          }
          emit({ type: "delta", text: fullText });
        }
      } else if (!fullText.trim()) {
        const fb = await this.buildIntelligentOfflineReply(
          userPrompt,
          `Local engine notice (${errMsg})`
        );
        if (fb.toolRecord) {
          recordedTools.push(fb.toolRecord);
          emit({ type: "tool_status", tool: fb.toolRecord });
        }
        fullText = fb.text;
        activeModel = "jarvis-sovereign-copilot";
        emit({ type: "delta", text: fullText });
      }
    }

    // Only fall back when genuinely offline or no cloud/local backend responded
    if (!fullText.trim()) {
      if (tier === "tier_2_cloud" && isValidCloudApiKey(process.env.GEMINI_API_KEY)) {
        const emptyMsg = "I'm ready — could you repeat that once more?";
        fullText = emptyMsg;
        emit({ type: "delta", text: emptyMsg });
      } else {
        const fb = await this.buildIntelligentOfflineReply(userPrompt, decision.reason);
        if (fb.toolRecord) {
          recordedTools.push(fb.toolRecord);
          emit({ type: "tool_status", tool: fb.toolRecord });
        }
        fullText = fb.text;
        activeModel = activeModel || "jarvis-sovereign-copilot";
        emit({ type: "delta", text: fullText });
      }
    }

    const cleanedFinal = stripReasoningBlocks(fullText) || fullText.trim();
    this.storage.addMessage(conversationId, "assistant", cleanedFinal, activeModel, tier, recordedTools);
    emit({ type: "done", tier_used: tier, model_used: activeModel, routing_reason: decision.reason });
    setImmediate(() => {
      try {
        this.storage.autoExtractAndRemember(userPrompt, cleanedFinal, activeModel);
      } catch {
        // non-fatal background memory extraction
      }
    });
  }

  private async runLocalTurn(
    conversationId: string,
    endpoint: string,
    model: string,
    systemPrompt: string,
    history: ReturnType<JarvisStorage["getMessages"]>,
    tools: ToolDescriptor[],
    emit: (event: Record<string, unknown>) => void,
    recordedTools: ToolExecutionRecord[],
    confirmed: boolean
  ): Promise<string> {
    const messages: Array<Record<string, unknown>> = [
      { role: "system", content: systemPrompt },
      ...history
        .filter((h) => h.role === "user" || h.role === "assistant")
        .slice(-14)
        .map((h) => ({ role: h.role, content: h.content })),
    ];

    const openAiTools = tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));

    let accumulated = "";
    const doneCalls = new Map<string, Record<string, unknown>>();
    for (let iter = 0; iter < 4; iter++) {
      if (this.activeAborts.has("global")) break;
      const resp = await fetch(`${endpoint.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages,
          tools: openAiTools,
          tool_choice: "auto",
          stream: false,
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text();
        throw new Error(`Local LLM error (${resp.status}): ${errText}`);
      }
      const data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      const choiceMsg = data.choices?.[0]?.message;
      const textPart = choiceMsg?.content || "";
      if (textPart) {
        accumulated += (accumulated ? "\n" : "") + textPart;
        emit({ type: "delta", text: textPart });
      }

      const nativeCalls = (choiceMsg?.tool_calls || []).map((tc) => {
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
        } catch {
          parsedArgs = {};
        }
        return {
          id: tc.id || crypto.randomUUID().slice(0, 8),
          name: tc.function?.name || "",
          arguments: parsedArgs,
        };
      });
      const hermesCalls = nativeCalls.length === 0 ? extractHermesToolCalls(textPart).map((c) => ({
        id: crypto.randomUUID().slice(0, 8),
        ...c,
      })) : [];
      const calls = nativeCalls.length > 0 ? nativeCalls : hermesCalls;
      if (!calls.length) break;

      messages.push({ role: "assistant", content: textPart, tool_calls: choiceMsg?.tool_calls });
      for (const tc of calls) {
        const sig = toolCallSignature(tc.name, tc.arguments);
        const cachedData = doneCalls.get(sig);
        if (cachedData) {
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: JSON.stringify(cachedData),
          });
          continue;
        }
        emit({ type: "tool_status", tool: { id: tc.id, name: tc.name, arguments: tc.arguments, status: "running" } });
        const execRes = await this.tools.execute(tc.name, tc.arguments, {
          confirmed,
          externalTools: this.mcp.listTools(),
        });
        doneCalls.set(sig, execRes.data);
        const rec: ToolExecutionRecord = {
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
          result: execRes.data,
          risk_tier: execRes.risk_tier,
          status:
            execRes.status === "ok"
              ? "done"
              : execRes.status === "confirmation_required"
              ? "awaiting_confirmation"
              : "blocked",
        };
        recordedTools.push(rec);
        emit({ type: "tool_status", tool: rec });
        if (execRes.status === "confirmation_required") {
          const targetLabel = String(
            execRes.data?.target || tc.arguments?.target || (tc.arguments?.action === "close_steam" ? "Steam" : "this app")
          );
          this.pendingCloseActions.set(conversationId, {
            toolName: tc.name,
            args: tc.arguments,
            targetLabel,
            summaryTemplate: `Closed ${targetLabel}.`,
          });
        }
        if (tc.name === "generate_project_hologram" && execRes.status === "ok" && execRes.data.blueprint) {
          emit({ type: "hologram", blueprint: execRes.data.blueprint });
        } else if (tc.name === "ui_mode_switch" && execRes.status === "ok") {
          const targetMap: Record<string, string> = {
            globe: "open_globe_hologram",
            hand_tracking: "switch_to_hand_tracking",
            core: "close_hand_tracking",
            studio_3d: "open_3d_studio",
            os_assistant: "open_os_assistant",
            settings: "open_settings",
            mute_mic: "mute_mic",
            unmute_mic: "unmute_mic",
          };
          const mapped = targetMap[String(tc.arguments.target || "")];
          if (mapped) {
            emit({
              type: "ui_action",
              action: mapped,
              ...(typeof tc.arguments.tab === "string" && tc.arguments.tab ? { tab: tc.arguments.tab } : {}),
            });
          }
        } else if (tc.name === "update_jarvis_settings" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        } else if (tc.name === "social_auto_responder" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        } else if (tc.name === "manage_3d_studio" && execRes.status === "ok" && execRes.data.scene) {
          emit({ type: "studio_3d_updated", scene: execRes.data.scene, ui_action: "open_3d_studio" });
        } else if (
          tc.name === "download_artifact" &&
          execRes.status === "ok" &&
          execRes.data.kind === "browser_download" &&
          execRes.data.download_url
        ) {
          emit({
            type: "download_action",
            url: execRes.data.download_url,
            filename: execRes.data.filename,
            label: execRes.data.label,
          });
        }
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.name,
          content: JSON.stringify(execRes.data),
        });
      }
    }
    return accumulated;
  }

  private async runGeminiTurn(
    conversationId: string,
    model: string,
    systemPrompt: string,
    history: ReturnType<JarvisStorage["getMessages"]>,
    tools: ToolDescriptor[],
    emit: (event: Record<string, unknown>) => void,
    recordedTools: ToolExecutionRecord[],
    confirmed: boolean,
    abortSignal?: AbortSignal
  ): Promise<string> {
    const ai = this.getGeminiClient();
    if (!ai) {
      throw new Error("GEMINI_API_KEY is missing.");
    }

    const declarations: FunctionDeclaration[] = tools.length
      ? (() => {
          const declKey = tools.map((t) => t.name).join(",");
          if (declKey !== this.cachedDeclKey || !this.cachedDecls.length) {
            this.cachedDecls = tools.map((t) => ({
              name: t.name,
              description: t.description.slice(0, 180),
              parametersJsonSchema: sanitizeJsonSchemaForGemini(t.parameters),
            }));
            this.cachedDeclKey = declKey;
          }
          return this.cachedDecls;
        })()
      : [];

    const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> =
      buildGeminiConversationContents(history, 10);
    const lastUserText =
      String(history.filter((h) => h.role === "user").slice(-1)[0]?.content || "");
    const needsDeeperThinking =
      /\b(architect|algorithm|prove|derive|analyze codebase|multi-step|write full)\b/i.test(
        lastUserText
      );

    let accumulated = "";
    const doneCalls = new Map<string, Record<string, unknown>>();
    for (let iter = 0; iter < 6; iter++) {
      if (this.activeAborts.has("global") || abortSignal?.aborted) break;

      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: systemPrompt,
          ...(abortSignal ? { abortSignal } : {}),
          ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}),
          ...(model.startsWith("gemini-4-") || model === "gemini-3.5-flash-lite" || model.startsWith("gemini-3")
            ? {
                thinkingConfig: {
                  thinkingLevel: needsDeeperThinking ? ThinkingLevel.LOW : ThinkingLevel.MINIMAL,
                },
              }
            : {}),
        },
      });

      const functionCalls: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> = [];
      const rawModelParts: Array<Record<string, unknown>> = [];
      let iterText = "";
      for await (const chunk of stream) {
        if (this.activeAborts.has("global")) break;
        const candParts = chunk.candidates?.[0]?.content?.parts as Array<Record<string, unknown>> | undefined;
        if (candParts?.length) {
          for (const part of candParts) {
            if (part && (typeof part.text === "string" ? part.text.length > 0 : true)) {
              rawModelParts.push(part);
            }
          }
        }
        if (chunk.text) {
          iterText += chunk.text;
          accumulated += chunk.text;
          emit({ type: "delta", text: chunk.text });
        }
        if (chunk.functionCalls?.length) {
          for (const fc of chunk.functionCalls) {
            functionCalls.push({
              id: fc.id,
              name: fc.name,
              args: (fc.args as Record<string, unknown>) || {},
            });
          }
        }
      }

      if (!functionCalls.length || this.activeAborts.has("global")) break;

      const modelParts: Array<Record<string, unknown>> =
        rawModelParts.length > 0
          ? rawModelParts
          : [
              ...(iterText ? [{ text: iterText }] : []),
              ...functionCalls.map((fc) => ({
                functionCall: { ...(fc.id ? { id: fc.id } : {}), name: fc.name, args: fc.args },
              })),
            ];
      contents.push({ role: "model", parts: modelParts });

      const responseParts: Array<Record<string, unknown>> = [];
      for (const fc of functionCalls) {
        const callName = fc.name || "";
        const callArgs = fc.args || {};
        const callId = fc.id || crypto.randomUUID().slice(0, 8);
        const sig = toolCallSignature(callName, callArgs);
        const cachedData = doneCalls.get(sig);
        if (cachedData) {
          responseParts.push({
            functionResponse: {
              name: callName,
              response: cachedData,
            },
          });
          continue;
        }
        emit({
          type: "tool_status",
          tool: { id: callId, name: callName, arguments: callArgs, status: "running" },
        });
        const execRes = await this.tools.execute(callName, callArgs, {
          confirmed,
          externalTools: this.mcp.listTools(),
        });
        doneCalls.set(sig, execRes.data);
        const rec: ToolExecutionRecord = {
          id: callId,
          name: callName,
          arguments: callArgs,
          result: execRes.data,
          risk_tier: execRes.risk_tier,
          status:
            execRes.status === "ok"
              ? "done"
              : execRes.status === "confirmation_required"
              ? "awaiting_confirmation"
              : "blocked",
        };
        recordedTools.push(rec);
        emit({ type: "tool_status", tool: rec });
        if (execRes.status === "confirmation_required") {
          const targetLabel = String(
            execRes.data?.target || callArgs?.target || (callArgs?.action === "close_steam" ? "Steam" : "this app")
          );
          this.pendingCloseActions.set(conversationId, {
            toolName: callName,
            args: callArgs,
            targetLabel,
            summaryTemplate: `Closed ${targetLabel}.`,
          });
        }
        if (callName === "generate_project_hologram" && execRes.status === "ok" && execRes.data.blueprint) {
          emit({ type: "hologram", blueprint: execRes.data.blueprint });
        } else if (callName === "ui_mode_switch" && execRes.status === "ok") {
          const targetMap: Record<string, string> = {
            globe: "open_globe_hologram",
            hand_tracking: "switch_to_hand_tracking",
            core: "close_hand_tracking",
            studio_3d: "open_3d_studio",
            os_assistant: "open_os_assistant",
            settings: "open_settings",
            mute_mic: "mute_mic",
            unmute_mic: "unmute_mic",
          };
          const mapped = targetMap[String(callArgs.target || "")];
          if (mapped) {
            emit({
              type: "ui_action",
              action: mapped,
              ...(typeof callArgs.tab === "string" && callArgs.tab ? { tab: callArgs.tab } : {}),
            });
          }
        } else if (callName === "update_jarvis_settings" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        } else if (callName === "manage_3d_studio" && execRes.status === "ok" && execRes.data.scene) {
          emit({ type: "studio_3d_updated", scene: execRes.data.scene });
        } else if (callName === "social_auto_responder" && execRes.status === "ok" && execRes.data.config) {
          emit({ type: "config_updated", config: execRes.data.config });
        } else if (
          callName === "download_artifact" &&
          execRes.status === "ok" &&
          execRes.data.kind === "browser_download" &&
          execRes.data.download_url
        ) {
          emit({
            type: "download_action",
            url: execRes.data.download_url,
            filename: execRes.data.filename,
            label: execRes.data.label,
          });
        }

        responseParts.push({
          functionResponse: {
            name: callName,
            response: execRes.data,
          },
        });
      }
      contents.push({ role: "user", parts: responseParts });
    }

    return accumulated;
  }
}
