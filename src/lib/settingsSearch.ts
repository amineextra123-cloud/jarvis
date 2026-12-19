import type { SettingsTabId } from "../types/jarvis";

export interface SettingsSearchItem {
  id: string;
  tab: SettingsTabId;
  tabLabel: string;
  section: string;
  label: string;
  description: string;
  keywords: string[];
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchItem[] = [
  {
    id: "general-auto-start",
    tab: "general",
    tabLabel: "General",
    section: "Startup & Tray",
    label: "Auto-start",
    description: "Arm voice monitoring and telemetry immediately when JARVIS opens.",
    keywords: ["startup", "boot", "launch", "auto start", "autostart", "tray"],
  },
  {
    id: "general-morning-brief",
    tab: "general",
    tabLabel: "General",
    section: "Startup & Tray",
    label: "Morning brief",
    description: "Scheduled project status and hardware health briefing.",
    keywords: ["briefing", "daily", "morning", "schedule", "report"],
  },
  {
    id: "general-fullscreen",
    tab: "general",
    tabLabel: "General",
    section: "Window & Focus",
    label: "Fullscreen [F11] & Core-Only Mode",
    description: "Expand window fullscreen or hide sidebars around the orbital core.",
    keywords: ["f11", "fullscreen", "core only", "hide sidebars", "tray", "steam"],
  },
  {
    id: "general-language",
    tab: "general",
    tabLabel: "General",
    section: "Localization",
    label: "Interface & AI Language (English, French, Arabic, Darija)",
    description: "Applies across HUD labels, replies, and voice synthesis.",
    keywords: ["language", "darija", "arabic", "french", "english", "translate"],
  },
  {
    id: "general-website-github",
    tab: "general",
    tabLabel: "General",
    section: "Distribution & MIT Source",
    label: "Standalone Website, MIT Source Code & GitHub Repo",
    description: "Open /website portal, download source zip, or link private GitHub repository.",
    keywords: ["website", "github", "mit", "source", "zip", "download", "publish"],
  },
  {
    id: "voice-mic-mute",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Microphone Control",
    label: "Always-On Mic & Mute Microphone [F4] (Mic-Only)",
    description: "Mute or unmute microphone capture via F4 without silencing JARVIS speech output.",
    keywords: ["f4", "mute", "microphone", "mic", "unmute", "always on", "tts active"],
  },
  {
    id: "voice-user-waves",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Visual Feedback",
    label: "Voice Waves When You Talk",
    description: "Enable or disable the moving wave bars and mic-reactive motion when you speak (keeps the sphere and JARVIS speech waves active).",
    keywords: ["waves", "voice waves", "visualizer", "bars", "talking", "speaking", "disable waves", "mic waves", "equalizer"],
  },
  {
    id: "voice-orb-speech-effect",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Orb Speech Overlay",
    label: "Orb Lines / Net When Talking (Waves, Spikes, Off)",
    description: "Control the extra lines/net appearing over the sphere when talking: replace with smooth wave rings, keep spikes/net, or turn off completely.",
    keywords: ["lines", "net", "spikes", "wireframe", "mesh", "crystal", "orb lines", "talking", "replace with waves", "remove net", "disable lines", "rings"],
  },
  {
    id: "voice-send-delay",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Message Sending",
    label: "Message Send Delay (Silence Wait 0–5s)",
    description: "How many seconds JARVIS waits after you stop talking before sending your message (0 to 5 seconds, default 2s).",
    keywords: ["delay", "wait", "pause", "silence", "send", "speed", "cut", "cutting", "half", "seconds", "timeout", "message send"],
  },
  {
    id: "voice-isolation",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Acoustic DSP",
    label: "Noise Gate, High-Pass Filter & Isolation Presets",
    description: "Tune WebRTC noise suppression, echo cancellation, auto-gain, and threshold.",
    keywords: ["noise", "gate", "highpass", "dsp", "filter", "echo", "studio", "noisy room"],
  },
  {
    id: "voice-personas",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Speech Voices",
    label: "Voice Personas (Male & Female Voices)",
    description: "Switch between Jarvis, Arthur, Marcus, Orion, Elena, Nova, Clara, Sophia.",
    keywords: ["voice", "male", "female", "jarvis", "elena", "nova", "arthur", "marcus", "speaker", "tts"],
  },
  {
    id: "voice-changer",
    tab: "voice_audio",
    tabLabel: "Voice & Audio",
    section: "Voice Modulation",
    label: "DSP Voice Changer & Fast Whispering",
    description: "Natural, Deep AI, Synth, Comms Radio, Bright pitch & fast whisper response.",
    keywords: ["voice changer", "whisper", "speed", "pitch", "radio", "synth"],
  },
  {
    id: "appearance-themes",
    tab: "appearance",
    tabLabel: "Appearance & Personalization",
    section: "Color Themes",
    label: "20 HUD Themes (Pure Black & White, Daylight, Cyber, Arc)",
    description: "Switch color themes, accent colors, and monochrome contrast.",
    keywords: ["theme", "pure black", "white", "monochrome", "dark", "light", "color", "accent"],
  },
  {
    id: "appearance-orb",
    tab: "appearance",
    tabLabel: "Appearance & Personalization",
    section: "Core Sphere",
    label: "Orb Visual Style, Geodesic Density, Glow & Opacity",
    description: "Customize sphere model (Green, Classic, Serious, Modern), density, glow, and HUD opacity.",
    keywords: ["orb", "sphere", "density", "glow", "opacity", "matrix rain", "floating orb"],
  },
  {
    id: "vision-tracking-mode",
    tab: "hand_tracking",
    tabLabel: "Hand Tracking & Hologram",
    section: "Tracker Engine",
    label: "Hand Tracking vs Full-Body Motion Tracking",
    description: "Switch between 21-point dual-hand tracking and 33-joint full-body skeletal tracking.",
    keywords: ["hand tracking", "full body", "pose", "skeleton", "camera", "webcam", "mediapipe"],
  },
  {
    id: "vision-one-euro",
    tab: "hand_tracking",
    tabLabel: "Hand Tracking & Hologram",
    section: "Smoothing & Calibration",
    label: "One-Euro Filter, Detection Confidence & Custom Gesture Matrix",
    description: "Adjust smoothing cutoff, speed beta, axis invert, and custom gesture actions.",
    keywords: ["one euro", "pinch", "swipe", "fist", "open palm", "gesture", "hologram", "invert"],
  },
  {
    id: "os-social-responder",
    tab: "connected_apps",
    tabLabel: "Connected Apps & Sync",
    section: "Social Auto-Responder",
    label: "Social Media Auto-Responder (WhatsApp, Discord, All Platforms)",
    description: "Connect social accounts & configure automatic replies for WhatsApp, Discord, Telegram, Instagram, Messenger, Slack, X, and SMS.",
    keywords: ["whatsapp", "discord", "telegram", "instagram", "messenger", "slack", "sms", "social", "auto reply", "messages", "connected apps"],
  },
  {
    id: "os-builds",
    tab: "os_assistant",
    tabLabel: "OS Suite, Games & AppImage",
    section: "Native Packages",
    label: "Linux .AppImage, Windows .exe Bundle & Android .APK",
    description: "Rebuild and download desktop and mobile native installers.",
    keywords: ["appimage", "exe", "windows", "linux", "apk", "android", "package", "installer"],
  },
  {
    id: "os-games-translate",
    tab: "os_assistant",
    tabLabel: "OS Suite, Games & AppImage",
    section: "Translator & Game Optimizer",
    label: "Moroccan Darija Translate & Game / Controller Optimizer",
    description: "Instant Darija/multilingual translation and FPS/DPI tuning profiles.",
    keywords: ["games", "fps", "controller", "dpi", "translate", "darija"],
  },
  {
    id: "providers-routing",
    tab: "providers",
    tabLabel: "AI Providers & Self-Mod",
    section: "Cognitive Routing",
    label: "Hybrid Routing (Auto / Offline Only / Online Priority) & Self-Mod",
    description: "Configure BionicGPT/LM Studio local endpoints, Gemini cloud fallback, and AI workspace edits.",
    keywords: ["offline", "online", "bionic", "lm studio", "ollama", "gemini", "provider", "routing", "self modify"],
  },
  {
    id: "web-explorer-models",
    tab: "web_explorer",
    tabLabel: "Local AI Web Explorer",
    section: "Model Hub",
    label: "Local AI Model Explorer (Hugging Face GGUF & GPU Fit)",
    description: "Browse, inspect VRAM fit, and download local GGUF models.",
    keywords: ["hugging face", "gguf", "vram", "gpu", "download model", "local ai", "explorer"],
  },
  {
    id: "connected-apps-sync",
    tab: "connected_apps",
    tabLabel: "Connected Apps & Sync",
    section: "Cloud & Workspace",
    label: "Connected Apps, Google Workspace & Cloud Backup Sync",
    description: "Connect Drive/Calendar/Workspace and sync chats and settings.",
    keywords: ["google drive", "sync", "cloud", "connected apps", "workspace", "calendar"],
  },
  {
    id: "plugins-mcp",
    tab: "plugins",
    tabLabel: "Cloud Code Plugins & MCP",
    section: "Extensions",
    label: "Cloud Code Plugins & MCP Servers",
    description: "Install SKILL.md packs, slash commands, and custom MCP tools.",
    keywords: ["plugins", "mcp", "skills", "slash", "tools", "servers"],
  },
  {
    id: "security-permissions",
    tab: "security",
    tabLabel: "Security & Backups",
    section: "Access & Kill Switch",
    label: "Permissions Matrix, Kill Switch & Workspace Backups",
    description: "Review T0-T3 safety guards, clear API keys, and inspect .jarvis-data/backups.",
    keywords: ["security", "permissions", "kill switch", "backups", "api key", "offline"],
  },
  {
    id: "live-memory-system",
    tab: "memory",
    tabLabel: "Memory",
    section: "Live Memory System",
    label: "Live Persistent Memory (Contacts, Preferences, Auto-Learned Facts)",
    description: "Search, inspect, add, and delete live conversation & social contact memories in SQLite.",
    keywords: ["memory", "live memory", "remember", "facts", "contacts", "sqlite", "recall"],
  },
];

export function searchSettingsIndex(query: string): SettingsSearchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);

  return SETTINGS_SEARCH_INDEX.map((item) => {
    const labelL = item.label.toLowerCase();
    const sectionL = item.section.toLowerCase();
    const tabL = item.tabLabel.toLowerCase();
    const descL = item.description.toLowerCase();
    const kwL = item.keywords.join(" ").toLowerCase();
    const hay = `${labelL} ${sectionL} ${tabL} ${descL} ${kwL}`;

    if (!terms.every((t) => hay.includes(t))) {
      return { item, score: 0 };
    }

    let score = 1;
    if (labelL.includes(q)) score += 10;
    else if (terms.every((t) => labelL.includes(t))) score += 6;
    if (kwL.includes(q)) score += 5;
    if (sectionL.includes(q) || tabL.includes(q)) score += 3;
    return { item, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.item);
}
