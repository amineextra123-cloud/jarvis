export type RoutingMode = "offline_only" | "online_only" | "hybrid_auto";
export type LocalBackendType = "bionic" | "lm_studio";
export type PermissionPolicy = "always_allow" | "ask" | "deny";
export type ToneMode = "formal" | "sarcastic";
export type RiskTier = "T0" | "T1" | "T2" | "T3";
export type InferenceTier = "tier_0_fast_path" | "tier_1_local" | "tier_2_cloud";
export type AppLanguage = "en" | "ary" | "fr" | "ar" | "es";
export type VoiceChangerPreset = "normal" | "deep_jarvis" | "cyber_synth" | "comms_radio" | "high_pitch";

export type SettingsTabId =
  | "general"
  | "voice_audio"
  | "appearance"
  | "hand_tracking"
  | "providers"
  | "web_explorer"
  | "os_assistant"
  | "connected_apps"
  | "plugins"
  | "security"
  | "memory";

export type DashboardView =
  | "command_center"
  | "web_explorer"
  | "providers"
  | "plugins"
  | "permissions"
  | "vision"
  | "voice_daemon"
  | "settings_sync";

export type HologramShape =
  | "box"
  | "cylinder"
  | "sphere"
  | "torus"
  | "cone"
  | "octahedron"
  | "icosahedron"
  | "capsule"
  | "ring";

export interface HologramPart {
  id: string;
  name: string;
  subsystem: string;
  description: string;
  shape: HologramShape;
  dimensions: [number, number, number];
  basePosition: [number, number, number];
  baseRotation: [number, number, number];
  explodeVector: [number, number, number];
  color: string;
  wireframeColor: string;
  metalness: number;
  roughness: number;
  opacity: number;
  telemetryLabel: string;
  telemetryValue: string;
  visible: boolean;
  scale: number;
}

export interface ImportedHologramModel {
  name: string;
  ext: string;
  url: string;
  formatLabel: string;
  fileSize?: number;
  convertedFromBlend?: boolean;
  blendInfo?: {
    valid: boolean;
    blenderVersion: string;
    pointerSize: 32 | 64;
    endianness: "little" | "big";
    blockCount: number;
    dnaStructs: string[];
    objectHints: string[];
    objectNames?: string[];
    meshNames?: string[];
    materialNames?: string[];
  };
}

export interface HologramBlueprint {
  id: string;
  title: string;
  category: string;
  summary: string;
  sourcePrompt: string;
  accentColor: string;
  createdAt: string;
  parts: HologramPart[];
  importedModel?: ImportedHologramModel;
}

export type GestureTriggerId =
  | "index_point"
  | "pinch"
  | "two_finger_pinch"
  | "two_hand_spread"
  | "open_palm"
  | "fist"
  | "swipe_left"
  | "swipe_right"
  | "swipe_up"
  | "swipe_down"
  | "victory_peace"
  | "thumbs_up";

export type GestureCommandCategory = "hologram" | "system" | "macro";

export interface CustomGestureRule {
  id: string;
  gesture: GestureTriggerId;
  label: string;
  enabled: boolean;
  handedness: "any" | "left" | "right";
  category: GestureCommandCategory;
  action: string;
  macro_prompt?: string;
  sensitivity: number;
  cooldown_ms: number;
}

export interface InstalledPluginRecord {
  id: string;
  name: string;
  version: string;
  description: string;
  source_type: "claude_plugin" | "mcp_config" | "skill_md" | "script_tool" | "catalog";
  enabled: boolean;
  skills_count: number;
  commands_count: number;
  mcp_servers: string[];
  files: string[];
  prompt_instructions: string;
  created_at: string;
  updated_at: string;
}

