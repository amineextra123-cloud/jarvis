import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ChatMessageRecord,
  ConversationSummary,
  HologramBlueprint,
  InstalledPluginRecord,
  JarvisConfig,
  McpServerConfig,
  MemoryItem,
  ProjectSummarySnapshot,
  SocialMessageRecord,
  SocialPlatformId,
  SocialResponderConfig,
} from "../src/types/jarvis.ts";

function resolveWritableDataDir(): string {
  const explicit = String(process.env.JARVIS_DATA_DIR || "").trim();
  if (explicit) {
    fs.mkdirSync(explicit, { recursive: true });
    return path.resolve(explicit);
  }
  const localDir = path.resolve(process.cwd(), ".jarvis-data");
  try {
    fs.mkdirSync(localDir, { recursive: true });
    fs.accessSync(localDir, fs.constants.W_OK);
    return localDir;
  } catch {
    const xdgData = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    const fallbackDir = path.join(xdgData, "jarvis-mark-lvi");
    fs.mkdirSync(fallbackDir, { recursive: true });
    return fallbackDir;
  }
}

export const DATA_DIR = resolveWritableDataDir();
export const MODELS_DIR = path.join(DATA_DIR, "models");
export const PLUGINS_DIR = path.join(DATA_DIR, "plugins");
export const SANDBOX_DIR = path.join(DATA_DIR, "sandbox");
export const SHORTCUTS_DIR = path.join(DATA_DIR, "shortcuts");
export const BACKUPS_DIR = path.join(DATA_DIR, "backups");
export const CONFIG_PATH = path.join(DATA_DIR, "config.json");
export const MCP_CONFIG_PATH = path.join(DATA_DIR, "mcp_servers.json");
export const VAULT_KEY_PATH = path.join(DATA_DIR, ".vault.key");
export const DB_PATH = path.join(DATA_DIR, "jarvis.db");

