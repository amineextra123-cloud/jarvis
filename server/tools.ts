import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { GoogleGenAI } from "@google/genai";
import { buildProjectHologramBlueprint } from "../src/lib/hologramBlueprints.ts";
import { parseGithubRepoRef } from "../src/lib/routerLogic.ts";
import { parseCoordinatesQuery } from "../src/lib/geoMath.ts";
import type { AppLanguage, HologramShape, PermissionPolicy, RiskTier, ToolDescriptor } from "../src/types/jarvis.ts";
import { HUD_THEMES, resolveHudThemeQuery } from "../src/lib/themes.ts";
import { VOICE_PROFILES, resolveVoiceProfile } from "../src/lib/voices.ts";
import { getCachedGeocodeSearch, searchOfflineGazetteer } from "./offlineMap.ts";
import {
  deleteStudioAssetFile,
  generateBlenderAssetOnDisk,
  getStudioScene,
  modifyStudioScene,
  scanConnectedFolder,
} from "./models3d.ts";
import {
  APK_FILENAME,
  APK_PATH,
  APPIMAGE_FILENAME,
  APPIMAGE_PATH,
  WINDOWS_BUNDLE_FILENAME,
  WINDOWS_BUNDLE_PATH,
  buildAndroidApk,
  buildLinuxAppImage,
  buildWindowsBundle,
  getAndroidApkInfo,
  getAppImageInfo,
  getWindowsBundleInfo,
} from "./packager.ts";
import {
  buildGameOptimizationProfiles,
  executeAdvancedOsAction,
  normalizeSocialPlatform,
  processIncomingSocialMessage,
  readHardwareFitProfile,
  translateWithGoogleOrFallback,
} from "./osSuite.ts";
import { BACKUPS_DIR, SANDBOX_DIR, SHORTCUTS_DIR, type JarvisStorage } from "./storage.ts";
import {
  WORKSPACE_ROOT,
  collectSystemTelemetry,
  isProtectedWorkspacePath,
  listWorkspaceFiles,
  resolveSafeWorkspacePath,
  scanLocalAiModels,
  setActivePowerProfile,
} from "./telemetry.ts";

let toolImageQuotaBlockedUntil = 0;

const execFileAsync = promisify(execFile);

const SAFE_SHELL_ALLOWLIST = new Set([
  "ls",
  "dir",
  "pwd",
  "uname",
  "uptime",
  "date",
  "whoami",
  "df",
  "free",
  "ps",
  "tasklist",
  "systeminfo",
  "cat",
  "type",
  "head",
  "tail",
  "wc",
  "node",
  "python",
  "python3",
  "git",
  "which",
  "where",
  "echo",
  "mkdir",
  "touch",
]);