export interface JarvisConfig {
  providers: {
    routing_mode: RoutingMode;
    active_local_backend: LocalBackendType;
    bionic_base_url: string;
    bionic_model: string;
    lm_studio_base_url: string;
    lm_studio_model: string;
    gemini_model: string;
    preferred_cloud_provider?: "gemini" | "auto";
    active_local_model?: string;
    temperature: number;
    max_tokens: number;
    context_window: number;
    enable_fast_path_in_online_mode: boolean;
    simulate_offline: boolean;
    allow_ai_self_modify: boolean;
  };
  voice: {
    enabled: boolean;
    always_on_mic: boolean;
    mic_muted: boolean;
    user_voice_waves_enabled?: boolean;
    orb_speech_effect?: "waves" | "spikes" | "off";
    input_device_id?: string;
    noise_suppression: boolean;
    echo_cancellation: boolean;
    auto_gain: boolean;
    highpass_hz: number;
    noise_gate_threshold: number;
    voice_isolation_preset: "balanced" | "studio" | "noisy_room";
    voice_changer_preset: VoiceChangerPreset;
    fast_whispering_enabled: boolean;
    tts_output_enabled: boolean;
    wake_words: string[];
    wake_word_threshold: number;
    vad_threshold: number;
    silence_duration_ms: number;
    whisper_model: string;
    piper_voice_model: string;
    tts_speed: number;
    tts_pitch: number;
    barge_in_enabled: boolean;
    verbosity: number;
    tone_mode: ToneMode;
  };
  vision: {
    enabled: boolean;
    tracking_mode?: "hands" | "full_body";
    camera_index: number;
    target_fps: number;
    min_detection_confidence: number;
    cursor_smoothing: number;
    one_euro_min_cutoff: number;
    one_euro_beta: number;
    invert_x: boolean;
    invert_y: boolean;
    deadzone: number;
    hologram_control_enabled: boolean;
    gesture_bindings: Record<string, string>;
    custom_gestures: CustomGestureRule[];
  };
  security: {
    kill_switch_shortcut: string;
    global_wake_shortcut: string;
    category_policies: Record<string, PermissionPolicy>;
    tool_overrides: Record<string, PermissionPolicy>;
  };
  sentinel: {
    enabled: boolean;
    poll_interval_sec: number;
    cpu_temp_warn_c: number;
    gpu_temp_warn_c: number;
    battery_low_pct: number;
    notify_battery_full: boolean;
    alert_unknown_lan_devices: boolean;
  };
  cloud_sync: {
    enabled: boolean;
    encrypt_before_upload: boolean;
    auto_sync_interval_min: number;
    sync_on_exit: boolean;
    drive_folder_name: string;
    last_sync_iso: string;
  };
  ui: {
    theme_id: string;
    accent_color: string;
    window_opacity: number;
    glassmorphism: boolean;
    layout_preset: string;
    language: AppLanguage;
    connected_folder: string;
    show_left_panel: boolean;
    show_right_panel: boolean;
    core_only_fullscreen: boolean;
    show_matrix_rain: boolean;
    sphere_density: number; // 1 | 2 | 3
    glow_intensity: number; // 0.2 .. 1.5
    orb_style: "green" | "classic" | "serious" | "modern";
    execution_review_mode: "automatic_review" | "no_review";
    auto_start: boolean;
    morning_brief: boolean;
    models_download_dir: string;
    project_summary_auto_scan: boolean;
    project_summary_interval_sec: number;
    active_file: string;
    floating_orb_enabled?: boolean;
    floating_orb_position?: "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center" | "custom";
    floating_orb_x?: number;
    floating_orb_y?: number;
    floating_orb_size?: number;
    minimize_to_tray_on_close?: boolean;
    github_repo_url?: string;
    license?: string;
    device_edition?: "auto" | "pc" | "tablet" | "phone";
  };
  social_responder?: SocialResponderConfig;
}

export type SocialPlatformId =
  | "whatsapp"
  | "discord"
  | "telegram"
  | "instagram"
  | "messenger"
  | "x"
  | "slack"
  | "sms";

export interface SocialChannelConfig {
  enabled: boolean;
  auto_reply: boolean;
  rule: string;
  tone_override: "default" | "friendly" | "professional" | "brief";
  connected?: boolean;
  account_handle?: string;
  auth_method?: "cloud_api" | "bot_token" | "webhook" | "bridge";
  credential_configured?: boolean;
  connected_handle?: string;
  webhook_secret?: string;
  last_activity_iso?: string;
}

export interface SocialResponderConfig {
  global_enabled: boolean;
  use_ai_smart_reply: boolean;
  use_live_memory: boolean;
  auto_learn_from_messages: boolean;
  signature: string;
  channels: Record<SocialPlatformId, SocialChannelConfig>;
}

export interface SocialMessageRecord {
  id: string;
  platform: SocialPlatformId;
  sender: string;
  sender_handle: string;
  conversation_hint: string;
  incoming_text: string;
  reply_text: string;
  status: "auto_replied" | "queued" | "skipped";
  memory_learned: string;
  model_used: string;
  timestamp: string;
}

export interface Studio3DSceneState {
  id: string;
  title: string;
  wireframe_only: boolean;
  parts: HologramPart[];
  updated_at: string;
}

export interface ProjectSummarySnapshot {
  context_key: string;
  title: string;
  active_file: string;
  conversation_id: string;
  summary_text: string;
  highlights: string[];
  source_hash: string;
  model_used: string;
  updated_at: string;
}

export interface ToolExecutionRecord {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  result?: Record<string, unknown>;
  status?: "running" | "done" | "blocked" | "awaiting_confirmation";
  risk_tier?: RiskTier;
}

export interface ChatMessageRecord {
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "system";
  content: string;
  model_used: string;
  tier_used: string;
  tool_calls: ToolExecutionRecord[];
  timestamp: string;
}