export const DEFAULT_CONFIG: JarvisConfig = {
  providers: {
    routing_mode: "hybrid_auto",
    active_local_backend: "bionic",
    bionic_base_url: "http://127.0.0.1:8080/v1",
    bionic_model: "",
    lm_studio_base_url: "http://127.0.0.1:1234/v1",
    lm_studio_model: "",
    gemini_model: "gemini-3.5-flash-lite",
    preferred_cloud_provider: "gemini",
    active_local_model: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    temperature: 0.4,
    max_tokens: 4096,
    context_window: 16384,
    enable_fast_path_in_online_mode: true,
    simulate_offline: false,
    allow_ai_self_modify: true,
  },
  voice: {
    enabled: true,
    always_on_mic: true,
    mic_muted: false,
    user_voice_waves_enabled: true,
    orb_speech_effect: "waves",
    input_device_id: "",
    noise_suppression: true,
    echo_cancellation: true,
    auto_gain: true,
    highpass_hz: 80,
    noise_gate_threshold: 0.01,
    voice_isolation_preset: "balanced",
    voice_changer_preset: "normal",
    fast_whispering_enabled: false,
    tts_output_enabled: true,
    wake_words: ["hey_jarvis", "wake_up_jarvis"],
    wake_word_threshold: 0.55,
    vad_threshold: 0.5,
    silence_duration_ms: 2000,
    whisper_model: "base.en",
    piper_voice_model: "jarvis_british_male",
    tts_speed: 1.0,
    tts_pitch: 1.0,
    barge_in_enabled: true,
    verbosity: 5,
    tone_mode: "formal",
  },
  vision: {
    enabled: false,
    tracking_mode: "hands",
    camera_index: 0,
    target_fps: 30,
    min_detection_confidence: 0.65,
    cursor_smoothing: 0.35,
    one_euro_min_cutoff: 1.2,
    one_euro_beta: 0.04,
    invert_x: false,
    invert_y: false,
    deadzone: 0.06,
    hologram_control_enabled: true,
    gesture_bindings: {
      index_point: "hologram_rotate",
      pinch: "hologram_select_part",
      two_finger_pinch: "hologram_zoom",
      two_hand_spread: "hologram_explode",
      open_palm: "hologram_reset",
      fist: "hologram_collapse",
      swipe_left: "workspace_prev",
      swipe_right: "workspace_next",
      victory_peace: "media_play_pause",
      thumbs_up: "voice_toggle",
    },
    custom_gestures: [
      {
        id: "g-spread",
        gesture: "two_hand_spread",
        label: "Two-Hand / Open Spread",
        enabled: true,
        handedness: "any",
        category: "hologram",
        action: "hologram_explode",
        sensitivity: 0.75,
        cooldown_ms: 150,
      },
      {
        id: "g-pinch",
        gesture: "pinch",
        label: "Thumb-Index Pinch",
        enabled: true,
        handedness: "right",
        category: "hologram",
        action: "hologram_select_part",
        sensitivity: 0.8,
        cooldown_ms: 450,
      },
      {
        id: "g-point",
        gesture: "index_point",
        label: "Index Orbit / Pointer",
        enabled: true,
        handedness: "any",
        category: "hologram",
        action: "hologram_rotate",
        sensitivity: 0.7,
        cooldown_ms: 120,
      },
      {
        id: "g-two-pinch",
        gesture: "two_finger_pinch",
        label: "Two-Finger Depth Pinch",
        enabled: true,
        handedness: "any",
        category: "hologram",
        action: "hologram_zoom",
        sensitivity: 0.7,
        cooldown_ms: 150,
      },
      {
        id: "g-fist",
        gesture: "fist",
        label: "Closed Fist Hold",
        enabled: true,
        handedness: "any",
        category: "hologram",
        action: "hologram_collapse",
        sensitivity: 0.75,
        cooldown_ms: 500,
      },
      {
        id: "g-palm",
        gesture: "open_palm",
        label: "Open Palm Reset",
        enabled: true,
        handedness: "any",
        category: "hologram",
        action: "hologram_reset",
        sensitivity: 0.7,
        cooldown_ms: 600,
      },
      {
        id: "g-swipe-l",
        gesture: "swipe_left",
        label: "Swipe Left",
        enabled: true,
        handedness: "any",
        category: "system",
        action: "workspace_prev",
        sensitivity: 0.65,
        cooldown_ms: 700,
      },
      {
        id: "g-swipe-r",
        gesture: "swipe_right",
        label: "Swipe Right",
        enabled: true,
        handedness: "any",
        category: "system",
        action: "workspace_next",
        sensitivity: 0.65,
        cooldown_ms: 700,
      },
      {
        id: "g-peace",
        gesture: "victory_peace",
        label: "Victory / Two Fingers",
        enabled: true,
        handedness: "any",
        category: "system",
        action: "media_play_pause",
        sensitivity: 0.7,
        cooldown_ms: 800,
      },
      {
        id: "g-thumbs",
        gesture: "thumbs_up",
        label: "Thumbs Up Macro",
        enabled: true,
        handedness: "any",
        category: "macro",
        action: "run_macro",
        macro_prompt: "Scan and summarize the active project",
        sensitivity: 0.75,
        cooldown_ms: 1500,
      },
    ],
  },
  security: {
    kill_switch_shortcut: "ctrl+alt+backspace",
    global_wake_shortcut: "ctrl+shift+space",
    category_policies: {
      telemetry: "always_allow",
      network_radar: "always_allow",
      apps_shortcuts: "ask",
      shell: "ask",
      input_automation: "ask",
      screen_capture: "always_allow",
      clipboard: "always_allow",
      camera_vision: "ask",
      filesystem_read: "always_allow",
      filesystem_write: "ask",
      maps_geo: "always_allow",
      media_audio: "always_allow",
      mcp_plugin: "ask",
    },
    tool_overrides: {},
  },
  sentinel: {
    enabled: true,
    poll_interval_sec: 20,
    cpu_temp_warn_c: 85,
    gpu_temp_warn_c: 85,
    battery_low_pct: 15,
    notify_battery_full: true,
    alert_unknown_lan_devices: true,
  },
  cloud_sync: {
    enabled: false,
    encrypt_before_upload: false,
    auto_sync_interval_min: 15,
    sync_on_exit: true,
    drive_folder_name: "JARVIS_Conversations",
    last_sync_iso: "",
  },
  ui: {
    theme_id: "pure_black_and_white",
    accent_color: "#FFFFFF",
    window_opacity: 0.98,
    glassmorphism: true,
    layout_preset: "mark_lvi",
    language: "en",
    connected_folder: ".",
    show_left_panel: true,
    show_right_panel: true,
    core_only_fullscreen: false,
    show_matrix_rain: true,
    sphere_density: 3,
    glow_intensity: 0.95,
    orb_style: "green",
    execution_review_mode: "no_review",
    auto_start: true,
    morning_brief: true,
    models_download_dir: MODELS_DIR,
    project_summary_auto_scan: true,
    project_summary_interval_sec: 120,
    active_file: "package.json",
    floating_orb_enabled: true,
    floating_orb_position: "bottom-right",
    floating_orb_x: 92,
    floating_orb_y: 82,
    floating_orb_size: 52,
    minimize_to_tray_on_close: true,
    github_repo_url: "",
    license: "MIT",
    device_edition: "auto",
  },
  social_responder: {
    global_enabled: true,
    use_ai_smart_reply: true,
    use_live_memory: true,
    auto_learn_from_messages: true,
    signature: "— Sent via JARVIS Auto-Responder",
    channels: {
      whatsapp: {
        enabled: true,
        auto_reply: true,
        rule: "Reply naturally using JARVIS live memory and mention availability clearly.",
        tone_override: "friendly",
        connected: false,
        account_handle: "",
        auth_method: "cloud_api",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      discord: {
        enabled: true,
        auto_reply: true,
        rule: "Respond concisely to DMs & mentions with technical accuracy.",
        tone_override: "default",
        connected: false,
        account_handle: "",
        auth_method: "bot_token",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      telegram: {
        enabled: true,
        auto_reply: true,
        rule: "Acknowledge fast and summarize urgent items.",
        tone_override: "brief",
        connected: false,
        account_handle: "",
        auth_method: "bot_token",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      instagram: {
        enabled: true,
        auto_reply: true,
        rule: "Warm casual reply; defer scheduling questions politely.",
        tone_override: "friendly",
        connected: false,
        account_handle: "",
        auth_method: "cloud_api",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      messenger: {
        enabled: true,
        auto_reply: true,
        rule: "Reply helpfully and remember contact details.",
        tone_override: "friendly",
        connected: false,
        account_handle: "",
        auth_method: "cloud_api",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      x: {
        enabled: false,
        auto_reply: false,
        rule: "Professional concise DM acknowledgement.",
        tone_override: "professional",
        connected: false,
        account_handle: "",
        auth_method: "webhook",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      slack: {
        enabled: true,
        auto_reply: true,
        rule: "Workspace status update & blocker triage.",
        tone_override: "professional",
        connected: false,
        account_handle: "",
        auth_method: "webhook",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
      sms: {
        enabled: true,
        auto_reply: true,
        rule: "Short direct SMS auto-reply.",
        tone_override: "brief",
        connected: false,
        account_handle: "",
        auth_method: "bridge",
        credential_configured: false,
        connected_handle: "Not Connected",
      },
    },
  },
};

function ensureDirectories() {
  for (const dir of [DATA_DIR, MODELS_DIR, PLUGINS_DIR, SANDBOX_DIR, SHORTCUTS_DIR, BACKUPS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function getOrCreateVaultKey(): Buffer {
  ensureDirectories();
  if (fs.existsSync(VAULT_KEY_PATH)) {
    const hex = fs.readFileSync(VAULT_KEY_PATH, "utf8").trim();
    const buf = Buffer.from(hex, "hex");
    if (buf.length === 32) return buf;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(VAULT_KEY_PATH, key.toString("hex"), { mode: 0o600 });
  return key;
}

export function encryptVaultBlob(plaintext: string): string {
  const key = getOrCreateVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    v: 1,
    alg: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    data: encrypted.toString("base64"),
  });
}

export function decryptVaultBlob(envelopeStr: string): string {
  const key = getOrCreateVaultKey();
  const env = JSON.parse(envelopeStr) as { iv: string; tag: string; data: string };
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(env.iv, "base64"));
  decipher.setAuthTag(Buffer.from(env.tag, "base64"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(env.data, "base64")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function deepMergeConfig(base: JarvisConfig, patch: Record<string, unknown>): JarvisConfig {
  const clone = structuredClone(base) as unknown as Record<string, Record<string, unknown>>;
  for (const [section, value] of Object.entries(patch)) {
    if (section in clone && value && typeof value === "object" && !Array.isArray(value)) {
      if (section === "social_responder") {
        const prevSocial = (clone.social_responder || {}) as Record<string, unknown>;
        const nextSocial = value as Record<string, unknown>;
        const prevChannels = (prevSocial.channels || {}) as Record<string, Record<string, unknown>>;
        const nextChannels = (nextSocial.channels || {}) as Record<string, Record<string, unknown>>;
        const mergedChannels: Record<string, Record<string, unknown>> = { ...prevChannels };
        for (const [plat, chVal] of Object.entries(nextChannels)) {
          if (chVal && typeof chVal === "object") {
            mergedChannels[plat] = { ...(prevChannels[plat] || {}), ...chVal };
          }
        }
        clone.social_responder = {
          ...prevSocial,
          ...nextSocial,
          channels: mergedChannels,
        };
      } else {
        clone[section] = { ...clone[section], ...(value as Record<string, unknown>) };
      }
    }
  }
  return clone as unknown as JarvisConfig;
}

export class JarvisStorage {
  private db: DatabaseSync;
  private config: JarvisConfig;

  constructor() {
    ensureDirectories();
    this.db = new DatabaseSync(DB_PATH);
    this.initSchema();
    this.config = this.loadOrInitConfig();
    this.seedDefaultsIfEmpty();
  }

  private initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        model_used TEXT NOT NULL DEFAULT '',
        tier_used TEXT NOT NULL DEFAULT '',
        tool_calls_json TEXT NOT NULL DEFAULT '[]',
        timestamp TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        category TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        importance INTEGER NOT NULL DEFAULT 5,
        source TEXT NOT NULL DEFAULT 'user',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        access_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS project_summaries (
        context_key TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        active_file TEXT NOT NULL DEFAULT '',
        conversation_id TEXT NOT NULL DEFAULT '',
        summary_text TEXT NOT NULL,
        highlights_json TEXT NOT NULL DEFAULT '[]',
        source_hash TEXT NOT NULL DEFAULT '',
        model_used TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS clipboard_history (
        id TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        content_type TEXT NOT NULL DEFAULT 'text',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS known_devices (
        mac_address TEXT PRIMARY KEY,
        ip_address TEXT NOT NULL,
        hostname TEXT NOT NULL DEFAULT '',
        vendor TEXT NOT NULL DEFAULT '',
        trusted INTEGER NOT NULL DEFAULT 0,
        first_seen TEXT NOT NULL,
        last_seen TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS holograms (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category TEXT NOT NULL,
        blueprint_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT '1.0.0',
        description TEXT NOT NULL DEFAULT '',
        source_type TEXT NOT NULL DEFAULT 'claude_plugin',
        enabled INTEGER NOT NULL DEFAULT 1,
        skills_count INTEGER NOT NULL DEFAULT 0,
        commands_count INTEGER NOT NULL DEFAULT 0,
        mcp_servers_json TEXT NOT NULL DEFAULT '[]',
        files_json TEXT NOT NULL DEFAULT '[]',
        prompt_instructions TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS social_messages (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        sender TEXT NOT NULL,
        sender_handle TEXT NOT NULL DEFAULT '',
        conversation_hint TEXT NOT NULL DEFAULT '',
        incoming_text TEXT NOT NULL,
        reply_text TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'auto_replied',
        memory_learned TEXT NOT NULL DEFAULT '',
        model_used TEXT NOT NULL DEFAULT '',
        timestamp TEXT NOT NULL
      );
    `);
  }

  private loadOrInitConfig(): JarvisConfig {
    if (fs.existsSync(CONFIG_PATH)) {
      try {
        const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")) as Record<string, unknown>;
        const merged = deepMergeConfig(DEFAULT_CONFIG, raw);
        const rawVoice = (raw.voice || {}) as Record<string, unknown>;
        const rawUi = (raw.ui || {}) as Record<string, unknown>;
        let changed = false;
        if (!rawVoice.pipeline_v2_migrated) {
          merged.voice.fast_whispering_enabled = false;
          merged.voice.noise_gate_threshold = 0.01;
          merged.voice.highpass_hz = 80;
          merged.voice.mic_muted = false;
          merged.voice.silence_duration_ms = 900;
          merged.voice.tts_speed = 1.0;
          (merged.voice as Record<string, unknown>).pipeline_v2_migrated = true;
          (merged.voice as Record<string, unknown>).pipeline_v3_migrated = true;
          (merged.voice as Record<string, unknown>).pipeline_v4_migrated = true;
          changed = true;
        } else if (!rawVoice.pipeline_v4_migrated) {
          if ((merged.voice.silence_duration_ms ?? 420) < 750) {
            merged.voice.silence_duration_ms = 900;
          }
          (merged.voice as Record<string, unknown>).pipeline_v3_migrated = true;
          (merged.voice as Record<string, unknown>).pipeline_v4_migrated = true;
          changed = true;
        }
        if (!rawVoice.send_delay_v5_migrated) {
          if ((merged.voice.silence_duration_ms ?? 900) <= 1000) {
            merged.voice.silence_duration_ms = 2000;
          }
          (merged.voice as Record<string, unknown>).send_delay_v5_migrated = true;
          changed = true;
        }
        if (!rawUi.confirm_policy_v2_migrated) {
          merged.ui.execution_review_mode = "no_review";
          (merged.ui as Record<string, unknown>).confirm_policy_v2_migrated = true;
          changed = true;
        }
        if (!rawUi.theme_bw_default_v1_migrated) {
          merged.ui.theme_id = "pure_black_and_white";
          merged.ui.accent_color = "#FFFFFF";
          (merged.ui as Record<string, unknown>).theme_bw_default_v1_migrated = true;
          changed = true;
        }
        if (!rawVoice.voice_roster_v1_migrated) {
          if (!merged.voice.piper_voice_model || merged.voice.piper_voice_model === "en_US-lessac-medium") {
            merged.voice.piper_voice_model = "jarvis_british_male";
          }
          (merged.voice as Record<string, unknown>).voice_roster_v1_migrated = true;
          changed = true;
        }
        if (changed) {
          this.saveConfig(merged);
        }
        return merged;
      } catch {
        // Fallback to default config
      }
    }
    const cfg = structuredClone(DEFAULT_CONFIG);
    (cfg.voice as Record<string, unknown>).pipeline_v2_migrated = true;
    (cfg.voice as Record<string, unknown>).pipeline_v3_migrated = true;
    (cfg.voice as Record<string, unknown>).pipeline_v4_migrated = true;
    (cfg.voice as Record<string, unknown>).voice_roster_v1_migrated = true;
    (cfg.ui as Record<string, unknown>).confirm_policy_v2_migrated = true;
    (cfg.ui as Record<string, unknown>).theme_bw_default_v1_migrated = true;
    this.saveConfig(cfg);
    return cfg;
  }

  private seedDefaultsIfEmpty() {
    const convCount = this.db.prepare("SELECT COUNT(*) as c FROM conversations").get() as { c: number };
    if (convCount.c === 0) {
      const now = new Date().toISOString();
      const id = "default-session";
      this.db
        .prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
        .run(id, "Command Session", now, now);
      this.db
        .prepare(
          "INSERT INTO messages (id, conversation_id, role, content, model_used, tier_used, tool_calls_json, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        )
        .run(
          crypto.randomUUID(),
          id,
          "assistant",
          "JARVIS Command Center initialized. Tier 0 Fast-Path, local OpenAI-compatible inference endpoints, and Gemini 4 Hydrogen cloud routing are ready.",
          "system",
          "tier_0_fast_path",
          "[]",
          now
        );
    }

    const memCount = this.db.prepare("SELECT COUNT(*) as c FROM memories").get() as { c: number };
    if (memCount.c === 0) {
      this.remember("system", "primary_workspace", process.cwd(), 8, "bootstrap");
      this.remember("preferences", "default_routing", "hybrid_auto (offline-first with cloud escalation)", 7, "bootstrap");
    }

    if (!fs.existsSync(MCP_CONFIG_PATH)) {
      const initialMcp: { mcpServers: Record<string, Omit<McpServerConfig, "id" | "name">> } = {
        mcpServers: {
          filesystem: {
            transport: "stdio",
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", process.cwd()],
            enabled: false,
          },
          fetch: {
            transport: "stdio",
            command: "uvx",
            args: ["mcp-server-fetch"],
            enabled: false,
          },
        },
      };
      fs.writeFileSync(MCP_CONFIG_PATH, JSON.stringify(initialMcp, null, 2), "utf8");
    }
  }

  getConfig(): JarvisConfig {
    return structuredClone(this.config);
  }

  saveConfig(next: JarvisConfig): JarvisConfig {
    const merged = deepMergeConfig(DEFAULT_CONFIG, next as unknown as Record<string, unknown>);
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(merged, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, CONFIG_PATH);
    this.config = merged;
    return this.getConfig();
  }

  updateConfig(patch: Record<string, unknown>): JarvisConfig {
    const merged = deepMergeConfig(this.config, patch);
    return this.saveConfig(merged);
  }

  listConversations(): ConversationSummary[] {
    return this.db
      .prepare("SELECT id, title, created_at, updated_at FROM conversations ORDER BY updated_at DESC LIMIT 50")
      .all() as unknown as ConversationSummary[];
  }

  createConversation(title = "New Session", id: string = crypto.randomUUID()): ConversationSummary {
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT OR IGNORE INTO conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(id, title, now, now);
    return { id, title, created_at: now, updated_at: now };
  }

  getMessages(conversationId: string, limit = 100): ChatMessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, conversation_id, role, content, model_used, tier_used, tool_calls_json, timestamp
         FROM messages
         WHERE conversation_id = ?
         ORDER BY timestamp DESC, rowid DESC
         LIMIT ?`
      )
      .all(conversationId, limit) as Array<Record<string, unknown>>;

    return rows.reverse().map((r) => ({
      id: String(r.id),
      conversation_id: String(r.conversation_id),
      role: String(r.role) as "user" | "assistant" | "system",
      content: String(r.content),
      model_used: String(r.model_used || ""),
      tier_used: String(r.tier_used || ""),
      tool_calls: JSON.parse(String(r.tool_calls_json || "[]")),
      timestamp: String(r.timestamp),
    }));
  }

  addMessage(
    conversationId: string,
    role: "user" | "assistant" | "system",
    content: string,
    modelUsed = "",
    tierUsed = "",
    toolCalls: unknown[] = []
  ): ChatMessageRecord {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.createConversation("Command Session", conversationId);
    this.db
      .prepare(
        "INSERT INTO messages (id, conversation_id, role, content, model_used, tier_used, tool_calls_json, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(id, conversationId, role, content, modelUsed, tierUsed, JSON.stringify(toolCalls), now);
    this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(now, conversationId);
    return {
      id,
      conversation_id: conversationId,
      role,
      content,
      model_used: modelUsed,
      tier_used: tierUsed,
      tool_calls: toolCalls as ChatMessageRecord["tool_calls"],
      timestamp: now,
    };
  }

  remember(category: string, key: string, value: string, importance = 5, source = "user"): MemoryItem {
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT id, created_at, access_count FROM memories WHERE category = ? AND key = ?")
      .get(category, key) as { id: string; created_at: string; access_count: number } | undefined;

    if (existing) {
      this.db
        .prepare("UPDATE memories SET value = ?, importance = ?, source = ?, updated_at = ? WHERE id = ?")
        .run(value, importance, source, now, existing.id);
      return {
        id: existing.id,
        category,
        key,
        value,
        importance,
        source,
        created_at: existing.created_at,
        updated_at: now,
        access_count: existing.access_count,
      };
    }

    const id = crypto.randomUUID();
    this.db
      .prepare(
        "INSERT INTO memories (id, category, key, value, importance, source, created_at, updated_at, access_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)"
      )
      .run(id, category, key, value, importance, source, now, now);
    return {
      id,
      category,
      key,
      value,
      importance,
      source,
      created_at: now,
      updated_at: now,
      access_count: 0,
    };
  }

  forgetMemory(id: string) {
    this.db.prepare("DELETE FROM memories WHERE id = ?").run(id);
  }

  listMemories(query = "", limit = 100): MemoryItem[] {
    const rows = this.db
      .prepare("SELECT * FROM memories ORDER BY importance DESC, updated_at DESC LIMIT ?")
      .all(limit) as unknown as MemoryItem[];
    if (!query.trim()) return rows;
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return rows.filter((m) => {
      const hay = `${m.category} ${m.key} ${m.value}`.toLowerCase();
      return terms.some((t) => hay.includes(t));
    });
  }

  recallMemories(query: string, topK = 5): MemoryItem[] {
    const all = this.listMemories("", 200);
    const terms = query
      .toLowerCase()
      .replace(/[^a-z0-9_\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1);
    if (!terms.length) return all.slice(0, topK);

    const scored = all
      .map((item) => {
        const hay = `${item.category} ${item.key} ${item.value}`.toLowerCase();
        const hits = terms.reduce((acc, t) => acc + (hay.includes(t) ? 1 : 0), 0);
        return { item, score: hits + item.importance * 0.05 };
      })
      .filter((x) => x.score > 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);

    for (const entry of scored) {
      this.db.prepare("UPDATE memories SET access_count = access_count + 1 WHERE id = ?").run(entry.item.id);
    }
    return scored.map((s) => s.item);
  }

  autoExtractAndRemember(userPrompt: string, assistantReply: string, modelUsed = ""): MemoryItem[] {
    const saved: MemoryItem[] = [];
    const prompt = userPrompt.trim();
    if (!prompt || prompt.length < 6) return saved;

    // Explicit user preference / identity statements
    const nameMatch = prompt.match(/\b(?:my name is|call me|i am)\s+([A-Z][a-zA-Z0-9_-]{1,28})\b/i);
    if (nameMatch?.[1]) {
      saved.push(this.remember("profile", "user_name", nameMatch[1], 9, "auto_memory"));
    }

    const prefMatch = prompt.match(/\b(?:i prefer|always use|remember that|don't forget|never use)\s+(.{4,140})/i);
    if (prefMatch?.[1]) {
      const cleanPref = prefMatch[1].replace(/[.?!]+$/, "").trim();
      const key = `pref_${crypto.createHash("sha1").update(cleanPref.toLowerCase()).digest("hex").slice(0, 8)}`;
      saved.push(this.remember("preferences", key, cleanPref, 8, "auto_memory"));
    }

    const projectMatch = prompt.match(/\b(?:working on|building|project is|my project)\s+(.{4,120})/i);
    if (projectMatch?.[1]) {
      const cleanProj = projectMatch[1].replace(/[.?!]+$/, "").trim();
      saved.push(this.remember("project", "active_focus", cleanProj, 8, "auto_memory"));
    }

    const locationMatch = prompt.match(/\b(?:i live in|my city is|my location is|i am in|home is)\s+([A-Za-z0-9 ,.-]{2,60})/i);
    if (locationMatch?.[1]) {
      saved.push(this.remember("profile", "user_location", locationMatch[1].replace(/[.?!]+$/, "").trim(), 8, "auto_memory"));
    }

    const contactMatch = prompt.match(/\b(?:my friend|my boss|my brother|my sister|my wife|my husband|contact)\s+([A-Z][a-zA-Z0-9 _-]{1,36})\s+(?:is|at|on|prefers)\s+(.{3,90})/i);
    if (contactMatch?.[1] && contactMatch?.[2]) {
      const contactKey = `contact_${contactMatch[1].toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
      saved.push(this.remember("contacts", contactKey, `${contactMatch[1]}: ${contactMatch[2].trim()}`, 7, "auto_memory"));
    }

    // Track meaningful substantive tasks/decisions (skip tiny greetings)
    if (prompt.length >= 18 && assistantReply.trim().length >= 18) {
      const topicHash = crypto.createHash("sha1").update(prompt.toLowerCase().slice(0, 80)).digest("hex").slice(0, 6);
      const snippetKey = `live_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "_")}_${topicHash}`;
      const summaryLine = `${prompt.slice(0, 120)} -> ${assistantReply.replace(/\s+/g, " ").slice(0, 160)} (${modelUsed || "jarvis"})`;
      saved.push(this.remember("live_memory", snippetKey, summaryLine, 6, "auto_memory"));
    }
    return saved;
  }

  listSocialMessages(platform = "", limit = 60): SocialMessageRecord[] {
    const cleanPlat = platform.trim().toLowerCase();
    const rows = (
      cleanPlat
        ? this.db
            .prepare("SELECT * FROM social_messages WHERE platform = ? ORDER BY timestamp DESC LIMIT ?")
            .all(cleanPlat, limit)
        : this.db
            .prepare("SELECT * FROM social_messages ORDER BY timestamp DESC LIMIT ?")
            .all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      platform: String(r.platform || "whatsapp") as SocialPlatformId,
      sender: String(r.sender || "Contact"),
      sender_handle: String(r.sender_handle || ""),
      conversation_hint: String(r.conversation_hint || ""),
      incoming_text: String(r.incoming_text || ""),
      reply_text: String(r.reply_text || ""),
      status: String(r.status || "auto_replied") as SocialMessageRecord["status"],
      memory_learned: String(r.memory_learned || ""),
      model_used: String(r.model_used || ""),
      timestamp: String(r.timestamp),
    }));
  }

  addSocialMessage(entry: Omit<SocialMessageRecord, "id" | "timestamp">): SocialMessageRecord {
    const id = `soc-${crypto.randomUUID().slice(0, 10)}`;
    const timestamp = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO social_messages (id, platform, sender, sender_handle, conversation_hint, incoming_text, reply_text, status, memory_learned, model_used, timestamp)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        entry.platform,
        entry.sender,
        entry.sender_handle || "",
        entry.conversation_hint || "",
        entry.incoming_text,
        entry.reply_text || "",
        entry.status,
        entry.memory_learned || "",
        entry.model_used || "",
        timestamp
      );
    return { id, timestamp, ...entry };
  }

  clearSocialMessages() {
    this.db.prepare("DELETE FROM social_messages").run();
  }

  getSocialResponderConfig(): SocialResponderConfig {
    const cfg = this.getConfig();
    return (cfg.social_responder || DEFAULT_CONFIG.social_responder!) as SocialResponderConfig;
  }

  listPlugins(): InstalledPluginRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM plugins ORDER BY updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      version: String(r.version || "1.0.0"),
      description: String(r.description || ""),
      source_type: String(r.source_type || "claude_plugin") as InstalledPluginRecord["source_type"],
      enabled: Boolean(r.enabled),
      skills_count: Number(r.skills_count || 0),
      commands_count: Number(r.commands_count || 0),
      mcp_servers: JSON.parse(String(r.mcp_servers_json || "[]")) as string[],
      files: JSON.parse(String(r.files_json || "[]")) as string[],
      prompt_instructions: String(r.prompt_instructions || ""),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
    }));
  }

  upsertPlugin(plugin: Omit<InstalledPluginRecord, "created_at" | "updated_at">): InstalledPluginRecord {
    const now = new Date().toISOString();
    const existing = this.db.prepare("SELECT created_at FROM plugins WHERE id = ?").get(plugin.id) as
      | { created_at?: string }
      | undefined;
    const createdAt = existing?.created_at || now;
    this.db
      .prepare(
        `INSERT INTO plugins (id, name, version, description, source_type, enabled, skills_count, commands_count, mcp_servers_json, files_json, prompt_instructions, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           version = excluded.version,
           description = excluded.description,
           source_type = excluded.source_type,
           enabled = excluded.enabled,
           skills_count = excluded.skills_count,
           commands_count = excluded.commands_count,
           mcp_servers_json = excluded.mcp_servers_json,
           files_json = excluded.files_json,
           prompt_instructions = excluded.prompt_instructions,
           updated_at = excluded.updated_at`
      )
      .run(
        plugin.id,
        plugin.name,
        plugin.version,
        plugin.description,
        plugin.source_type,
        plugin.enabled ? 1 : 0,
        plugin.skills_count,
        plugin.commands_count,
        JSON.stringify(plugin.mcp_servers || []),
        JSON.stringify(plugin.files || []),
        plugin.prompt_instructions || "",
        createdAt,
        now
      );
    return { ...plugin, created_at: createdAt, updated_at: now };
  }

  togglePlugin(id: string, enabled: boolean) {
    const now = new Date().toISOString();
    this.db.prepare("UPDATE plugins SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, now, id);
  }

  deletePlugin(id: string) {
    this.db.prepare("DELETE FROM plugins WHERE id = ?").run(id);
  }

  upsertProjectSummary(summary: Omit<ProjectSummarySnapshot, "updated_at">): ProjectSummarySnapshot {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO project_summaries (context_key, title, active_file, conversation_id, summary_text, highlights_json, source_hash, model_used, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(context_key) DO UPDATE SET
           title = excluded.title,
           active_file = excluded.active_file,
           conversation_id = excluded.conversation_id,
           summary_text = excluded.summary_text,
           highlights_json = excluded.highlights_json,
           source_hash = excluded.source_hash,
           model_used = excluded.model_used,
           updated_at = excluded.updated_at`
      )
      .run(
        summary.context_key,
        summary.title,
        summary.active_file,
        summary.conversation_id,
        summary.summary_text,
        JSON.stringify(summary.highlights),
        summary.source_hash,
        summary.model_used,
        now
      );
    return { ...summary, updated_at: now };
  }

  getProjectSummary(contextKey?: string): ProjectSummarySnapshot | null {
    const row = (
      contextKey
        ? this.db.prepare("SELECT * FROM project_summaries WHERE context_key = ?").get(contextKey)
        : this.db.prepare("SELECT * FROM project_summaries ORDER BY updated_at DESC LIMIT 1").get()
    ) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      context_key: String(row.context_key),
      title: String(row.title),
      active_file: String(row.active_file || ""),
      conversation_id: String(row.conversation_id || ""),
      summary_text: String(row.summary_text),
      highlights: JSON.parse(String(row.highlights_json || "[]")),
      source_hash: String(row.source_hash || ""),
      model_used: String(row.model_used || ""),
      updated_at: String(row.updated_at),
    };
  }

  addClipboardEntry(content: string, contentType = "text") {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO clipboard_history (id, content, content_type, created_at) VALUES (?, ?, ?, ?)")
      .run(id, content, contentType, now);
    return { id, content, content_type: contentType, created_at: now };
  }

  listClipboardHistory(limit = 30) {
    return this.db
      .prepare("SELECT * FROM clipboard_history ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Array<{ id: string; content: string; content_type: string; created_at: string }>;
  }

  registerLanDevice(mac: string, ip: string, hostname = "", vendor = ""): boolean {
    const normalizedMac = mac.toUpperCase().trim();
    const now = new Date().toISOString();
    const existing = this.db
      .prepare("SELECT mac_address FROM known_devices WHERE mac_address = ?")
      .get(normalizedMac);
    const isNew = !existing;
    this.db
      .prepare(
        `INSERT INTO known_devices (mac_address, ip_address, hostname, vendor, trusted, first_seen, last_seen)
         VALUES (?, ?, ?, ?, 0, ?, ?)
         ON CONFLICT(mac_address) DO UPDATE SET
           ip_address = excluded.ip_address,
           hostname = COALESCE(NULLIF(excluded.hostname, ''), known_devices.hostname),
           vendor = COALESCE(NULLIF(excluded.vendor, ''), known_devices.vendor),
           last_seen = excluded.last_seen`
      )
      .run(normalizedMac, ip, hostname, vendor, now, now);
    return isNew;
  }

  listKnownDevices() {
    return this.db.prepare("SELECT * FROM known_devices ORDER BY last_seen DESC").all();
  }

  saveHologram(blueprint: HologramBlueprint): HologramBlueprint {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO holograms (id, title, category, blueprint_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           category = excluded.category,
           blueprint_json = excluded.blueprint_json,
           updated_at = excluded.updated_at`
      )
      .run(blueprint.id, blueprint.title, blueprint.category, JSON.stringify(blueprint), now);
    return blueprint;
  }

  getLatestHologram(): HologramBlueprint | null {
    const row = this.db
      .prepare("SELECT blueprint_json FROM holograms ORDER BY updated_at DESC LIMIT 1")
      .get() as { blueprint_json?: string } | undefined;
    if (!row?.blueprint_json) return null;
    try {
      return JSON.parse(row.blueprint_json) as HologramBlueprint;
    } catch {
      return null;
    }
  }

  clearHolograms() {
    this.db.prepare("DELETE FROM holograms").run();
  }

  exportBackupBundle(encrypt = true) {
    const bundle = {
      exported_at: new Date().toISOString(),
      config: this.getConfig(),
      conversations: this.db.prepare("SELECT * FROM conversations").all(),
      messages: this.db.prepare("SELECT * FROM messages").all(),
      memories: this.db.prepare("SELECT * FROM memories").all(),
      project_summaries: this.db.prepare("SELECT * FROM project_summaries").all(),
      mcp_servers: fs.existsSync(MCP_CONFIG_PATH)
        ? JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, "utf8"))
        : {},
    };
    const raw = JSON.stringify(bundle, null, 2);
    if (!encrypt) return { encrypted: false, payload: bundle };
    return { encrypted: true, envelope: JSON.parse(encryptVaultBlob(raw)) };
  }

  importSyncBundle(input: { encrypted?: boolean; envelope?: unknown; payload?: unknown }): {
    conversations_merged: number;
    messages_merged: number;
    memories_merged: number;
  } {
    let payloadObj: Record<string, unknown> | null = null;
    if (input.encrypted && input.envelope) {
      const plaintext = decryptVaultBlob(JSON.stringify(input.envelope));
      payloadObj = JSON.parse(plaintext) as Record<string, unknown>;
    } else if (input.payload && typeof input.payload === "object") {
      payloadObj = input.payload as Record<string, unknown>;
    }
    if (!payloadObj) {
      throw new Error("Invalid Google Drive sync bundle format.");
    }

    const conversations = Array.isArray(payloadObj.conversations)
      ? (payloadObj.conversations as Array<Record<string, unknown>>)
      : [];
    const messages = Array.isArray(payloadObj.messages)
      ? (payloadObj.messages as Array<Record<string, unknown>>)
      : [];
    const memories = Array.isArray(payloadObj.memories)
      ? (payloadObj.memories as Array<Record<string, unknown>>)
      : [];

    let conversationsMerged = 0;
    let messagesMerged = 0;
    let memoriesMerged = 0;

    const upsertConv = this.db.prepare(
      `INSERT INTO conversations (id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         updated_at = MAX(conversations.updated_at, excluded.updated_at)`
    );
    for (const c of conversations) {
      if (typeof c.id === "string" && typeof c.title === "string") {
        upsertConv.run(
          c.id,
          c.title,
          String(c.created_at || new Date().toISOString()),
          String(c.updated_at || new Date().toISOString())
        );
        conversationsMerged++;
      }
    }

    const insertMsg = this.db.prepare(
      `INSERT OR IGNORE INTO messages (id, conversation_id, role, content, model_used, tier_used, tool_calls_json, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const m of messages) {
      if (typeof m.id === "string" && typeof m.conversation_id === "string" && typeof m.content === "string") {
        insertMsg.run(
          m.id,
          m.conversation_id,
          String(m.role || "user"),
          m.content,
          String(m.model_used || ""),
          String(m.tier_used || ""),
          String(m.tool_calls_json || "[]"),
          String(m.timestamp || new Date().toISOString())
        );
        messagesMerged++;
      }
    }

    const upsertMem = this.db.prepare(
      `INSERT OR IGNORE INTO memories (id, category, key, value, importance, source, created_at, updated_at, access_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const mem of memories) {
      if (typeof mem.id === "string" && typeof mem.key === "string" && typeof mem.value === "string") {
        upsertMem.run(
          mem.id,
          String(mem.category || "general"),
          mem.key,
          mem.value,
          Number(mem.importance || 5),
          String(mem.source || "cloud_sync"),
          String(mem.created_at || new Date().toISOString()),
          String(mem.updated_at || new Date().toISOString()),
          Number(mem.access_count || 0)
        );
        memoriesMerged++;
      }
    }

    return {
      conversations_merged: conversationsMerged,
      messages_merged: messagesMerged,
      memories_merged: memoriesMerged,
    };
  }
}