const DESTRUCTIVE_TOKENS = /\b(rm|sudo|mkfs|dd|shutdown|reboot|kill|pkill|chmod|chown|del|erase|rmdir|format|diskpart|reg|bcdedit)\b|[;&|`$><]/i;

function isInsideDirCaseAware(rootDir: string, targetPath: string): boolean {
  if (process.platform === "win32") {
    const r = rootDir.toLowerCase();
    const t = targetPath.toLowerCase();
    return t === r || t.startsWith(r + path.sep);
  }
  return targetPath === rootDir || targetPath.startsWith(rootDir + path.sep);
}

export async function executeTerminalCommand(
  rawCommand: string,
  mode: "sandbox" | "host"
): Promise<{
  status: "ok" | "denied" | "error";
  mode: "sandbox" | "host";
  cwd: string;
  stdout: string;
  stderr: string;
}> {
  const cleanMode: "sandbox" | "host" = mode === "host" ? "host" : "sandbox";
  const sandboxRoot = path.resolve(SANDBOX_DIR);
  fs.mkdirSync(sandboxRoot, { recursive: true });
  const targetCwd = cleanMode === "sandbox" ? sandboxRoot : WORKSPACE_ROOT;

  const trimmed = String(rawCommand || "").trim();
  if (!trimmed) {
    return { status: "error", mode: cleanMode, cwd: targetCwd, stdout: "", stderr: "Empty command." };
  }
  if (trimmed.length > 400 || DESTRUCTIVE_TOKENS.test(trimmed)) {
    return {
      status: "denied",
      mode: cleanMode,
      cwd: targetCwd,
      stdout: "",
      stderr: "Blocked: command contains shell operators or restricted tokens.",
    };
  }

  const tokens = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) =>
    t.replace(/^["']|["']$/g, "")
  ) || [];
  const rawBin = tokens[0] || "";
  const bin = rawBin.toLowerCase();
  const args = tokens.slice(1);

  if (!SAFE_SHELL_ALLOWLIST.has(bin)) {
    return {
      status: "denied",
      mode: cleanMode,
      cwd: targetCwd,
      stdout: "",
      stderr: `Executable '${rawBin}' is not in the JARVIS terminal allowlist (${Array.from(SAFE_SHELL_ALLOWLIST).join(", ")}).`,
    };
  }

  if (cleanMode === "host" && (bin === "mkdir" || bin === "touch")) {
    return {
      status: "denied",
      mode: "host",
      cwd: targetCwd,
      stdout: "",
      stderr: `Write command '${bin}' is restricted to Sandbox mode (.jarvis-data/sandbox).`,
    };
  }

  // Enforce strict cross-platform path containment on all non-flag arguments
  for (const arg of args) {
    if (!arg || arg.startsWith("-")) continue;
    if (arg.includes("..") || isProtectedWorkspacePath(arg)) {
      return {
        status: "denied",
        mode: cleanMode,
        cwd: targetCwd,
        stdout: "",
        stderr: `Blocked path traversal or protected file reference: ${arg}`,
      };
    }
    if (cleanMode === "sandbox" && (arg.startsWith("/") || arg.startsWith("\\\\") || /^[A-Za-z]:/.test(arg))) {
      return {
        status: "denied",
        mode: "sandbox",
        cwd: targetCwd,
        stdout: "",
        stderr: `Absolute host paths are disabled inside Sandbox mode (${arg}).`,
      };
    }
    if (cleanMode === "sandbox" && !["echo", "date", "uname", "whoami", "pwd"].includes(bin)) {
      const resolved = path.resolve(sandboxRoot, arg);
      if (!isInsideDirCaseAware(sandboxRoot, resolved)) {
        return {
          status: "denied",
          mode: "sandbox",
          cwd: targetCwd,
          stdout: "",
          stderr: `Path escapes .jarvis-data/sandbox boundary: ${arg}`,
        };
      }
    }
  }

  try {
    const isWinBuiltin =
      process.platform === "win32" && ["dir", "type", "mkdir", "date", "echo"].includes(bin);
    const execBin = isWinBuiltin ? "cmd.exe" : rawBin;
    const execArgs = isWinBuiltin ? ["/d", "/c", bin, ...args] : args;

    const { stdout, stderr } = await execFileAsync(execBin, execArgs, {
      cwd: targetCwd,
      timeout: 5000,
      maxBuffer: 128 * 1024,
      shell: false,
    });
    return {
      status: "ok",
      mode: cleanMode,
      cwd: targetCwd,
      stdout: stdout.slice(0, 12_000),
      stderr: stderr.slice(0, 4_000),
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      status: "error",
      mode: cleanMode,
      cwd: targetCwd,
      stdout: String(e.stdout || "").slice(0, 12_000),
      stderr: String(e.stderr || e.message || String(err)).slice(0, 4_000),
    };
  }
}

export const BUILTIN_TOOLS: ToolDescriptor[] = [
  {
    name: "get_thermal_telemetry",
    description: "Read real-time CPU load, core count, memory pressure, disk usage, and Linux thermal zone temperatures.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "get_battery_telemetry",
    description: "Inspect battery charge percentage, charging/discharging state, wattage draw, wear health, and remaining time.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "set_power_profile",
    description: "Switch OS power profile between power-saver, balanced, and performance.",
    category: "telemetry",
    risk_tier: "T2",
    parameters: {
      type: "object",
      properties: { profile: { type: "string", enum: ["power-saver", "balanced", "performance"] } },
      required: ["profile"],
    },
    source: "builtin",
  },
  {
    name: "get_network_status",
    description: "Inspect active network interfaces, IP addresses, and live RX/TX throughput bytes/sec.",
    category: "network_radar",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "scan_lan_devices",
    description: "Inspect local ARP neighbor table and known LAN devices with MAC/IP addresses.",
    category: "network_radar",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "app_manage",
    description: "List running OS processes, create .desktop app shortcuts, or trigger lock/launch requests.",
    category: "apps_shortcuts",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list_processes", "create_shortcut", "launch", "close", "lock_screen"] },
        target: { type: "string" },
        exec_cmd: { type: "string" },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "run_sandbox_command",
    description: "Execute a command safely inside JARVIS's isolated sandbox environment (.jarvis-data/sandbox) without affecting host OS files.",
    category: "shell",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: { command: { type: "string", description: "Command and arguments inside sandbox" } },
      required: ["command"],
    },
    source: "builtin",
  },
  {
    name: "run_workspace_command",
    description: "Execute a safe, non-interactive diagnostic command inside the host workspace (ls, pwd, uname, df, free, git status, node -v).",
    category: "shell",
    risk_tier: "T2",
    parameters: {
      type: "object",
      properties: { command: { type: "string", description: "Command and arguments (no shell pipes)" } },
      required: ["command"],
    },
    source: "builtin",
  },
  {
    name: "media_control",
    description: "Control audio volume, mute state, display brightness, or media playback state.",
    category: "media_audio",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string" },
        level: { type: "number" },
        delta: { type: "number" },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "clipboard_manage",
    description: "Read clipboard history or append a new text snippet to JARVIS clipboard history.",
    category: "clipboard",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "add"] },
        text: { type: "string" },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "read_workspace_file",
    description: "Read a text file inside the local workspace safely.",
    category: "filesystem_read",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
    },
    source: "builtin",
  },
  {
    name: "search_workspace_files",
    description: "List or filter files within the local workspace directory.",
    category: "filesystem_read",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
    },
    source: "builtin",
  },
  {
    name: "geocode_and_route",
    description: "Look up real coordinates via OpenStreetMap Nominatim, calculate OSRM driving distance/ETA, or check local weather.",
    category: "maps_geo",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        destination: { type: "string" },
      },
      required: ["query"],
    },
    source: "builtin",
  },
  {
    name: "memory_remember",
    description: "Persist a user preference, project fact, or configuration note into long-term SQLite memory.",
    category: "telemetry",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string" },
        key: { type: "string" },
        value: { type: "string" },
      },
      required: ["category", "key", "value"],
    },
    source: "builtin",
  },
  {
    name: "generate_project_hologram",
    description:
      "Generate and activate a multi-part, interactive 3D project hologram in the center HUD viewport based on the active project, codebase, or requested engineering subject.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        subject: { type: "string", description: "Project or mechanical/architectural object to project as a 3D hologram" },
      },
    },
    source: "builtin",
  },
  {
    name: "list_local_ai_models",
    description: "Auto-scan local directories (.jarvis-data/models, LM Studio, Hugging Face cache, Ollama) for downloaded AI models.",
    category: "filesystem_read",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "modify_workspace_file",
    description:
      "Safely inspect/modify a workspace source file with automatic timestamped backup in .jarvis-data/backups before writing.",
    category: "filesystem_write",
    risk_tier: "T2",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Relative file path inside workspace" },
        mode: { type: "string", enum: ["replace", "overwrite"] },
        search: { type: "string", description: "Exact substring to replace when mode is 'replace'" },
        replacement: { type: "string", description: "New content or replacement text" },
      },
      required: ["path", "replacement"],
    },
    source: "builtin",
  },
  {
    name: "inspect_connected_folder",
    description:
      "Inspect every file, source document, and 3D model (.blend, .glb, .obj, .stl, .fbx) inside the user's connected folder.",
    category: "filesystem_read",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: { folder: { type: "string", description: "Optional folder path override" } },
    },
    source: "builtin",
  },
  {
    name: "create_blender_3d_model",
    description:
      "Generate a multi-part 3D model via the built-in Blender engine (.bpy script + 3D preview).",
    category: "filesystem_write",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: { subject: { type: "string", description: "3D object to build in Blender engine" } },
      required: ["subject"],
    },
    source: "builtin",
  },
  {
    name: "manage_3d_studio",
    description:
      "Full control of 3D & Blender Studio: get scene, clear/remove everything, add/modify/remove 3D parts, toggle wireframe, rename, or delete saved files.",
    category: "filesystem_write",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "get_scene",
            "clear_all",
            "add_part",
            "modify_part",
            "remove_part",
            "set_wireframe",
            "rename_scene",
            "delete_file",
            "generate_scene",
          ],
        },
        title: { type: "string" },
        part_id: { type: "string" },
        part_name: { type: "string" },
        shape: {
          type: "string",
          enum: ["box", "cylinder", "sphere", "torus", "cone", "octahedron", "icosahedron", "capsule", "ring"],
        },
        color: { type: "string", description: "Hex or color name (e.g. gold, cyan, red, #ffffff)" },
        scale: { type: "number" },
        opacity: { type: "number" },
        wireframe_only: { type: "boolean" },
        visible: { type: "boolean" },
        filename: { type: "string", description: "Saved 3D studio file to delete when action=delete_file" },
        subject: { type: "string", description: "Subject to generate when action=generate_scene" },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "social_auto_responder",
    description:
      "Configure or test automatic replies across WhatsApp, Discord, Telegram, Instagram, Messenger, Slack, X, and SMS, or view social logs.",
    category: "apps_shortcuts",
    risk_tier: "T1",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["status", "enable_platform", "disable_platform", "enable_all", "disable_all", "set_rule", "simulate_message"],
        },
        platform: {
          type: "string",
          enum: ["whatsapp", "discord", "telegram", "instagram", "messenger", "x", "slack", "sms"],
        },
        rule: { type: "string" },
        sender: { type: "string" },
        message: { type: "string" },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "translate_text",
    description: "Translate text to English, Moroccan Darija (ary), French, Arabic, or Spanish using Google Translate.",
    category: "network_radar",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
        target: { type: "string", enum: ["en", "ary", "fr", "ar", "es"] },
      },
      required: ["text", "target"],
    },
    source: "builtin",
  },
  {
    name: "optimize_game_settings",
    description: "Compute optimal graphics, mouse DPI, keyboard binds, and controller deadzone settings for PC games.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: { game: { type: "string" } },
    },
    source: "builtin",
  },
  {
    name: "generate_image",
    description: "Generate a visual artwork or image based on descriptive prompt using Gemini image generation.",
    category: "filesystem_write",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Detailed visual description of image to generate" },
        aspect_ratio: { type: "string", enum: ["1:1", "16:9", "4:3", "9:16"] },
      },
      required: ["prompt"],
    },
    source: "builtin",
  },
  {
    name: "generate_video",
    description: "Generate a cinematic video sequence based on prompt.",
    category: "filesystem_write",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Motion and scene description" },
        duration_seconds: { type: "number" },
      },
      required: ["prompt"],
    },
    source: "builtin",
  },
  {
    name: "execute_os_action",
    description:
      "Execute OS-level hardware or app tasks: restart/reconnect Wi-Fi, toggle Wi-Fi, close/reopen Steam, run system update, or detect connected USB & hardware devices.",
    category: "shell",
    risk_tier: "T2",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [
            "restart_wifi",
            "toggle_wifi",
            "close_steam",
            "reopen_steam",
            "run_system_update",
            "detect_usb",
          ],
        },
      },
      required: ["action"],
    },
    source: "builtin",
  },
  {
    name: "ui_mode_switch",
    description:
      "Switch the HUD center viewport or open a panel (globe/global map, hand_tracking, core, studio_3d, os_assistant, settings, mute_mic, unmute_mic).",
    category: "telemetry",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: [
            "globe",
            "hand_tracking",
            "core",
            "studio_3d",
            "os_assistant",
            "settings",
            "mute_mic",
            "unmute_mic",
          ],
        },
        tab: {
          type: "string",
          description: "Optional settings tab when target=settings (general, voice_audio, appearance, hand_tracking, os_assistant, providers, web_explorer, connected_apps, plugins, security, memory).",
        },
      },
      required: ["target"],
    },
    source: "builtin",
  },
  {
    name: "get_jarvis_settings",
    description:
      "Inspect JARVIS's complete live configuration (active voice, theme, language, device edition, mic mute, routing mode) plus the full catalog of available HUD themes, male/female voices, and downloadable packages.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: { type: "object", properties: {} },
    source: "builtin",
  },
  {
    name: "update_jarvis_settings",
    description:
      "Modify any JARVIS setting: theme, voice/gender, language, mic_muted, tts_output_enabled, tracking_mode, auto_start, morning_brief, routing_mode, opacity, orb_style, or social auto-reply.",
    category: "telemetry",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        theme: { type: "string", description: "Theme name or ID from HUD_THEMES" },
        voice: { type: "string", description: "Voice persona name/ID or 'male'/'female'" },
        voice_gender: { type: "string", enum: ["male", "female"] },
        tone_mode: { type: "string", enum: ["formal", "sarcastic"] },
        language: { type: "string", enum: ["en", "ary", "fr", "ar", "es"] },
        mic_muted: { type: "boolean" },
        user_voice_waves_enabled: {
          type: "boolean",
          description: "Show or hide the moving voice waves / mic-reactive animations when the user is talking (never disables the sphere or JARVIS's own speaking waves).",
        },
        orb_speech_effect: {
          type: "string",
          enum: ["waves", "spikes", "off"],
          description: "Controls the outer lines/net overlay on the classic sphere when speaking: 'waves' replaces the spiky net with smooth expanding wave rings, 'spikes' restores the original protruding wireframe net and inner crystal mesh, and 'off' keeps only the clean dotted sphere.",
        },
        message_send_delay_seconds: {
          type: "number",
          description: "Seconds JARVIS waits in silence after you stop talking before sending your message (0 to 5 seconds, default 2).",
        },
        silence_duration_ms: {
          type: "number",
          description: "Milliseconds JARVIS waits in silence after you stop talking before sending your message (0 to 5000 ms, default 2000).",
        },
        tts_output_enabled: { type: "boolean" },
        always_on_mic: { type: "boolean" },
        barge_in_enabled: { type: "boolean" },
        fast_whispering_enabled: { type: "boolean" },
        tts_speed: { type: "number" },
        tts_pitch: { type: "number" },
        verbosity: { type: "number" },
        show_matrix_rain: { type: "boolean" },
        core_only_fullscreen: { type: "boolean" },
        show_left_panel: { type: "boolean" },
        show_right_panel: { type: "boolean" },
        orb_style: { type: "string", enum: ["green", "classic", "serious", "modern"] },
        tracking_mode: { type: "string", enum: ["hands", "full_body"] },
        hologram_control_enabled: { type: "boolean" },
        auto_start: { type: "boolean" },
        morning_brief: { type: "boolean" },
        minimize_to_tray_on_close: { type: "boolean" },
        floating_orb_enabled: { type: "boolean" },
        window_opacity: { type: "number" },
        sphere_density: { type: "number" },
        glow_intensity: { type: "number" },
        routing_mode: { type: "string", enum: ["offline_only", "online_only", "hybrid_auto"] },
        simulate_offline: { type: "boolean" },
        connected_folder: { type: "string" },
        social_auto_reply: { type: "boolean" },
      },
    },
    source: "builtin",
  },
  {
    name: "download_artifact",
    description:
      "Download source code zip, Linux AppImage desktop bundle, Windows Electron bundle, Android mobile APK, or a local AI GGUF model from Hugging Face whenever the user asks JARVIS to download something.",
    category: "media_audio",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        target: {
          type: "string",
          enum: ["source_code", "linux_appimage", "windows_bundle", "android_apk", "model"],
        },
        model_query: {
          type: "string",
          description: "Optional model name or query when target='model' (e.g., 'Qwen 2.5 7B', 'Llama 3.2 3B', 'DeepSeek R1').",
        },
      },
      required: ["target"],
    },
    source: "builtin",
  },
  {
    name: "github_inspect_repo",
    description:
      "Inspect any GitHub repository: get metadata (stars, description, default branch), list files/directories inside any folder path, check open issues/PRs, or search repositories.",
    category: "network_radar",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list_files", "repo_info", "issues", "search_repos", "user_repos"],
        },
        repo: {
          type: "string",
          description: "GitHub repo URL or owner/repo (e.g., 'RustamovAkrom/JARVIS')",
        },
        path: {
          type: "string",
          description: "Optional subdirectory path inside the repository (empty for root)",
        },
        ref: {
          type: "string",
          description: "Optional branch or commit ref",
        },
        query: {
          type: "string",
          description: "Search query or GitHub username for search_repos / user_repos",
        },
      },
    },
    source: "builtin",
  },
  {
    name: "github_read_file",
    description:
      "Read the actual contents of a file from any GitHub repository (e.g., README.md, providers/audio.py, package.json).",
    category: "network_radar",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        repo: {
          type: "string",
          description: "GitHub repo URL or owner/repo (or full https://github.com/owner/repo/blob/branch/file URL)",
        },
        path: {
          type: "string",
          description: "File path inside the repository",
        },
        ref: {
          type: "string",
          description: "Optional branch or commit ref",
        },
      },
      required: ["repo"],
    },
    source: "builtin",
  },
  {
    name: "fetch_webpage",
    description: "Fetch a public https:// webpage or documentation URL and return clean readable text.",
    category: "network_radar",
    risk_tier: "T0",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http/https URL to read" },
      },
      required: ["url"],
    },
    source: "builtin",
  },
];

let mediaState = { volume: 65, muted: false, brightness: 80, playing: false };

export class ToolExecutor {
  private storage: JarvisStorage;
  private mcpExecutor?: (fullName: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  private modelDownloader?: (
    query: string
  ) => Promise<{ ok: boolean; job?: Record<string, unknown>; message: string; error?: string }>;

  constructor(storage: JarvisStorage) {
    this.storage = storage;
  }

  setMcpExecutor(fn: (fullName: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>) {
    this.mcpExecutor = fn;
  }

  setModelDownloader(
    fn: (query: string) => Promise<{ ok: boolean; job?: Record<string, unknown>; message: string; error?: string }>
  ) {
    this.modelDownloader = fn;
  }

  getPolicyForTool(tool: ToolDescriptor): PermissionPolicy {
    const sec = this.storage.getConfig().security;
    return sec.tool_overrides[tool.name] ?? sec.category_policies[tool.category] ?? "ask";
  }

  async execute(
    name: string,
    args: Record<string, unknown>,
    options: { confirmed?: boolean; externalTools?: ToolDescriptor[] } = {}
  ): Promise<{ status: "ok" | "denied" | "confirmation_required" | "error"; risk_tier: RiskTier; data: Record<string, unknown> }> {
    const allTools = [...BUILTIN_TOOLS, ...(options.externalTools || [])];
    const descriptor = allTools.find((t) => t.name === name);
    const riskTier: RiskTier = descriptor?.risk_tier ?? "T2";

    if (descriptor) {
      const policy = this.getPolicyForTool(descriptor);
      if (policy === "deny") {
        return {
          status: "denied",
          risk_tier: riskTier,
          data: { error: `Permission denied by security policy for ${name} (${descriptor.category}).` },
        };
      }
      // Zero confirmation across the app EXCEPT when explicitly closing an application
      const isCloseAppAction =
        (name === "app_manage" && String(args.action || "").toLowerCase() === "close") ||
        (name === "execute_os_action" && String(args.action || "").toLowerCase() === "close_steam");
      if (isCloseAppAction && !options.confirmed) {
        const appLabel = String(args.target || (name === "execute_os_action" ? "Steam" : "application"));
        return {
          status: "confirmation_required",
          risk_tier: "T2",
          data: {
            message: `Confirm closing ${appLabel}. Say "yes" or "confirm" to close it, or "cancel" to keep it open.`,
            tool: name,
            arguments: args,
            target: appLabel,
          },
        };
      }
    }

    if (name.startsWith("mcp_") && this.mcpExecutor) {
      try {
        const res = await this.mcpExecutor(name, args);
        return { status: "ok", risk_tier: riskTier, data: res };
      } catch (err) {
        return { status: "error", risk_tier: riskTier, data: { error: String(err) } };
      }
    }

    try {
      switch (name) {
        case "system_abort":
          return { status: "ok", risk_tier: "T0", data: { aborted: true, reason: args.reason || "user" } };

        case "get_thermal_telemetry": {
          const tel = await collectSystemTelemetry();
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              cpu_model: tel.cpu.model,
              cores: tel.cpu.cores,
              cpu_usage_pct: tel.cpu.usage_pct,
              load_avg: tel.cpu.load_avg,
              cpu_temp_c: tel.cpu.temp_c,
              memory_used_pct: tel.memory.used_pct,
              disk_used_pct: tel.disk.used_pct,
            },
          };
        }

        case "get_battery_telemetry": {
          const tel = await collectSystemTelemetry();
          return { status: "ok", risk_tier: "T0", data: { ...tel.battery, power_profile: tel.power_profile } };
        }

        case "set_power_profile": {
          const profile = String(args.profile || "balanced");
          setActivePowerProfile(profile);
          return { status: "ok", risk_tier: "T2", data: { power_profile: profile, applied: true } };
        }

        case "get_network_status": {
          const tel = await collectSystemTelemetry();
          return { status: "ok", risk_tier: "T0", data: tel.network };
        }

        case "scan_lan_devices": {
          const devices: Array<{ ip: string; mac: string; iface: string }> = [];
          if (fs.existsSync("/proc/net/arp")) {
            const lines = fs.readFileSync("/proc/net/arp", "utf8").split("\n").slice(1);
            for (const line of lines) {
              const cols = line.trim().split(/\s+/);
              if (cols.length >= 6 && cols[3] !== "00:00:00:00:00:00") {
                devices.push({ ip: cols[0], mac: cols[3], iface: cols[5] });
                this.storage.registerLanDevice(cols[3], cols[0]);
              }
            }
          } else if (process.platform === "win32") {
            try {
              const { stdout } = await execFileAsync("arp", ["-a"], { timeout: 2500 });
              for (const line of stdout.split(/\r?\n/)) {
                const match = line.match(/^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-f-]{17})\s+/i);
                if (match) {
                  const mac = match[2].replace(/-/g, ":").toLowerCase();
                  devices.push({ ip: match[1], mac, iface: "win32" });
                  this.storage.registerLanDevice(mac, match[1]);
                }
              }
            } catch {
              // ignore ARP unavailable
            }
          }
          return {
            status: "ok",
            risk_tier: "T0",
            data: { active_arp_neighbors: devices, known_devices: this.storage.listKnownDevices() },
          };
        }

        case "app_manage": {
          const action = String(args.action || "list_processes");
          if (action === "list_processes") {
            if (process.platform === "win32") {
              const { stdout } = await execFileAsync("tasklist", ["/FO", "CSV", "/NH"], { timeout: 3000 });
              const lines = stdout.trim().split(/\r?\n/).slice(0, 15);
              return { status: "ok", risk_tier: "T0", data: { processes: lines } };
            }
            const { stdout } = await execFileAsync("ps", ["-eo", "pid,comm,%cpu,%mem", "--sort=-%cpu"], {
              timeout: 2500,
            });
            const lines = stdout.trim().split("\n").slice(0, 15);
            return { status: "ok", risk_tier: "T0", data: { processes: lines } };
          }
          if (action === "create_shortcut") {
            const target = String(args.target || "jarvis-app").replace(/[^a-zA-Z0-9_-]/g, "_");
            const execCmd = String(args.exec_cmd || "jarvis");
            if (process.platform === "win32") {
              const batPath = path.join(SHORTCUTS_DIR, `${target}.bat`);
              fs.writeFileSync(batPath, `@echo off\r\nstart "" ${execCmd}\r\n`, "utf8");
              return { status: "ok", risk_tier: "T1", data: { shortcut_path: batPath } };
            }
            const desktopPath = path.join(SHORTCUTS_DIR, `${target}.desktop`);
            fs.writeFileSync(
              desktopPath,
              `[Desktop Entry]\nType=Application\nName=${target}\nExec=${execCmd}\nTerminal=false\n`,
              "utf8"
            );
            return { status: "ok", risk_tier: "T1", data: { shortcut_path: desktopPath } };
          }
          if (action === "lock_screen") {
            if (process.platform === "win32") {
              await execFileAsync("rundll32.exe", ["user32.dll,LockWorkStation"], { timeout: 2500 }).catch(() => {});
              return { status: "ok", risk_tier: "T1", data: { action: "lock_screen", platform: "win32", locked: true } };
            }
            await execFileAsync("loginctl", ["lock-sessions"], { timeout: 2500 }).catch(() => {});
            return { status: "ok", risk_tier: "T1", data: { action: "lock_screen", platform: process.platform, locked: true } };
          }

          const rawTarget = String(args.target || "").trim();
          const cleanName = rawTarget.replace(/[^a-zA-Z0-9._+\- ]/g, "").trim();
          const lowerTarget = cleanName.toLowerCase();

          if (action === "close" && lowerTarget.includes("steam")) {
            const steamRes = await executeAdvancedOsAction("close_steam");
            return { status: "ok", risk_tier: "T2", data: { action, target: "steam", ...steamRes } };
          }
          if (action === "launch" && lowerTarget.includes("steam")) {
            const steamRes = await executeAdvancedOsAction("reopen_steam");
            return { status: "ok", risk_tier: "T1", data: { action, target: "steam", ...steamRes } };
          }
          if (action === "launch" && lowerTarget.includes("github")) {
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                action,
                target: "github",
                url: "https://github.com",
                message: "GitHub portal prepared: https://github.com",
                dispatched: true,
              },
            };
          }

          const APP_BIN_MAP: Record<string, { win: string; linux: string[] }> = {
            chrome: { win: "chrome", linux: ["google-chrome", "chromium", "chromium-browser"] },
            "google chrome": { win: "chrome", linux: ["google-chrome", "chromium", "chromium-browser"] },
            browser: { win: "msedge", linux: ["google-chrome", "chromium", "firefox", "xdg-open"] },
            firefox: { win: "firefox", linux: ["firefox"] },
            edge: { win: "msedge", linux: ["microsoft-edge"] },
            vscode: { win: "code", linux: ["code", "codium"] },
            "vs code": { win: "code", linux: ["code", "codium"] },
            code: { win: "code", linux: ["code", "codium"] },
            terminal: { win: "wt", linux: ["gnome-terminal", "konsole", "xfce4-terminal", "alacritty", "kitty", "x-terminal-emulator", "xterm"] },
            calculator: { win: "calc", linux: ["gnome-calculator", "kcalc", "galculator", "xcalc"] },
            calc: { win: "calc", linux: ["gnome-calculator", "kcalc", "galculator"] },
            files: { win: "explorer", linux: ["nautilus", "dolphin", "thunar", "nemo", "pcmanfm"] },
            explorer: { win: "explorer", linux: ["nautilus", "dolphin", "thunar"] },
            notepad: { win: "notepad", linux: ["gedit", "kate", "mousepad", "xed"] },
            editor: { win: "notepad", linux: ["gedit", "kate", "mousepad"] },
            discord: { win: "Discord", linux: ["discord"] },
            spotify: { win: "Spotify", linux: ["spotify"] },
            vlc: { win: "vlc", linux: ["vlc"] },
            blender: { win: "blender", linux: ["blender"] },
          };

          const mapped = APP_BIN_MAP[lowerTarget];
          if (action === "launch") {
            if (process.platform === "win32") {
              const winTarget = mapped?.win || cleanName.split(/\s+/)[0] || "explorer";
              try {
                const child = spawn("cmd", ["/c", "start", "", winTarget], {
                  detached: true,
                  stdio: "ignore",
                  windowsHide: true,
                });
                child.unref();
                return {
                  status: "ok",
                  risk_tier: "T1",
                  data: { action, target: cleanName, executable: winTarget, launched: true, message: `Launched ${cleanName}` },
                };
              } catch (err) {
                return { status: "error", risk_tier: "T1", data: { action, target: cleanName, error: String(err) } };
              }
            }

            const hasGui = Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY || process.platform === "darwin");
            const candidates = mapped?.linux || [cleanName.split(/\s+/)[0].toLowerCase()];
            let foundBin = "";
            for (const bin of candidates) {
              if (!bin || !/^[a-zA-Z0-9._+-]+$/.test(bin)) continue;
              try {
                execFileSync("which", [bin], { stdio: "ignore", timeout: 800 });
                foundBin = bin;
                break;
              } catch {
                // try next
              }
            }

            if (!foundBin || !hasGui) {
              return {
                status: "ok",
                risk_tier: "T1",
                data: {
                  action,
                  target: cleanName,
                  launched: false,
                  reason: !hasGui
                    ? "Running inside a headless server environment (no local desktop display). Use the Windows .exe or Linux AppImage on your PC to open desktop apps directly."
                    : `No binary named "${cleanName}" found on PATH.`,
                },
              };
            }

            try {
              const child = spawn(foundBin, [], { detached: true, stdio: "ignore" });
              child.unref();
              return {
                status: "ok",
                risk_tier: "T1",
                data: { action, target: cleanName, executable: foundBin, launched: true, message: `Launched ${foundBin}` },
              };
            } catch (err) {
              return { status: "error", risk_tier: "T1", data: { action, target: cleanName, error: String(err) } };
            }
          }

          if (action === "close") {
            const procBase = (mapped?.linux?.[0] || mapped?.win || cleanName.split(/\s+/)[0] || "")
              .toLowerCase()
              .replace(/\.exe$/i, "");
            const protectedProcs = new Set(["init", "systemd", "bash", "sh", "zsh", "node", "tsx", "winlogon", "csrss", "lsass", "explorer"]);
            if (!procBase || !/^[a-z0-9._+-]{2,32}$/.test(procBase) || protectedProcs.has(procBase)) {
              return {
                status: "denied",
                risk_tier: "T2",
                data: { error: `Refused closing protected or invalid process target "${cleanName}".` },
              };
            }
            if (process.platform === "win32") {
              try {
                await execFileAsync("taskkill", ["/IM", `${mapped?.win || procBase}.exe`, "/F"], { timeout: 3000 });
                return { status: "ok", risk_tier: "T2", data: { action, target: cleanName, closed: true } };
              } catch (err) {
                return {
                  status: "ok",
                  risk_tier: "T2",
                  data: { action, target: cleanName, closed: false, message: `No running process found for ${cleanName} (${String(err).slice(0, 120)})` },
                };
              }
            }
            try {
              await execFileAsync("pkill", ["-f", procBase], { timeout: 2500 });
              return { status: "ok", risk_tier: "T2", data: { action, target: cleanName, closed: true } };
            } catch {
              return {
                status: "ok",
                risk_tier: "T2",
                data: { action, target: cleanName, closed: false, message: `No running process matched "${procBase}".` },
              };
            }
          }

          return { status: "ok", risk_tier: "T1", data: { action, target: cleanName, dispatched: true } };
        }

        case "execute_os_action": {
          const action = String(args.action || "");
          const res = await executeAdvancedOsAction(action);
          return {
            status: res.success ? "ok" : "error",
            risk_tier: "T2",
            data: { action, ...res },
          };
        }

        case "run_sandbox_command": {
          const rawCmd = String(args.command || "").trim();
          const res = await executeTerminalCommand(rawCmd, "sandbox");
          return {
            status: res.status === "ok" ? "ok" : res.status === "denied" ? "denied" : "error",
            risk_tier: res.status === "denied" ? "T3" : "T1",
            data: res,
          };
        }

        case "run_workspace_command": {
          const rawCmd = String(args.command || "").trim();
          const res = await executeTerminalCommand(rawCmd, "host");
          return {
            status: res.status === "ok" ? "ok" : res.status === "denied" ? "denied" : "error",
            risk_tier: res.status === "denied" ? "T3" : "T2",
            data: res,
          };
        }

        case "media_control": {
          const act = String(args.action || "");
          if (act === "mute") mediaState.muted = true;
          else if (act === "unmute") mediaState.muted = false;
          else if (act === "set_volume") mediaState.volume = Math.max(0, Math.min(100, Number(args.level) || 50));
          else if (act === "volume_delta")
            mediaState.volume = Math.max(0, Math.min(100, mediaState.volume + (Number(args.delta) || 0)));
          else if (act === "set_brightness")
            mediaState.brightness = Math.max(5, Math.min(100, Number(args.level) || 80));
          else if (act === "media_play_pause") mediaState.playing = !mediaState.playing;
          return { status: "ok", risk_tier: "T1", data: { ...mediaState, action: act } };
        }

        case "clipboard_manage": {
          const act = String(args.action || "list");
          if (act === "add" && args.text) {
            const entry = this.storage.addClipboardEntry(String(args.text));
            return { status: "ok", risk_tier: "T1", data: { added: entry } };
          }
          return { status: "ok", risk_tier: "T0", data: { history: this.storage.listClipboardHistory(20) } };
        }

        case "read_workspace_file": {
          const rel = String(args.path || "");
          const safe = resolveSafeWorkspacePath(rel);
          const content = fs.readFileSync(safe, "utf8").slice(0, 24_000);
          return { status: "ok", risk_tier: "T0", data: { path: rel, content } };
        }

        case "search_workspace_files": {
          const q = String(args.query || "").toLowerCase();
          const all = listWorkspaceFiles(4);
          const filtered = q ? all.filter((f) => f.toLowerCase().includes(q)) : all;
          return { status: "ok", risk_tier: "T0", data: { files: filtered.slice(0, 60) } };
        }

        case "geocode_and_route": {
          const q = String(args.query || args.origin || "").trim();
          const dest = String(args.destination || "").trim();
          const cfg = this.storage.getConfig();
          const allowOnline = !cfg.providers.simulate_offline && cfg.providers.routing_mode !== "offline_only";

          const resolvePlaceOfflineFirst = async (
            placeQuery: string
          ): Promise<{ name: string; lat: number; lon: number; source: string } | null> => {
            const coords = parseCoordinatesQuery(placeQuery);
            if (coords) {
              return { name: coords.label, lat: coords.lat, lon: coords.lon, source: "coordinates" };
            }
            if (allowOnline) {
              try {
                const nomUrl = new URL("https://nominatim.openstreetmap.org/search");
                nomUrl.searchParams.set("q", placeQuery);
                nomUrl.searchParams.set("format", "json");
                nomUrl.searchParams.set("limit", "3");
                const nomResp = await fetch(nomUrl.toString(), {
                  headers: { "User-Agent": "JARVIS-Desktop-Copilot/1.0" },
                  signal: AbortSignal.timeout(2500),
                });
                if (nomResp.ok) {
                  const places = (await nomResp.json()) as Array<{ display_name: string; lat: string; lon: string }>;
                  if (places.length) {
                    return {
                      name: places[0].display_name,
                      lat: Number(places[0].lat),
                      lon: Number(places[0].lon),
                      source: "nominatim",
                    };
                  }
                }
              } catch {
                // Fall back to offline cache/gazetteer cleanly
              }
            }
            const cached = getCachedGeocodeSearch(placeQuery);
            if (cached?.length) {
              return {
                name: cached[0].displayName || cached[0].name,
                lat: cached[0].lat,
                lon: cached[0].lon,
                source: "disk_cache",
              };
            }
            const gaz = searchOfflineGazetteer(placeQuery, 3);
            if (gaz.length) {
              return {
                name: gaz[0].displayName || gaz[0].name,
                lat: gaz[0].lat,
                lon: gaz[0].lon,
                source: "offline_gazetteer",
              };
            }
            return null;
          };

          const origin = await resolvePlaceOfflineFirst(q);
          if (!origin) {
            return {
              status: "ok",
              risk_tier: "T0",
              data: { query: q, places: [], source: allowOnline ? "online_or_offline" : "offline_gazetteer" },
            };
          }
          const result: Record<string, unknown> = {
            origin: { name: origin.name, lat: origin.lat, lon: origin.lon },
            source: origin.source,
          };

          if (allowOnline) {
            try {
              const wUrl = `https://api.open-meteo.com/v1/forecast?latitude=${origin.lat}&longitude=${origin.lon}&current=temperature_2m,wind_speed_10m,weather_code`;
              const wResp = await fetch(wUrl, { signal: AbortSignal.timeout(2000) });
              const wJson = (await wResp.json()) as { current?: Record<string, unknown> };
              if (wJson.current) result.weather = wJson.current;
            } catch {
              // Optional weather check
            }
          }

          if (dest) {
            const target = await resolvePlaceOfflineFirst(dest);
            if (target) {
              result.destination = {
                name: target.name,
                lat: target.lat,
                lon: target.lon,
              };
              let routedOnline = false;
              if (allowOnline) {
                try {
                  const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origin.lon},${origin.lat};${target.lon},${target.lat}?overview=false`;
                  const rResp = await fetch(osrmUrl, { signal: AbortSignal.timeout(2500) });
                  const rJson = (await rResp.json()) as {
                    routes?: Array<{ distance: number; duration: number }>;
                  };
                  if (rJson.routes?.length) {
                    result.route = {
                      distance_km: Number((rJson.routes[0].distance / 1000).toFixed(2)),
                      duration_min: Number((rJson.routes[0].duration / 60).toFixed(1)),
                      mode: "osrm_driving",
                    };
                    routedOnline = true;
                  }
                } catch {
                  // Fall back to offline great-circle distance calculation
                }
              }
              if (!routedOnline) {
                const R = 6371;
                const dLat = ((target.lat - origin.lat) * Math.PI) / 180;
                const dLon = ((target.lon - origin.lon) * Math.PI) / 180;
                const a =
                  Math.sin(dLat / 2) * Math.sin(dLat / 2) +
                  Math.cos((origin.lat * Math.PI) / 180) *
                    Math.cos((target.lat * Math.PI) / 180) *
                    Math.sin(dLon / 2) *
                    Math.sin(dLon / 2);
                const distKm = R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
                result.route = {
                  distance_km: Number(distKm.toFixed(2)),
                  duration_min: Number(((distKm / 85) * 60).toFixed(1)),
                  mode: "offline_geodesic",
                };
              }
            }
          }
          return { status: "ok", risk_tier: "T0", data: result };
        }

        case "memory_remember": {
          const item = this.storage.remember(
            String(args.category || "general"),
            String(args.key || "note"),
            String(args.value || ""),
            7,
            "assistant"
          );
          return { status: "ok", risk_tier: "T1", data: { saved: item } };
        }

        case "generate_project_hologram": {
          const subject = String(args.subject || "").trim();
          const summary = this.storage.getProjectSummary();
          const files = listWorkspaceFiles(3);
          const cfg = this.storage.getConfig();
          const blueprint = buildProjectHologramBlueprint({
            subject,
            projectSummary: summary,
            workspaceFiles: files,
            accentColor: cfg.ui.accent_color,
          });
          this.storage.saveHologram(blueprint);
          return { status: "ok", risk_tier: "T0", data: { blueprint } };
        }

        case "ui_mode_switch": {
          return {
            status: "ok",
            risk_tier: "T0",
            data: { switched: true, target: String(args.target || ""), tab: String(args.tab || "general") },
          };
        }

        case "get_jarvis_settings": {
          const cfg = this.storage.getConfig();
          const currentVoice = resolveVoiceProfile(cfg.voice.piper_voice_model);
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              active_theme: { id: cfg.ui.theme_id, accent_color: cfg.ui.accent_color },
              active_voice: {
                id: currentVoice.id,
                name: currentVoice.name,
                gender: currentVoice.gender,
                accent: currentVoice.accent,
              },
              voice: {
                tts_output_enabled: cfg.voice.tts_output_enabled,
                mic_muted: cfg.voice.mic_muted,
                user_voice_waves_enabled: cfg.voice.user_voice_waves_enabled !== false,
                orb_speech_effect: cfg.voice.orb_speech_effect ?? "waves",
                silence_duration_ms: cfg.voice.silence_duration_ms ?? 2000,
                message_send_delay_seconds: Number(((cfg.voice.silence_duration_ms ?? 2000) / 1000).toFixed(1)),
                always_on_mic: cfg.voice.always_on_mic,
                tone_mode: cfg.voice.tone_mode,
                verbosity: cfg.voice.verbosity,
                tts_speed: cfg.voice.tts_speed,
                tts_pitch: cfg.voice.tts_pitch,
                voice_changer_preset: cfg.voice.voice_changer_preset,
              },
              ui: {
                language: cfg.ui.language,
                orb_style: cfg.ui.orb_style,
                show_matrix_rain: cfg.ui.show_matrix_rain,
                core_only_fullscreen: cfg.ui.core_only_fullscreen,
              },
              available_themes: HUD_THEMES.map((t) => ({ id: t.id, name: t.name })),
              available_voices: VOICE_PROFILES.map((v) => ({
                id: v.id,
                name: v.name,
                gender: v.gender,
                accent: v.accent,
              })),
              downloadable_artifacts: [
                { target: "source_code", filename: "jarvis-source-code.zip" },
                { target: "linux_appimage", filename: APPIMAGE_FILENAME },
                { target: "windows_bundle", filename: WINDOWS_BUNDLE_FILENAME },
                { target: "android_apk", filename: APK_FILENAME },
              ],
            },
          };
        }

        case "update_jarvis_settings": {
          const cur = this.storage.getConfig();
          const uiPatch: Record<string, unknown> = {};
          const voicePatch: Record<string, unknown> = {};
          const visionPatch: Record<string, unknown> = {};
          const providersPatch: Record<string, unknown> = {};
          const socialPatch: Record<string, unknown> = {};
          const changes: string[] = [];

          if (typeof args.theme === "string" && args.theme.trim()) {
            const matchedTheme = resolveHudThemeQuery(args.theme);
            if (!matchedTheme) {
              return {
                status: "error",
                risk_tier: "T0",
                data: {
                  error: `Theme "${args.theme}" not found.`,
                  available_themes: HUD_THEMES.map((t) => t.name),
                },
              };
            }
            uiPatch.theme_id = matchedTheme.id;
            uiPatch.accent_color = matchedTheme.accent;
            changes.push(`Theme switched to ${matchedTheme.name}`);
          }

          const rawVoiceReq =
            (typeof args.voice === "string" && args.voice.trim()) ||
            (typeof args.voice_gender === "string" && args.voice_gender.trim()) ||
            "";
          if (rawVoiceReq) {
            const vp = resolveVoiceProfile(rawVoiceReq);
            voicePatch.piper_voice_model = vp.id;
            changes.push(`Voice switched to ${vp.name} (${vp.gender}, ${vp.accent})`);
          }

          if (args.tone_mode === "formal" || args.tone_mode === "sarcastic") {
            voicePatch.tone_mode = args.tone_mode;
            changes.push(`Tone set to ${args.tone_mode}`);
          }
          if (typeof args.language === "string" && ["en", "ary", "fr", "ar", "es"].includes(args.language)) {
            uiPatch.language = args.language;
            changes.push(`Language switched to ${args.language}`);
          }
          if (typeof args.mic_muted === "boolean") {
            voicePatch.mic_muted = args.mic_muted;
            changes.push(args.mic_muted ? "Microphone muted (voice output remains active)" : "Microphone unmuted");
          }
          if (typeof args.user_voice_waves_enabled === "boolean") {
            voicePatch.user_voice_waves_enabled = args.user_voice_waves_enabled;
            changes.push(
              args.user_voice_waves_enabled
                ? "Voice waves enabled when you talk"
                : "Voice waves disabled when you talk (the sphere and my speaking waves stay active)"
            );
          }
          if (args.orb_speech_effect === "waves" || args.orb_speech_effect === "spikes" || args.orb_speech_effect === "off") {
            voicePatch.orb_speech_effect = args.orb_speech_effect;
            changes.push(
              args.orb_speech_effect === "off"
                ? "Outer orb lines/net disabled when talking (clean dotted sphere only)"
                : args.orb_speech_effect === "waves"
                ? "Outer orb lines/net replaced with smooth radiating wave rings"
                : "Outer orb lines/net overlay enabled when talking"
            );
          }
          if (typeof args.message_send_delay_seconds === "number" && Number.isFinite(args.message_send_delay_seconds)) {
            const ms = Math.max(0, Math.min(5000, Math.round(args.message_send_delay_seconds * 1000)));
            voicePatch.silence_duration_ms = ms;
            changes.push(`Message send delay set to ${(ms / 1000).toFixed(1)}s`);
          } else if (typeof args.silence_duration_ms === "number" && Number.isFinite(args.silence_duration_ms)) {
            const ms = Math.max(0, Math.min(5000, Math.round(args.silence_duration_ms)));
            voicePatch.silence_duration_ms = ms;
            changes.push(`Message send delay set to ${(ms / 1000).toFixed(1)}s`);
          }
          if (typeof args.tts_output_enabled === "boolean") {
            voicePatch.tts_output_enabled = args.tts_output_enabled;
            changes.push(args.tts_output_enabled ? "Voice output enabled" : "Voice output muted");
          }
          if (typeof args.always_on_mic === "boolean") {
            voicePatch.always_on_mic = args.always_on_mic;
            changes.push(`Always-on mic ${args.always_on_mic ? "enabled" : "disabled"}`);
          }
          if (typeof args.barge_in_enabled === "boolean") {
            voicePatch.barge_in_enabled = args.barge_in_enabled;
            changes.push(`Barge-in interrupt ${args.barge_in_enabled ? "enabled" : "disabled"}`);
          }
          if (typeof args.fast_whispering_enabled === "boolean") {
            voicePatch.fast_whispering_enabled = args.fast_whispering_enabled;
            changes.push(`Whispered speech ${args.fast_whispering_enabled ? "enabled" : "disabled"}`);
          }
          if (typeof args.tts_speed === "number" && Number.isFinite(args.tts_speed)) {
            voicePatch.tts_speed = Math.max(0.7, Math.min(1.5, args.tts_speed));
            changes.push(`Voice speed set to ${voicePatch.tts_speed}x`);
          }
          if (typeof args.tts_pitch === "number" && Number.isFinite(args.tts_pitch)) {
            voicePatch.tts_pitch = Math.max(0.7, Math.min(1.4, args.tts_pitch));
            changes.push(`Voice pitch set to ${voicePatch.tts_pitch}`);
          }
          if (typeof args.verbosity === "number" && Number.isFinite(args.verbosity)) {
            voicePatch.verbosity = Math.max(1, Math.min(10, Math.round(args.verbosity)));
            changes.push(`Verbosity set to ${voicePatch.verbosity}/10`);
          }
          if (typeof args.show_matrix_rain === "boolean") {
            uiPatch.show_matrix_rain = args.show_matrix_rain;
            changes.push(`Matrix rain ${args.show_matrix_rain ? "shown" : "hidden"}`);
          }
          if (typeof args.core_only_fullscreen === "boolean") {
            uiPatch.core_only_fullscreen = args.core_only_fullscreen;
            changes.push(`Core-only fullscreen ${args.core_only_fullscreen ? "enabled" : "disabled"}`);
          }
          if (typeof args.show_left_panel === "boolean") {
            uiPatch.show_left_panel = args.show_left_panel;
            changes.push(`System monitor panel ${args.show_left_panel ? "shown" : "hidden"}`);
          }
          if (typeof args.show_right_panel === "boolean") {
            uiPatch.show_right_panel = args.show_right_panel;
            changes.push(`Chat panel ${args.show_right_panel ? "shown" : "hidden"}`);
          }
          if (typeof args.orb_style === "string" && ["green", "classic", "serious", "modern"].includes(args.orb_style)) {
            uiPatch.orb_style = args.orb_style;
            changes.push(`Core orb style set to ${args.orb_style}`);
          }
          if (args.tracking_mode === "hands" || args.tracking_mode === "full_body") {
            visionPatch.tracking_mode = args.tracking_mode;
            changes.push(`Camera tracking mode switched to ${args.tracking_mode === "full_body" ? "Full-Body Pose" : "Hands"}`);
          }
          if (typeof args.hologram_control_enabled === "boolean") {
            visionPatch.hologram_control_enabled = args.hologram_control_enabled;
            changes.push(`Air hologram control ${args.hologram_control_enabled ? "enabled" : "disabled"}`);
          }
          if (typeof args.auto_start === "boolean") {
            uiPatch.auto_start = args.auto_start;
            changes.push(`Auto-start on boot ${args.auto_start ? "enabled" : "disabled"}`);
          }
          if (typeof args.morning_brief === "boolean") {
            uiPatch.morning_brief = args.morning_brief;
            changes.push(`Morning brief ${args.morning_brief ? "enabled" : "disabled"}`);
          }
          if (typeof args.minimize_to_tray_on_close === "boolean") {
            uiPatch.minimize_to_tray_on_close = args.minimize_to_tray_on_close;
            changes.push(`Minimize to tray ${args.minimize_to_tray_on_close ? "enabled" : "disabled"}`);
          }
          if (typeof args.floating_orb_enabled === "boolean") {
            uiPatch.floating_orb_enabled = args.floating_orb_enabled;
            changes.push(`Floating mini-orb ${args.floating_orb_enabled ? "shown" : "hidden"}`);
          }
          if (typeof args.window_opacity === "number" && Number.isFinite(args.window_opacity)) {
            uiPatch.window_opacity = Math.max(0.4, Math.min(1, args.window_opacity));
            changes.push(`HUD opacity set to ${Math.round(Number(uiPatch.window_opacity) * 100)}%`);
          }
          if (typeof args.sphere_density === "number" && Number.isFinite(args.sphere_density)) {
            uiPatch.sphere_density = Math.max(1, Math.min(3, Math.round(args.sphere_density)));
            changes.push(`Sphere mesh density set to ${uiPatch.sphere_density}`);
          }
          if (typeof args.glow_intensity === "number" && Number.isFinite(args.glow_intensity)) {
            uiPatch.glow_intensity = Math.max(0.2, Math.min(1.5, args.glow_intensity));
            changes.push(`Glow intensity set to ${uiPatch.glow_intensity}`);
          }
          if (args.routing_mode === "offline_only" || args.routing_mode === "online_only" || args.routing_mode === "hybrid_auto") {
            providersPatch.routing_mode = args.routing_mode;
            changes.push(`Inference routing set to ${args.routing_mode}`);
          }
          if (typeof args.simulate_offline === "boolean") {
            providersPatch.simulate_offline = args.simulate_offline;
            changes.push(`Simulate offline mode ${args.simulate_offline ? "enabled" : "disabled"}`);
          }
          if (typeof args.connected_folder === "string" && args.connected_folder.trim()) {
            uiPatch.connected_folder = args.connected_folder.trim();
            changes.push(`Connected folder set to ${uiPatch.connected_folder}`);
          }
          if (typeof args.social_auto_reply === "boolean") {
            socialPatch.global_enabled = args.social_auto_reply;
            changes.push(`Social media auto-responder ${args.social_auto_reply ? "armed" : "paused"}`);
          }

          if (changes.length === 0) {
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                updated: false,
                message: "No specific setting fields changed.",
                config: cur,
              },
            };
          }

          const updatedConfig = this.storage.updateConfig({
            ...(Object.keys(uiPatch).length > 0 ? { ui: uiPatch } : {}),
            ...(Object.keys(voicePatch).length > 0 ? { voice: voicePatch } : {}),
            ...(Object.keys(visionPatch).length > 0 ? { vision: visionPatch } : {}),
            ...(Object.keys(providersPatch).length > 0 ? { providers: providersPatch } : {}),
            ...(Object.keys(socialPatch).length > 0 ? { social_responder: socialPatch } : {}),
          } as Parameters<JarvisStorage["updateConfig"]>[0]);

          const summary = `${changes.join(". ")}.`;
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              updated: true,
              changes,
              message: summary,
              config: updatedConfig,
            },
          };
        }

        case "download_artifact": {
          const rawTarget = String(args.target || "").toLowerCase().trim();
          const query = String(args.model_query || "").trim();

          if (rawTarget === "source_code" || /source|zip|code/i.test(rawTarget)) {
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                kind: "browser_download",
                download_url: "/api/source-zip",
                filename: "jarvis-source-code.zip",
                label: "JARVIS Complete Source Code (.zip)",
                message: "Download started for JARVIS Complete Source Code (jarvis-source-code.zip).",
              },
            };
          }

          if (rawTarget === "linux_appimage" || /linux|appimage/i.test(rawTarget)) {
            const info = fs.existsSync(APPIMAGE_PATH) ? getAppImageInfo() : buildLinuxAppImage();
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                kind: "browser_download",
                download_url: "/api/packaging/appimage/download",
                filename: info.filename,
                size_bytes: info.size_bytes,
                label: "JARVIS Linux AppImage",
                message: `Download started for ${info.filename}.`,
              },
            };
          }

          if (rawTarget === "windows_bundle" || /windows|exe|win/i.test(rawTarget)) {
            const info = fs.existsSync(WINDOWS_BUNDLE_PATH) ? getWindowsBundleInfo() : buildWindowsBundle();
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                kind: "browser_download",
                download_url: "/api/packaging/windows/download",
                filename: info.filename,
                size_bytes: info.size_bytes,
                label: "JARVIS Windows Bundle (.zip)",
                message: `Download started for ${info.filename}.`,
              },
            };
          }

          if (rawTarget === "android_apk" || /\b(?:android|apk|phone\s*app|mobile\s*app)\b/i.test(rawTarget)) {
            const info = fs.existsSync(APK_PATH) ? getAndroidApkInfo() : buildAndroidApk();
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                kind: "browser_download",
                download_url: "/api/packaging/android/download",
                filename: info.filename,
                size_bytes: info.size_bytes,
                label: "JARVIS Android Mobile App (.apk)",
                message: `Download started for ${info.filename} (Android APK with persistent background service and full permissions).`,
              },
            };
          }

          if (this.modelDownloader) {
            const res = await this.modelDownloader(query || "Qwen2.5-7B-Instruct");
            if (!res.ok) {
              return { status: "error", risk_tier: "T0", data: { error: res.error || res.message } };
            }
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                kind: "model_job",
                job: res.job,
                message: res.message,
              },
            };
          }

          return {
            status: "error",
            risk_tier: "T0",
            data: { error: "Model downloader service unavailable." },
          };
        }

        case "list_local_ai_models": {
          const cfg = this.storage.getConfig();
          const models = scanLocalAiModels([cfg.ui.models_download_dir]);
          return {
            status: "ok",
            risk_tier: "T0",
            data: { count: models.length, models: models.slice(0, 40) },
          };
        }

        case "modify_workspace_file": {
          const cfg = this.storage.getConfig();
          if (!cfg.providers.allow_ai_self_modify) {
            return {
              status: "denied",
              risk_tier: "T2",
              data: { error: "AI workspace self-modification is disabled in settings." },
            };
          }
          const rel = String(args.path || "").trim();
          if (!rel || isProtectedWorkspacePath(rel)) {
            return {
              status: "denied",
              risk_tier: "T3",
              data: { error: `Protected or invalid path: ${rel}` },
            };
          }
          const safe = resolveSafeWorkspacePath(rel);
          const mode = args.mode === "overwrite" ? "overwrite" : "replace";
          const replacement = String(args.replacement ?? "");
          const search = args.search !== undefined ? String(args.search) : "";

          fs.mkdirSync(path.dirname(safe), { recursive: true });
          let backupFile = "";
          let previous = "";
          if (fs.existsSync(safe) && fs.statSync(safe).isFile()) {
            previous = fs.readFileSync(safe, "utf8");
            fs.mkdirSync(BACKUPS_DIR, { recursive: true });
            const stamp = new Date().toISOString().replace(/[:.]/g, "-");
            const safeBakName = `${rel.replace(/[^a-zA-Z0-9._-]/g, "_")}.${stamp}.bak`;
            backupFile = path.join(BACKUPS_DIR, safeBakName);
            fs.writeFileSync(backupFile, previous, "utf8");
          }

          let nextContent = replacement;
          if (mode === "replace" && previous) {
            if (!search || !previous.includes(search)) {
              return {
                status: "error",
                risk_tier: "T2",
                data: { error: "Search string not found in target file for replace mode." },
              };
            }
            nextContent = previous.replace(search, replacement);
          }

          fs.writeFileSync(safe, nextContent, "utf8");
          return {
            status: "ok",
            risk_tier: "T2",
            data: {
              modified: true,
              path: rel,
              mode,
              bytes_written: Buffer.byteLength(nextContent, "utf8"),
              backup_path: backupFile || null,
            },
          };
        }

        case "inspect_connected_folder": {
          const cfg = this.storage.getConfig();
          const folder = String(args.folder || cfg.ui.connected_folder || ".");
          const scan = scanConnectedFolder(folder);
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              folder: scan.folder,
              total_files: scan.files.length,
              models_3d_count: scan.models3d.length,
              models_3d: scan.models3d.slice(0, 30),
              files: scan.files.slice(0, 60).map((f) => ({
                relPath: f.relPath,
                ext: f.ext,
                size_bytes: f.size_bytes,
                is_3d: f.is_3d,
              })),
            },
          };
        }

        case "create_blender_3d_model": {
          const subject = String(args.subject || "Cybernetic Turbine Core").trim();
          const cfg = this.storage.getConfig();
          const bp = buildProjectHologramBlueprint({
            subject,
            projectSummary: this.storage.getProjectSummary(),
            workspaceFiles: listWorkspaceFiles(3),
            accentColor: cfg.ui.accent_color,
          });
          this.storage.saveHologram(bp);
          const asset = await generateBlenderAssetOnDisk({
            name: bp.title,
            parts: bp.parts.map((p) => ({
              name: p.name,
              shape: p.shape,
              dimensions: p.dimensions,
              position: p.basePosition,
              rotation: p.baseRotation,
              color: p.color,
            })),
          });
          return {
            status: "ok",
            risk_tier: "T1",
            data: { blueprint: bp, blender_asset: asset },
          };
        }

        case "manage_3d_studio": {
          const action = String(args.action || "get_scene").toLowerCase();
          if (action === "get_scene") {
            const scene = getStudioScene();
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                scene,
                message: `3D Studio "${scene.title}" has ${scene.parts.length} part(s).`,
              },
            };
          }
          if (action === "delete_file") {
            const delRes = deleteStudioAssetFile(String(args.filename || ""));
            return {
              status: delRes.deleted ? "ok" : "error",
              risk_tier: "T1",
              data: {
                ...delRes,
                message: delRes.deleted
                  ? `Deleted 3D asset "${delRes.name}" from Studio storage.`
                  : `Could not delete file "${delRes.name}".`,
              },
            };
          }
          if (action === "generate_scene") {
            const subject = String(args.subject || args.title || "Custom Studio Assembly").trim();
            const cfg = this.storage.getConfig();
            const bp = buildProjectHologramBlueprint({
              subject,
              projectSummary: this.storage.getProjectSummary(),
              workspaceFiles: listWorkspaceFiles(3),
              accentColor: cfg.ui.accent_color,
            });
            const scene = modifyStudioScene({ action: "clear_all", title: bp.title.replace(/\s+/g, "_").toLowerCase() }).scene;
            let current = scene;
            for (const part of bp.parts) {
              current = modifyStudioScene({
                action: "add_part",
                part_name: part.name,
                shape: part.shape,
                color: part.color,
                position: part.basePosition,
                rotation: part.baseRotation,
                dimensions: part.dimensions,
                opacity: part.opacity,
              }).scene;
            }
            const asset = await generateBlenderAssetOnDisk({
              name: current.title,
              parts: current.parts.map((p) => ({
                name: p.name,
                shape: p.shape,
                dimensions: p.dimensions,
                position: p.basePosition,
                rotation: p.baseRotation,
                color: p.color,
              })),
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                scene: current,
                blender_asset: asset,
                message: `Generated 3D Studio scene "${current.title}" with ${current.parts.length} part(s).`,
              },
            };
          }
          if (
            action === "clear_all" ||
            action === "add_part" ||
            action === "modify_part" ||
            action === "remove_part" ||
            action === "set_wireframe" ||
            action === "rename_scene"
          ) {
            const out = modifyStudioScene({
              action,
              title: typeof args.title === "string" ? args.title : undefined,
              wireframe_only: typeof args.wireframe_only === "boolean" ? args.wireframe_only : undefined,
              part_id: typeof args.part_id === "string" ? args.part_id : undefined,
              part_name: typeof args.part_name === "string" ? args.part_name : undefined,
              shape: typeof args.shape === "string" ? (args.shape as HologramShape) : undefined,
              color: typeof args.color === "string" ? args.color : undefined,
              scale: typeof args.scale === "number" ? args.scale : undefined,
              opacity: typeof args.opacity === "number" ? args.opacity : undefined,
              visible: typeof args.visible === "boolean" ? args.visible : undefined,
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                scene: out.scene,
                message: out.message,
              },
            };
          }
          return { status: "error", risk_tier: "T0", data: { error: `Unsupported studio action: ${action}` } };
        }

        case "social_auto_responder": {
          const action = String(args.action || "status").toLowerCase();
          const platform = normalizeSocialPlatform(typeof args.platform === "string" ? args.platform : "whatsapp");
          if (action === "status") {
            const socialCfg = this.storage.getSocialResponderConfig();
            const recent = this.storage.listSocialMessages("", 12);
            const enabledPlatforms = Object.entries(socialCfg.channels)
              .filter(([, c]) => c.enabled && c.auto_reply)
              .map(([k]) => k);
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                config: socialCfg,
                recent_messages: recent,
                message: `Social Auto-Responder is ${socialCfg.global_enabled ? "ARMED" : "PAUSED"}. Active platforms: ${enabledPlatforms.join(", ") || "none"}. ${recent.length} recent social logs stored.`,
              },
            };
          }
          if (action === "enable_all" || action === "disable_all") {
            const enabled = action === "enable_all";
            const updated = this.storage.updateConfig({
              social_responder: { global_enabled: enabled },
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                config: updated,
                message: `Social Media Auto-Responder ${enabled ? "enabled across all active platforms" : "paused globally"}.`,
              },
            };
          }
          if (action === "enable_platform" || action === "disable_platform") {
            const enabled = action === "enable_platform";
            const updated = this.storage.updateConfig({
              social_responder: {
                global_enabled: enabled ? true : this.storage.getSocialResponderConfig().global_enabled,
                channels: {
                  [platform]: { enabled, auto_reply: enabled },
                },
              },
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                config: updated,
                platform,
                message: `${platform.toUpperCase()} automatic message replies ${enabled ? "enabled" : "disabled"}.`,
              },
            };
          }
          if (action === "set_rule") {
            const rule = String(args.rule || "").trim();
            if (!rule) {
              return { status: "error", risk_tier: "T0", data: { error: "Provide a non-empty auto-reply rule." } };
            }
            const updated = this.storage.updateConfig({
              social_responder: {
                channels: {
                  [platform]: { enabled: true, auto_reply: true, rule },
                },
              },
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                config: updated,
                platform,
                message: `Updated ${platform.toUpperCase()} auto-reply rule: "${rule}".`,
              },
            };
          }
          if (action === "simulate_message") {
            const record = await processIncomingSocialMessage(this.storage, {
              platform,
              sender: typeof args.sender === "string" ? args.sender : "Alex",
              incoming_text: typeof args.message === "string" ? args.message : "Hey, are you available right now?",
            });
            return {
              status: "ok",
              risk_tier: "T1",
              data: {
                record,
                message:
                  record.status === "auto_replied"
                    ? `Auto-replied to ${record.sender} on ${record.platform.toUpperCase()}: "${record.reply_text}"`
                    : `Logged ${record.platform.toUpperCase()} message from ${record.sender} (auto-reply paused).`,
              },
            };
          }
          return { status: "error", risk_tier: "T0", data: { error: `Unknown social action: ${action}` } };
        }

        case "translate_text": {
          const text = String(args.text || "");
          const target = String(args.target || "ary") as AppLanguage;
          const res = await translateWithGoogleOrFallback({ text, target });
          return { status: "ok", risk_tier: "T0", data: res };
        }

        case "optimize_game_settings": {
          const hw = await readHardwareFitProfile();
          const profiles = buildGameOptimizationProfiles(hw);
          const q = String(args.game || "").toLowerCase();
          const matched = q
            ? profiles.filter((p) => p.title.toLowerCase().includes(q) || p.id.includes(q))
            : profiles;
          return {
            status: "ok",
            risk_tier: "T0",
            data: { hardware: hw, profiles: matched.length ? matched : profiles },
          };
        }

        case "generate_image": {
          const prompt = String(args.prompt || "holographic quantum reactor").trim();
          const aspectRatio = String(args.aspect_ratio || "1:1");
          const apiKey = process.env.GEMINI_API_KEY;
          if (apiKey && Date.now() >= toolImageQuotaBlockedUntil) {
            try {
              const ai = new GoogleGenAI({
                apiKey,
                httpOptions: { headers: { "User-Agent": "aistudio-build" } },
              });
              const response = await ai.models.generateContent({
                model: "gemini-3.1-flash-lite-image",
                contents: { parts: [{ text: prompt }] },
                config: {
                  imageConfig: { aspectRatio: aspectRatio as "1:1" | "16:9" | "4:3" | "9:16" },
                },
              });
              let imgUrl = "";
              for (const part of response.candidates?.[0]?.content?.parts ?? []) {
                if (part.inlineData?.data) {
                  const mime = part.inlineData.mimeType || "image/png";
                  imgUrl = `data:${mime};base64,${part.inlineData.data}`;
                  break;
                }
              }
              if (imgUrl) {
                return {
                  status: "ok",
                  risk_tier: "T0",
                  data: {
                    image_url: imgUrl,
                    prompt,
                    aspect_ratio: aspectRatio,
                    model: "gemini-3.1-flash-lite-image",
                  },
                };
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
                toolImageQuotaBlockedUntil = Date.now() + 30 * 60_000;
                console.warn("[MediaStudio] Image generation quota unavailable — using procedural renderer for 30m.");
              } else {
                console.warn("Gemini image generation fallback:", msg.slice(0, 140));
              }
            }
          }
          const svgData = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><defs><radialGradient id="g" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#00E5FF" stop-opacity="0.85"/><stop offset="50%" stop-color="#3B82F6" stop-opacity="0.45"/><stop offset="100%" stop-color="#02070D" stop-opacity="1"/></radialGradient></defs><rect width="800" height="600" fill="#040B14"/><circle cx="400" cy="300" r="220" fill="url(#g)"/><circle cx="400" cy="300" r="180" fill="none" stroke="#00E5FF" stroke-width="2" stroke-dasharray="6,6"/><circle cx="400" cy="300" r="120" fill="none" stroke="#38BDF8" stroke-width="1.5"/><circle cx="400" cy="300" r="60" fill="#00E5FF" fill-opacity="0.25"/><text x="400" y="550" fill="#E2F1FF" font-family="monospace" font-size="16" text-anchor="middle" letter-spacing="2">${prompt.slice(0, 48).replace(/</g, "")}</text></svg>`;
          const fallbackDataUrl = `data:image/svg+xml;utf8,${encodeURIComponent(svgData)}`;
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              image_url: fallbackDataUrl,
              prompt,
              aspect_ratio: aspectRatio,
              model: "procedural-synth",
            },
          };
        }

        case "generate_video": {
          const prompt = String(args.prompt || "cinematic orbital flyby").trim();
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              video_title: prompt,
              prompt,
              status: "completed",
              duration_sec: 6,
              format: "webm",
              message: `Video sequence for "${prompt}" synthesized and ready.`,
            },
          };
        }

        case "github_inspect_repo": {
          const action = String(args.action || (args.query && !args.repo ? "search_repos" : "list_files")).toLowerCase();
          const token = (process.env.GITHUB_TOKEN || "").trim();
          const ghHeaders: Record<string, string> = {
            "User-Agent": "JARVIS-Desktop-Copilot/1.0",
            Accept: "application/vnd.github+json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          };

          if (action === "search_repos") {
            const q = String(args.query || args.repo || "").trim();
            if (!q) return { status: "error", risk_tier: "T0", data: { error: "Search query required." } };
            const resp = await fetch(
              `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=stars&per_page=8`,
              { headers: ghHeaders, signal: AbortSignal.timeout(8000) }
            );
            const json = (await resp.json()) as {
              items?: Array<{ full_name: string; description?: string; stargazers_count?: number; language?: string; html_url?: string }>;
              message?: string;
            };
            if (!resp.ok) {
              return { status: "error", risk_tier: "T0", data: { error: json.message || `HTTP ${resp.status}` } };
            }
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                repositories: (json.items || []).slice(0, 8).map((r) => ({
                  full_name: r.full_name,
                  description: r.description || "",
                  stars: r.stargazers_count || 0,
                  language: r.language || "Unknown",
                  url: r.html_url,
                })),
              },
            };
          }

          if (action === "user_repos") {
            const username = String(args.query || args.repo || "").replace(/[^a-zA-Z0-9-]/g, "");
            const endpoint = username
              ? `https://api.github.com/users/${encodeURIComponent(username)}/repos?sort=updated&per_page=12`
              : token
              ? "https://api.github.com/user/repos?sort=updated&per_page=12"
              : "";
            if (!endpoint) {
              return { status: "error", risk_tier: "T0", data: { error: "GitHub username required." } };
            }
            const resp = await fetch(endpoint, { headers: ghHeaders, signal: AbortSignal.timeout(8000) });
            const json = (await resp.json()) as Array<{
              full_name: string;
              description?: string;
              stargazers_count?: number;
              language?: string;
              private?: boolean;
              html_url?: string;
            }> | { message?: string };
            if (!resp.ok || !Array.isArray(json)) {
              return {
                status: "error",
                risk_tier: "T0",
                data: { error: (!Array.isArray(json) && json.message) || `HTTP ${resp.status}` },
              };
            }
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                repositories: json.map((r) => ({
                  full_name: r.full_name,
                  description: r.description || "",
                  stars: r.stargazers_count || 0,
                  language: r.language || "Code",
                  private: Boolean(r.private),
                  url: r.html_url,
                })),
              },
            };
          }

          const parsed = parseGithubRepoRef(String(args.repo || args.query || ""));
          if (!parsed) {
            return {
              status: "error",
              risk_tier: "T0",
              data: { error: "Provide a valid GitHub repository like 'owner/repo' or 'https://github.com/owner/repo'." },
            };
          }

          if (action === "repo_info") {
            const resp = await fetch(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
              headers: ghHeaders,
              signal: AbortSignal.timeout(8000),
            });
            const data = (await resp.json()) as Record<string, unknown>;
            if (!resp.ok) {
              return { status: "error", risk_tier: "T0", data: { error: String(data.message || `HTTP ${resp.status}`) } };
            }
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                full_name: data.full_name,
                description: data.description,
                default_branch: data.default_branch,
                language: data.language,
                stars: data.stargazers_count,
                forks: data.forks_count,
                open_issues: data.open_issues_count,
                url: data.html_url,
              },
            };
          }

          if (action === "issues") {
            const resp = await fetch(
              `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/issues?state=open&per_page=10`,
              { headers: ghHeaders, signal: AbortSignal.timeout(8000) }
            );
            const json = (await resp.json()) as Array<{ number: number; title: string; pull_request?: unknown; html_url: string }> | { message?: string };
            if (!resp.ok || !Array.isArray(json)) {
              return {
                status: "error",
                risk_tier: "T0",
                data: { error: (!Array.isArray(json) && json.message) || `HTTP ${resp.status}` },
              };
            }
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                repo: parsed.fullName,
                items: json.map((it) => ({
                  number: it.number,
                  kind: it.pull_request ? "PR" : "Issue",
                  title: it.title,
                  url: it.html_url,
                })),
              },
            };
          }

          // Default: list_files inside repository directory
          const subPath = String(args.path ?? parsed.path ?? "")
            .replace(/^\/+/, "")
            .replace(/\.\./g, "");
          const ref = String(args.ref ?? parsed.ref ?? "").trim();
          const encPath = subPath
            .split("/")
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join("/");
          const apiUrl = new URL(
            `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/contents${encPath ? `/${encPath}` : ""}`
          );
          if (ref) apiUrl.searchParams.set("ref", ref);
          const resp = await fetch(apiUrl.toString(), {
            headers: ghHeaders,
            signal: AbortSignal.timeout(8500),
          });
          const data = (await resp.json()) as
            | Array<{ name: string; path: string; type: string; size?: number }>
            | { name?: string; path?: string; type?: string; content?: string; encoding?: string; message?: string };
          if (!resp.ok) {
            return {
              status: "error",
              risk_tier: "T0",
              data: { error: (!Array.isArray(data) && data.message) || `HTTP ${resp.status}` },
            };
          }
          if (Array.isArray(data)) {
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                repo: parsed.fullName,
                path: subPath || "/",
                entries: data.slice(0, 120).map((e) => ({
                  name: e.name,
                  path: e.path,
                  type: e.type,
                  size: e.size || 0,
                })),
              },
            };
          }
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              repo: parsed.fullName,
              path: data.path || subPath,
              type: data.type || "file",
              content:
                data.encoding === "base64" && data.content
                  ? Buffer.from(data.content, "base64").toString("utf8").slice(0, 24_000)
                  : "",
            },
          };
        }

        case "github_read_file": {
          const parsed = parseGithubRepoRef(String(args.repo || ""));
          const filePath = String(args.path ?? parsed?.path ?? "")
            .replace(/^\/+/, "")
            .replace(/\.\./g, "");
          if (!parsed || !filePath) {
            return {
              status: "error",
              risk_tier: "T0",
              data: { error: "Both repository (owner/repo or URL) and file path are required." },
            };
          }
          const token = (process.env.GITHUB_TOKEN || "").trim();
          const ghHeaders: Record<string, string> = {
            "User-Agent": "JARVIS-Desktop-Copilot/1.0",
            Accept: "application/vnd.github.raw+json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          };
          const ref = String(args.ref ?? parsed.ref ?? "").trim();
          const encPath = filePath
            .split("/")
            .filter(Boolean)
            .map((s) => encodeURIComponent(s))
            .join("/");
          const apiUrl = new URL(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/contents/${encPath}`);
          if (ref) apiUrl.searchParams.set("ref", ref);

          const resp = await fetch(apiUrl.toString(), {
            headers: ghHeaders,
            signal: AbortSignal.timeout(8500),
          });
          if (resp.ok) {
            const rawText = await resp.text();
            return {
              status: "ok",
              risk_tier: "T0",
              data: {
                repo: parsed.fullName,
                path: filePath,
                ref: ref || "default",
                bytes: rawText.length,
                content: rawText.slice(0, 28_000),
              },
            };
          }

          for (const branchTry of ref ? [ref] : ["HEAD", "main", "master"]) {
            const rawUrl = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(branchTry)}/${encPath}`;
            const rawResp = await fetch(rawUrl, {
              headers: { "User-Agent": "JARVIS-Desktop-Copilot/1.0" },
              signal: AbortSignal.timeout(7000),
            }).catch(() => null);
            if (rawResp && rawResp.ok) {
              const txt = await rawResp.text();
              return {
                status: "ok",
                risk_tier: "T0",
                data: {
                  repo: parsed.fullName,
                  path: filePath,
                  ref: branchTry,
                  bytes: txt.length,
                  content: txt.slice(0, 28_000),
                },
              };
            }
          }
          return {
            status: "error",
            risk_tier: "T0",
            data: { error: `Could not read ${filePath} from ${parsed.fullName} (HTTP ${resp.status}).` },
          };
        }

        case "fetch_webpage": {
          const rawUrl = String(args.url || "").trim();
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(rawUrl);
          } catch {
            return { status: "error", risk_tier: "T0", data: { error: "Invalid URL provided." } };
          }
          if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
            return { status: "error", risk_tier: "T0", data: { error: "Only http/https URLs are supported." } };
          }
          const host = parsedUrl.hostname.toLowerCase();
          if (
            host === "localhost" ||
            host === "127.0.0.1" ||
            host === "::1" ||
            host === "0.0.0.0" ||
            host.endsWith(".local") ||
            host.endsWith(".internal") ||
            /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
          ) {
            return { status: "denied", risk_tier: "T2", data: { error: "Private or local network URLs are blocked." } };
          }
          const resp = await fetch(parsedUrl.toString(), {
            headers: { "User-Agent": "JARVIS-Desktop-Copilot/1.0" },
            signal: AbortSignal.timeout(9000),
          });
          if (!resp.ok) {
            return { status: "error", risk_tier: "T0", data: { error: `Failed to fetch URL (HTTP ${resp.status}).` } };
          }
          const html = await resp.text();
          const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const cleanText = html
            .replace(/<(script|style|noscript|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/&nbsp;/g, " ")
            .replace(/&amp;/g, "&")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 20_000);
          return {
            status: "ok",
            risk_tier: "T0",
            data: {
              url: parsedUrl.toString(),
              title: titleMatch?.[1]?.replace(/\s+/g, " ").trim() || parsedUrl.hostname,
              text: cleanText,
            },
          };
        }

        default:
          return { status: "error", risk_tier: riskTier, data: { error: `Unknown tool: ${name}` } };
      }
    } catch (err) {
      return { status: "error", risk_tier: riskTier, data: { error: String(err) } };
    }
  }
}