export interface ConversationSummary {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface SystemTelemetry {
  timestamp: string;
  hostname: string;
  username: string;
  platform: string;
  arch: string;
  uptime_sec: number;
  process_count: number | null;
  cpu: {
    model: string;
    cores: number;
    load_avg: [number, number, number];
    usage_pct: number;
    temp_c: number | null;
  };
  gpu: {
    present: boolean;
    name: string | null;
    usage_pct: number | null;
    temp_c: number | null;
    vram_total_mb?: number | null;
    vram_used_mb?: number | null;
  };
  memory: {
    total_bytes: number;
    used_bytes: number;
    free_bytes: number;
    used_pct: number;
  };
  disk: {
    mount: string;
    total_bytes: number;
    used_bytes: number;
    used_pct: number;
  };
  battery: {
    present: boolean;
    percent: number | null;
    status: string;
    power_watts: number | null;
    health_pct: number | null;
    cycle_count: number | null;
    time_remaining_min: number | null;
  };
  network: {
    interfaces: Array<{ name: string; address: string; family: string; internal: boolean }>;
    rx_bytes_per_sec: number;
    tx_bytes_per_sec: number;
  };
  power_profile: string;
}

export interface HardwareFitProfile {
  gpu_present: boolean;
  gpu_name: string;
  gpu_vram_gb: number;
  unified_memory_gb: number;
  system_ram_gb: number;
  free_ram_gb: number;
  cpu_cores: number;
  backend_recommendation: string;
}

export type GpuOffloadTier = "full_gpu" | "partial_gpu" | "cpu_ram" | "too_heavy";

export interface ModelFitAssessment {
  tier: GpuOffloadTier;
  badge: string;
  offload_layers: number;
  total_layers: number;
  weights_gb: number;
  kv_cache_gb: number;
  total_footprint_gb: number;
  vram_used_gb: number;
  ram_used_gb: number;
  summary: string;
}

export interface DetectedLocalModel {
  id: string;
  name: string;
  format: string;
  source_dir: string;
  path: string;
  size_bytes: number;
  backend_hint: LocalBackendType | "ollama" | "gguf_disk";
  quantization?: string;
  fit?: ModelFitAssessment;
}

export interface HubModelEntry {
  id: string;
  title?: string;
  author: string;
  avatar_url?: string;
  downloads: number;
  likes: number;
  tags: string[];
  task?: "coding" | "chat" | "reasoning" | "vision";
  params_b: number;
  parameters?: string;
  quantization?: string;
  architecture?: string;
  formats?: Array<"GGUF" | "MLX" | "Safetensors">;
  capabilities?: {
    vision?: boolean;
    tools?: boolean;
    reasoning?: boolean;
  };
  description?: string;
  readme_excerpt?: string;
  highlights?: string[];
  staff_pick?: boolean;
  recommended_quick_chat?: boolean;
  updated_ago?: string;
  compatible?: boolean;
  compatibility_score?: number;
  fit?: ModelFitAssessment;
  gguf_files?: Array<{
    filename: string;
    download_url: string;
    quantization: string;
    format?: "GGUF" | "MLX" | "Safetensors";
    size_bytes?: number;
    size_label?: string;
    fit?: ModelFitAssessment;
  }>;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  category: string;
  risk_tier: RiskTier;
  parameters: Record<string, unknown>;
  source: string;
  enabled?: boolean;
}

export interface McpServerConfig {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  status?: "connected" | "disconnected" | "error";
  tools_count?: number;
  last_error?: string;
}

export interface McpRpcLog {
  id: string;
  timestamp: string;
  server_name: string;
  direction: "request" | "response" | "error";
  method: string;
  payload: unknown;
}

export interface MemoryItem {
  id: string;
  category: string;
  key: string;
  value: string;
  importance: number;
  source: string;
  created_at: string;
  updated_at: string;
  access_count: number;
}

export interface ModelDownloadJob {
  id: string;
  filename: string;
  url: string;
  destination: string;
  status: "queued" | "downloading" | "paused" | "completed" | "error";
  progress_pct: number;
  bytes_downloaded: number;
  total_bytes: number;
  sha256?: string;
  verified?: boolean;
  error?: string;
}

export interface SentinelAlert {
  id: string;
  severity: "info" | "warning" | "critical";
  title: string;
  detail: string;
  timestamp: string;
}

export interface AppLifecycleEvent {
  id: string;
  app: string;
  pid: number;
  event: "opened" | "closed";
  timestamp: string;
}

export interface OsNotificationItem {
  id: string;
  app: string;
  sender: string;
  summary: string;
  body: string;
  timestamp: string;
  auto_replied: boolean;
  reply_text?: string;
  spoken?: boolean;
}

export interface DependencyStatusItem {
  id: string;
  name: string;
  binary: string;
  purpose: string;
  installed: boolean;
  version: string;
  path: string;
  install_cmd: string;
}

export interface GameOptimizationProfile {
  id: string;
  title: string;
  engine: string;
  preset: "Competitive Low/High-FPS" | "Balanced Quality" | "Ultra Ray-Tuned";
  resolution: string;
  target_fps: number;
  graphics: Record<string, string | number | boolean>;
  mouse_keyboard: {
    dpi: number;
    in_game_sens: number;
    edpi: number;
    raw_input: boolean;
    keybinds: Record<string, string>;
  };
  controller: {
    preset: string;
    left_deadzone: number;
    right_deadzone: number;
    response_curve: string;
    vibration: boolean;
    aim_assist_mode: string;
  };
  sound_triggers: string[];
  config_file_preview: string;
}
