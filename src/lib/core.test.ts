import test from "node:test";
import assert from "node:assert/strict";

import { buildPersonalityDirective, computeVoiceProsody, previewSampleLine } from "./personality.ts";
import { matchFastPath, matchNativeGreeting, matchVoiceConfirmDecision } from "./fastPath.ts";
import {
  buildGeminiConversationContents,
  extractHermesToolCalls,
  isHologramPrompt,
  mcpToolToUnifiedDescriptor,
  parseGithubRepoRef,
  sanitizeJsonSchemaForGemini,
  selectInferenceTier,
  selectInferenceTierWithReason,
} from "./routerLogic.ts";
import { buildProjectHologramBlueprint } from "./hologramBlueprints.ts";
import {
  OneEuroFilter,
  analyzeSkinMotionFrame,
  findMatchingCustomRule,
  shouldRunVideoInference,
} from "./handTracking.ts";
import {
  ContinuousAudioEngine,
  applyNoiseGate,
  encodePcm16ToWav,
  getSpeechErrorTriggersFailover,
  resampleLinearTo16k,
  sanitizeSpeechText,
} from "./audioEngine.ts";
import { SETTINGS_SEARCH_INDEX } from "./settingsSearch.ts";
import { HUD_THEMES, getHudTheme } from "./themes.ts";
import { isProtectedWorkspacePath } from "../../server/telemetry.ts";
import { DEFAULT_CONFIG, type JarvisStorage } from "../../server/storage.ts";
import { ToolExecutor } from "../../server/tools.ts";

test("personality directive reflects verbosity and formal vs sarcastic tone", () => {
  const formal = buildPersonalityDirective({
    verbosity: 2,
    tone_mode: "formal",
    tts_speed: 1.0,
    tts_pitch: 1.0,
  });
  assert.match(formal, /Verbosity Level \(2\/10\)/);
  assert.match(formal, /Formal, poised, and executive/i);

  const sarcastic = buildPersonalityDirective({
    verbosity: 9,
    tone_mode: "sarcastic",
    tts_speed: 1.25,
    tts_pitch: 0.9,
  });
  assert.match(sarcastic, /Verbosity Level \(9\/10\)/);
  assert.match(sarcastic, /sarcasm/i);

  const prosody = computeVoiceProsody({
    verbosity: 5,
    tone_mode: "formal",
    tts_speed: 1.25,
    tts_pitch: 1.0,
  });
  assert.equal(prosody.piper_length_scale, 0.8);
  assert.equal(prosody.pitch_semitones, 0);
  assert.ok(previewSampleLine({ verbosity: 5, tone_mode: "sarcastic", tts_speed: 1, tts_pitch: 1 }).length > 10);
});

test("fast-path engine matches instant OS & UI mode commands including hand tracking", () => {
  const vol = matchFastPath("Jarvis set volume to 65%");
  assert.ok(vol);
  assert.equal(vol.tool_name, "media_control");
  assert.equal(vol.arguments.level, 65);

  const bat = matchFastPath("check my battery");
  assert.ok(bat);
  assert.equal(bat.tool_name, "get_battery_telemetry");

  const temp = matchFastPath("cpu temperature?");
  assert.ok(temp);
  assert.equal(temp.tool_name, "get_thermal_telemetry");

  const hands = matchFastPath("switch to hand tracking");
  assert.ok(hands);
  assert.equal(hands.ui_action, "switch_to_hand_tracking");

  const coreOnly = matchFastPath("enter core only mode");
  assert.ok(coreOnly);
  assert.equal(coreOnly.ui_action, "enter_core_only_fullscreen");

  const mute = matchFastPath("mute mic");
  assert.ok(mute);
  assert.equal(mute.ui_action, "mute_mic");

  const complex = matchFastPath("open firefox and summarize the documentation");
  assert.equal(complex, null);
});

test("One-Euro Filter smooths jitter while tracking rapid movement cleanly", () => {
  const filter = new OneEuroFilter(1.2, 0.04);
  const s0 = filter.filter(0.5, 0.0);
  const s1 = filter.filter(0.515, 0.016);
  const s2 = filter.filter(0.495, 0.032);
  assert.equal(s0, 0.5);
  assert.ok(Math.abs(s1 - 0.5) < 0.015);
  assert.ok(Math.abs(s2 - 0.5) < 0.015);
  const jump = filter.filter(0.9, 0.064);
  assert.ok(jump > 0.5 && jump <= 0.9);
});

test("noise gate returns zero on silence or F4 mute and outputs > 0 on active voice or TTS", () => {
  assert.equal(applyNoiseGate(0.015, 0.04, false, false, 0), 0);
  assert.equal(applyNoiseGate(0.25, 0.04, true, false, 0), 0);
  const speaking = applyNoiseGate(0.01, 0.04, false, true, 0.52);
  assert.ok(speaking >= 0.5);
  const voiceAboveGate = applyNoiseGate(0.18, 0.04, false, false, 0);
  assert.ok(voiceAboveGate > 0.25);
});

test("appearance themes catalogue provides >= 12 unique compatible HUD themes", () => {
  assert.ok(HUD_THEMES.length >= 12);
  const ids = new Set(HUD_THEMES.map((t) => t.id));
  assert.equal(ids.size, HUD_THEMES.length);
  assert.equal(getHudTheme("ultron_crimson").accent, "#F43F5E");
  assert.equal(getHudTheme("unknown_theme").id, HUD_THEMES[0].id);
});

test("workspace self-modification guard protects secrets and system folders", () => {
  assert.equal(isProtectedWorkspacePath(".env"), true);
  assert.equal(isProtectedWorkspacePath(".jarvis-data/.vault.key"), true);
  assert.equal(isProtectedWorkspacePath("node_modules/three/index.js"), true);
  assert.equal(isProtectedWorkspacePath("../../etc/passwd"), true);
  assert.equal(isProtectedWorkspacePath("src/App.tsx"), false);
});

test("automatic mode strictly routes by Wi-Fi connectivity and API key availability", () => {
  const onlineWithKey = selectInferenceTierWithReason({
    mode: "hybrid_auto",
    prompt: "what processes are running?",
    historyCount: 2,
    hasAttachments: false,
    localAvailable: true,
    localSupportsVision: false,
    cloudAvailable: true,
    networkOnline: true,
  });
  assert.equal(onlineWithKey.tier, "tier_2_cloud");

  const noKey = selectInferenceTierWithReason({
    mode: "hybrid_auto",
    prompt: "architect a microservice",
    historyCount: 2,
    hasAttachments: false,
    localAvailable: true,
    localSupportsVision: false,
    cloudAvailable: false,
    networkOnline: true,
  });
  assert.equal(noKey.tier, "tier_1_local");

  const offlineWithKey = selectInferenceTierWithReason({
    mode: "hybrid_auto",
    prompt: "explain quantum tunneling",
    historyCount: 2,
    hasAttachments: false,
    localAvailable: true,
    localSupportsVision: false,
    cloudAvailable: true,
    networkOnline: false,
  });
  assert.equal(offlineWithKey.tier, "tier_1_local");

  assert.equal(
    selectInferenceTier({
      mode: "offline_only",
      prompt: "architect a distributed database",
      historyCount: 30,
      hasAttachments: true,
      localAvailable: true,
      localSupportsVision: false,
      cloudAvailable: true,
      networkOnline: true,
    }),
    "tier_1_local"
  );
});

test("hologram prompt parser and dynamic multi-part project blueprint builder", () => {
  const parsed = isHologramPrompt("Jarvis, give me the hologram of this robotics drone");
  assert.equal(parsed.matched, true);
  assert.match(parsed.subject, /robotics drone/i);

  const droneHolo = buildProjectHologramBlueprint({ subject: "autonomous robotics drone" });
  assert.ok(droneHolo.parts.length >= 6);
  assert.equal(droneHolo.category, "Robotics & Mechatronics");
  assert.ok(droneHolo.parts.some((p) => p.explodeVector.some((v) => v !== 0)));

  const projectHolo = buildProjectHologramBlueprint({
    subject: "this codebase project",
    workspaceFiles: ["server.ts", "src/App.tsx"],
  });
  assert.equal(projectHolo.category, "Active Project Architecture");
  assert.ok(projectHolo.parts.length >= 6);
});

test("hermes tool parser, gemini schema sanitizer, and MCP bridge work deterministically", () => {
  const calls = extractHermesToolCalls(
    'Thinking...\n<tool_call>{"name": "get_thermal_telemetry", "arguments": {"unit": "c"}}</tool_call>'
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "get_thermal_telemetry");
  assert.equal(calls[0].arguments.unit, "c");

  const sanitized = sanitizeJsonSchemaForGemini({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: false,
    properties: {
      query: { type: "string", additionalProperties: false },
    },
  });
  assert.equal(sanitized.$schema, undefined);
  assert.equal(sanitized.additionalProperties, undefined);
  assert.equal((sanitized.properties as Record<string, Record<string, unknown>>).query.additionalProperties, undefined);

  const mcpDesc = mcpToolToUnifiedDescriptor("filesystem", {
    name: "read_file",
    description: "Reads a file",
    inputSchema: { type: "object", properties: { path: { type: "string" } } },
  });
  assert.equal(mcpDesc.name, "mcp_filesystem_read_file");
  assert.equal(mcpDesc.risk_tier, "T2");
});

import {
  assessModelHardwareFit,
  inferParamsBillionsFromName,
  inferQuantFromName,
  inferTaskFromModel,
} from "./hardwareFit.ts";
import { generateBlenderPythonScript, parseBlendHeaderAndBlocks, parseBlendScene } from "./blendParser.ts";
import { getUiLocale, offlineTranslateFallback } from "./i18n.ts";
import { resolveSafeConnectedFile, resolveSafeConnectedFolder } from "../../server/models3d.ts";

test("hardware fit estimator classifies full_gpu, partial_gpu, cpu_ram, and too_heavy tiers accurately", () => {
  assert.equal(inferParamsBillionsFromName("Qwen2.5-Coder-14B-Instruct-Q4_K_M.gguf"), 14);
  assert.equal(inferQuantFromName("Llama-3.2-3B-Q5_K_M.gguf"), "Q5_K_M");
  assert.equal(inferTaskFromModel("Qwen2.5-Coder-7B", ["coding"]), "coding");
  assert.equal(inferTaskFromModel("DeepSeek-R1-Distill-8B", []), "reasoning");
  assert.equal(inferTaskFromModel("Qwen2-VL-7B", []), "vision");

  const fullGpu = assessModelHardwareFit({
    modelName: "Llama-3.2-3B-Q4_K_M.gguf",
    hardware: {
      gpu_present: true,
      gpu_name: "RTX 4090",
      gpu_vram_gb: 24,
      unified_memory_gb: 0,
      system_ram_gb: 64,
      free_ram_gb: 48,
      cpu_cores: 16,
      backend_recommendation: "CUDA",
    },
  });
  assert.equal(fullGpu.tier, "full_gpu");
  assert.equal(fullGpu.badge, "Full GPU Offload");

  const partialGpu = assessModelHardwareFit({
    modelName: "Qwen2.5-Coder-14B-Q4_K_M.gguf",
    hardware: {
      gpu_present: true,
      gpu_name: "RTX 4060",
      gpu_vram_gb: 8,
      unified_memory_gb: 0,
      system_ram_gb: 32,
      free_ram_gb: 20,
      cpu_cores: 8,
      backend_recommendation: "CUDA",
    },
  });
  assert.equal(partialGpu.tier, "partial_gpu");
  assert.ok(partialGpu.offload_layers > 0 && partialGpu.offload_layers < partialGpu.total_layers);

  const cpuRam = assessModelHardwareFit({
    modelName: "Llama-3.1-8B-Q4_K_M.gguf",
    hardware: {
      gpu_present: false,
      gpu_name: "Integrated",
      gpu_vram_gb: 0,
      unified_memory_gb: 0,
      system_ram_gb: 32,
      free_ram_gb: 22,
      cpu_cores: 8,
      backend_recommendation: "CPU AVX2",
    },
  });
  assert.equal(cpuRam.tier, "cpu_ram");

  const tooHeavy = assessModelHardwareFit({
    modelName: "Llama-3.3-70B-Instruct-Q8_0.gguf",
    hardware: {
      gpu_present: false,
      gpu_name: "Integrated",
      gpu_vram_gb: 0,
      unified_memory_gb: 0,
      system_ram_gb: 16,
      free_ram_gb: 8,
      cpu_cores: 8,
      backend_recommendation: "CPU AVX2",
    },
  });
  assert.equal(tooHeavy.tier, "too_heavy");
});

test("blend parser reads synthetic BLENDER-v306 header, blocks, DNA structs, and generates bpy script", () => {
  const te = new TextEncoder();
  // Header: BLENDER-v306 (12 bytes) + 64-bit BHead (24 bytes each): ME, OB, DNA1
  const dnaPayload = te.encode("SDNA...Mesh...Object...Material...");
  const totalLen = 12 + 24 + 24 + 24 + dnaPayload.length;
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  buf.set(te.encode("BLENDER-v306"), 0);

  // Block 1: ME (size 0)
  buf.set(te.encode("ME\0\0"), 12);
  view.setUint32(16, 0, true);
  // Block 2: OB (size 0)
  buf.set(te.encode("OB\0\0"), 36);
  view.setUint32(40, 0, true);
  // Block 3: DNA1
  buf.set(te.encode("DNA1"), 60);
  view.setUint32(64, dnaPayload.length, true);
  buf.set(dnaPayload, 84);

  const parsed = parseBlendHeaderAndBlocks(buf);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.pointerSize, 64);
  assert.equal(parsed.endianness, "little");
  assert.equal(parsed.blenderVersion, "3.06");
  assert.equal(parsed.blockCodes.ME, 1);
  assert.equal(parsed.blockCodes.OB, 1);
  assert.ok(parsed.dnaStructs.includes("Mesh"));
  assert.ok(parsed.dnaStructs.includes("Material"));

  const py = generateBlenderPythonScript({
    name: "ReactorRing",
    parts: [
      {
        name: "CoreTorus",
        shape: "torus",
        dimensions: [1.2, 0.2, 1.2],
        position: [0, 0, 0],
        rotation: [0, 0, 0],
        color: "#22d3ee",
      },
    ],
  });
  assert.match(py, /import bpy/);
  assert.match(py, /primitive_torus_add/);
});

test("i18n Moroccan Darija locale and offline phrase translator work cleanly", () => {
  const ary = getUiLocale("ary");
  assert.match(ary.langName, /Darija/i);
  assert.equal(ary.handTrackingBtn, "تتبع اليد");
  assert.equal(offlineTranslateFallback("Hello, how are you?", "ary"), "السلام، كيف داير؟ كلشي بخير؟");
});

test("fast-path routes Earth Globe and 3D Studio voice commands and connected folder guards block secrets", () => {
  const globe = matchFastPath("show earth hologram");
  assert.ok(globe);
  assert.equal(globe.ui_action, "open_globe_hologram");

  const studio = matchFastPath("open 3d studio");
  assert.ok(studio);
  assert.equal(studio.ui_action, "open_3d_studio");

  assert.throws(() => resolveSafeConnectedFolder("~/.ssh".replace("~", process.env.HOME || "/root")));
  const ws = resolveSafeConnectedFolder(".");
  assert.throws(() => resolveSafeConnectedFile(ws, "../../etc/passwd"));
  assert.throws(() => resolveSafeConnectedFile(ws, ".env"));
});

test("expanded OS fast-path handles volume delta, Wi-Fi restart, Steam, system update, USB, and GitHub", () => {
  const vUp = matchFastPath("raise the volume");
  assert.ok(vUp);
  assert.equal(vUp.tool_name, "media_control");
  assert.equal(vUp.arguments.delta, 10);

  const vDown = matchFastPath("volume down");
  assert.ok(vDown);
  assert.equal(vDown.arguments.delta, -10);

  const wifi = matchFastPath("disconnect the wifi and reconnect it");
  assert.ok(wifi);
  assert.equal(wifi.tool_name, "execute_os_action");
  assert.equal(wifi.arguments.action, "restart_wifi");

  const steamClose = matchFastPath("close steam");
  assert.equal(steamClose?.arguments.action, "close_steam");

  const steamOpen = matchFastPath("reopen steam");
  assert.equal(steamOpen?.arguments.action, "reopen_steam");

  const sysUpd = matchFastPath("run a system update");
  assert.equal(sysUpd?.arguments.action, "run_system_update");

  const usb = matchFastPath("detect all the connected usb devices");
  assert.equal(usb?.arguments.action, "detect_usb");

  const gh = matchFastPath("connect to github");
  assert.equal(gh?.tool_name, "app_manage");
  assert.equal(gh?.arguments.target, "github");

  const globalMap = matchFastPath("open the global map");
  assert.equal(globalMap?.ui_action, "open_globe_hologram");

  assert.equal(getHudTheme("studio_explore_obsidian").id, "studio_explore_obsidian");
});

test("native conversational greetings answer immediately across languages", () => {
  const hello = matchNativeGreeting("Hello Jarvis!", "formal", "en");
  assert.ok(hello);
  assert.match(hello, /Hello/i);

  const salam = matchNativeGreeting("Salam Jarvis", "formal", "ary");
  assert.ok(salam);
  assert.match(salam, /وعليكم السلام/);

  const bonjour = matchNativeGreeting("Bonjour Jarvis", "formal", "fr");
  assert.ok(bonjour);
  assert.match(bonjour, /Bonjour/i);

  assert.equal(matchNativeGreeting("Explain quantum computing in detail"), null);
});

test("rebuilt audio pipeline resamples to 16kHz RIFF WAV, sanitizes markdown speech, and disables whisper default", () => {
  assert.equal(DEFAULT_CONFIG.voice.fast_whispering_enabled, false);
  assert.equal(DEFAULT_CONFIG.voice.mic_muted, false);
  assert.ok(DEFAULT_CONFIG.voice.noise_gate_threshold <= 0.015);

  // Generate 0.25s of 48kHz 440Hz sine wave and resample to 16kHz
  const srcRate = 48000;
  const srcLen = 12000;
  const floatBuf = new Float32Array(srcLen);
  for (let i = 0; i < srcLen; i++) {
    floatBuf[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / srcRate);
  }
  const pcm16 = resampleLinearTo16k(floatBuf, srcRate);
  assert.equal(pcm16.length, 4000);

  const wav = encodePcm16ToWav(pcm16, 16000);
  assert.equal(wav.length, 44 + 4000 * 2);
  const view = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(wav[0], wav[1], wav[2], wav[3]), "RIFF");
  assert.equal(String.fromCharCode(wav[8], wav[9], wav[10], wav[11]), "WAVE");
  assert.equal(view.getUint32(24, true), 16000);

  const cleaned = sanitizeSpeechText("### System Status\n- **CPU** is [nominal](https://example.com) `ok`.\n```ts\nconst x=1;\n```");
  assert.equal(cleaned, "System Status CPU is nominal ok .");
});

import { extractPluginMetadataFromFiles } from "../../server/plugins.ts";
import { executeTerminalCommand } from "../../server/tools.ts";
import { buildChromeExtensionZip, buildUserscriptSource } from "../../server/browserCompanion.ts";
import { buildWindowsBundle, getWindowsBundleInfo } from "../../server/packager.ts";

test("20 synchronized themes include zero-blue pure black/white and light monochrome", () => {
  assert.equal(HUD_THEMES.length, 20);
  const bw = getHudTheme("pure_black_and_white");
  assert.equal(bw.bgBase, "#000000");
  assert.equal(bw.accent, "#FFFFFF");
  assert.equal(bw.isLight, false);

  const day = getHudTheme("minimal_light_paper");
  assert.equal(day.isLight, true);
  assert.equal(day.bgPanel, "#FFFFFF");
  assert.equal(day.accent, "#111111");
});

test("Cloud Code plugin drop extractor parses plugin.json, .mcp.json safely, and SKILL.md", () => {
  const extracted = extractPluginMetadataFromFiles([
    {
      relPath: "my-pack/.claude-plugin/plugin.json",
      content: JSON.stringify({ name: "Repo Analyst", version: "2.1.0", description: "Analyzes repos" }),
    },
    {
      relPath: "my-pack/.mcp.json",
      content: JSON.stringify({
        mcpServers: {
          github_mcp: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
          blocked_ssrf: { url: "http://127.0.0.1:8080/secret" },
        },
      }),
    },
    {
      relPath: "my-pack/skills/analyze/SKILL.md",
      content: "---\nname: analyze-repo\ndescription: Inspect git logs cleanly\n---\nAlways summarize recent commits.",
    },
  ]);

  assert.equal(extracted.name, "Repo Analyst");
  assert.equal(extracted.version, "2.1.0");
  assert.equal(extracted.sourceType, "claude_plugin");
  assert.equal(extracted.skillsCount, 1);
  assert.equal(extracted.mcpConfigs.length, 1);
  assert.equal(extracted.mcpConfigs[0].name, "github_mcp");
  assert.match(extracted.promptInstructions, /summarize recent commits/i);
});

test("sandbox terminal executes safe commands inside .jarvis-data/sandbox and blocks traversal or destructive ops", async () => {
  const okRes = await executeTerminalCommand("pwd", "sandbox");
  assert.equal(okRes.status, "ok");
  assert.match(okRes.stdout, /\.jarvis-data\/sandbox/);

  const blockedTraversal = await executeTerminalCommand("cat ../../.env", "sandbox");
  assert.equal(blockedTraversal.status, "denied");

  const blockedRm = await executeTerminalCommand("rm -rf /", "host");
  assert.equal(blockedRm.status, "denied");
});

test("browser companion generator and Windows Electron bundle packager build valid PKZIP archives", () => {
  const extZip = buildChromeExtensionZip();
  assert.equal(extZip.subarray(0, 2).toString("ascii"), "PK");
  assert.ok(extZip.includes(Buffer.from("manifest.json")));

  const us = buildUserscriptSource();
  assert.match(us, /==UserScript==/);
  assert.match(us, /api\/summarize-text/);

  const winInfo = buildWindowsBundle();
  assert.equal(winInfo.exists, true);
  assert.ok(winInfo.size_bytes > 50_000);
  const reread = getWindowsBundleInfo();
  assert.equal(reread.filename, "JARVIS-MARK-LVI-Windows-Bundle.zip");
});

import { isQuotaExhaustedError, isTransientCloudError, isValidCloudApiKey } from "../../server/ai.ts";
import { BrowserSpeechFallback } from "./audioEngine.ts";

test("cloud API key validator rejects placeholder .env keys and short strings while accepting real keys", () => {
  assert.equal(isValidCloudApiKey(""), false);
  assert.equal(isValidCloudApiKey("MY_GEMINI_API_KEY"), false);
  assert.equal(isValidCloudApiKey("YOUR_API_KEY_HERE"), false);
  assert.equal(isValidCloudApiKey("AIzaShortKey"), false);
  assert.equal(isValidCloudApiKey("AIzaSyDummyValidLengthApiKey1234567890"), true);

  const quotaErr = new Error('{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"GenerateRequestsPerDayPerProjectPerModel-FreeTier limit: 20"}}');
  assert.equal(isQuotaExhaustedError(quotaErr), true);
  assert.equal(isTransientCloudError(quotaErr), false);
  assert.equal(isTransientCloudError(new Error("503 service unavailable")), true);

  const fallback = new BrowserSpeechFallback();
  assert.equal(fallback.isActive(), false);
  fallback.setPaused(true);
  fallback.stop();
});

test("default gesture matrix resolves hologram and custom cursor gesture rules deterministically", () => {
  const actions = DEFAULT_CONFIG.vision.custom_gestures.map((r) => r.action);
  assert.ok(actions.includes("hologram_rotate"));
  assert.ok(actions.includes("hologram_select_part"));
  assert.ok(actions.includes("hologram_explode"));

  const customClickRule = {
    id: "test-click",
    gesture: "pinch" as const,
    label: "Left Click",
    enabled: true,
    handedness: "any" as const,
    category: "system" as const,
    action: "left_click",
    sensitivity: 0.8,
    cooldown_ms: 400,
  };
  const matched = findMatchingCustomRule([customClickRule], {
    detected: true,
    engine: "virtual_pad",
    handedness: "right",
    cursorX: 0.4,
    cursorY: 0.6,
    pinchDistance: 0.03,
    spreadFactor: 0.2,
    gesture: "pinch",
    confidence: 0.99,
    landmarks: [],
  });
  assert.equal(matched?.action, "left_click");
});

import fs from "node:fs";
import path from "node:path";

test("Windows and Linux path guards block UNC shares, Alternate Data Streams, reserved devices, and .ssh", () => {
  assert.equal(isProtectedWorkspacePath("\\\\server\\share\\secret"), true);
  assert.equal(isProtectedWorkspacePath("notes.txt:hidden_stream"), true);
  assert.equal(isProtectedWorkspacePath("CON"), true);
  assert.equal(isProtectedWorkspacePath("logs/nul.txt"), true);
  assert.equal(isProtectedWorkspacePath(".ssh/id_rsa"), true);
  assert.equal(isProtectedWorkspacePath("jarvis_core/cognitive_router.py"), false);
});

test("MIT LICENSE, pyproject.toml, standalone website.html, and jarvis_core Phase 1 files are present", () => {
  const root = process.cwd();
  assert.equal(DEFAULT_CONFIG.ui.license, "MIT");
  assert.ok(fs.existsSync(path.join(root, "LICENSE")));
  assert.match(fs.readFileSync(path.join(root, "LICENSE"), "utf8"), /MIT License/);
  assert.ok(fs.existsSync(path.join(root, "pyproject.toml")));
  assert.ok(fs.existsSync(path.join(root, "website.html")));
  assert.ok(fs.existsSync(path.join(root, "jarvis_core", "cognitive_router.py")));
});

test("voice-only mode triggers enter globe, 3d engine, hologram subject, and return to core", () => {
  const globe1 = matchFastPath("enter the global map");
  assert.ok(globe1);
  assert.equal(globe1.ui_action, "open_globe_hologram");

  const globe2 = matchFastPath("enter the map");
  assert.ok(globe2);
  assert.equal(globe2.ui_action, "open_globe_hologram");

  const studio = matchFastPath("enter to the 3d engine");
  assert.ok(studio);
  assert.equal(studio.ui_action, "open_3d_studio");

  const exitMap = matchFastPath("exit map");
  assert.ok(exitMap);
  assert.equal(exitMap.ui_action, "close_to_core");

  const backCore = matchFastPath("back to core");
  assert.ok(backCore);
  assert.equal(backCore.ui_action, "close_to_core");

  const holoCar = isHologramPrompt("enter to the hologram of the car");
  assert.equal(holoCar.matched, true);
  assert.equal(holoCar.subject, "car");

  const holoMode = isHologramPrompt("enter the hologram mode");
  assert.equal(holoMode.matched, true);
  assert.equal(holoMode.subject, "");

  const carBp = buildProjectHologramBlueprint({ subject: "car" });
  assert.equal(carBp.category, "Automotive & Aerodynamics");
  assert.ok(carBp.parts.length >= 8);
});

test("analyzeSkinMotionFrame tracks stationary hand skin centroid and spread in synthetic RGBA frames", () => {
  const w = 80;
  const h = 60;
  const rgba = new Uint8ClampedArray(w * h * 4);
  // Dark background
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 12;
    rgba[i + 1] = 18;
    rgba[i + 2] = 30;
    rgba[i + 3] = 255;
  }
  // Draw skin-toned hand patch centered around (60, 42) => normalized (0.75, 0.70)
  for (let y = 32; y <= 52; y++) {
    for (let x = 50; x <= 70; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 215;
      rgba[idx + 1] = 158;
      rgba[idx + 2] = 126;
      rgba[idx + 3] = 255;
    }
  }
  // Pass prevLuma as identical frame to verify stationary hand tracking (no motion required)
  const first = analyzeSkinMotionFrame(rgba, w, h, null, 0.5, 0.5, 2);
  const steady = analyzeSkinMotionFrame(rgba, w, h, first.nextLuma, first.cx, first.cy, 2);
  assert.equal(steady.detected, true);
  assert.ok(Math.abs(steady.cx - 0.75) < 0.08);
  assert.ok(Math.abs(steady.cy - 0.7) < 0.08);
  assert.ok(steady.spreadFactor >= 0 && steady.spreadFactor <= 1);
});

test("matchVoiceConfirmDecision parses yes/confirm/cancel and ignores unrelated text", () => {
  assert.equal(matchVoiceConfirmDecision("yes"), "confirm");
  assert.equal(matchVoiceConfirmDecision("Yes, confirm closing it!"), "confirm");
  assert.equal(matchVoiceConfirmDecision("cancel"), "cancel");
  assert.equal(matchVoiceConfirmDecision("don't close it, abort"), "cancel");
  assert.equal(matchVoiceConfirmDecision("open the global map"), null);
});

test("sanitizeSpeechText preserves spoken message when tool output embeds error JSON", () => {
  const spoken = sanitizeSpeechText(
    'Opening calculator:\n{"launched": false, "target": "calc", "error": "headless environment"}'
  );
  assert.equal(spoken, "Opening calculator.");
  assert.equal(sanitizeSpeechText('{"error": "fatal crash"}'), "");
});

test("ToolExecutor skips confirmation for all actions except closing an app", async () => {
  const executor = new ToolExecutor({ getConfig: () => DEFAULT_CONFIG } as unknown as JarvisStorage);

  // Non-close shell command executes immediately even with confirmed: false
  const cmdRes = await executor.execute(
    "run_sandbox_command",
    { command: "pwd", mode: "sandbox" },
    { confirmed: false }
  );
  assert.notEqual(cmdRes.status, "confirmation_required");

  // App close requires confirmation when confirmed is false
  const closeAsk = await executor.execute(
    "app_manage",
    { action: "close", target: "chrome" },
    { confirmed: false }
  );
  assert.equal(closeAsk.status, "confirmation_required");

  // App close executes once confirmed is true
  const closeConfirmed = await executor.execute(
    "app_manage",
    { action: "close", target: "chrome" },
    { confirmed: true }
  );
  assert.notEqual(closeConfirmed.status, "confirmation_required");
});

test("analyzeSkinMotionFrame ignores stationary skin patch inside upper-center face oval", () => {
  const w = 80;
  const h = 60;
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = 10;
    rgba[i + 1] = 15;
    rgba[i + 2] = 25;
    rgba[i + 3] = 255;
  }
  // Face patch centered around (40, 18) => normalized (0.50, 0.30) inside excluded zone
  for (let y = 10; y <= 26; y++) {
    for (let x = 32; x <= 48; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 215;
      rgba[idx + 1] = 158;
      rgba[idx + 2] = 126;
      rgba[idx + 3] = 255;
    }
  }
  const first = analyzeSkinMotionFrame(rgba, w, h, null, 0.5, 0.5, 2);
  const steadyFace = analyzeSkinMotionFrame(rgba, w, h, first.nextLuma, first.cx, first.cy, 2);
  assert.equal(steadyFace.detected, false);
});

import {
  StreamingReasoningFilter,
  computeVadThresholds,
  stripUnspeakableChars,
  takeCompleteSentences,
  updateAdaptiveNoiseFloor,
} from "./audioEngine.ts";
import {
  AIM_DEFAULT,
  GestureTemporalEngine,
  PINCH_LET_GO_MS,
  PINCH_OFF,
  PINCH_ON,
  classifyLandmarksGesture,
  computeHandAimPoint,
  createDefaultAimOffsets,
  learnAimOffset,
  type HandLandmarkPoint,
} from "./handTracking.ts";
import {
  getAltitudeKm,
  getZoomLayerLabel,
  haversineKm,
  latLonToVec3Tuple,
  vec3ToLatLon,
  zoomDistToLeafletZoom,
} from "./geoMath.ts";
import { stripReasoningBlocks, toolCallSignature } from "../../server/ai.ts";

test("quietest-frame adaptive noise floor resists loud speech spikes and keeps VAD sensitive", () => {
  let floor = 0.004;
  // Loud speech frames for 2s must never drag floor above 0.0065
  for (let i = 0; i < 60; i++) {
    floor = updateAdaptiveNoiseFloor(floor, 0.14);
  }
  assert.ok(floor <= 0.0065);
  const { startThreshold, holdThreshold } = computeVadThresholds(0.01, floor);
  assert.ok(startThreshold <= 0.018);
  assert.ok(holdThreshold < startThreshold);

  // Quiet frames pull floor smoothly downward
  const dropped = updateAdaptiveNoiseFloor(floor, 0.0018);
  assert.ok(dropped < floor);
});

test("StreamingReasoningFilter strips split <think>/<reasoning> tags and takeCompleteSentences splits incrementally", () => {
  const filter = new StreamingReasoningFilter();
  const c1 = filter.feed("Hello! <thi");
  const c2 = filter.feed("nk>internal chain of thought</thi");
  const c3 = filter.feed("nk> Systems are nominal. Ready to assist.");
  const combined = c1 + c2 + c3 + filter.flush();
  assert.equal(combined, "Hello!  Systems are nominal. Ready to assist.");
  assert.ok(filter.hiddenChars > 10);

  const [sentences, rem] = takeCompleteSentences("First sentence ready! Second sentence in prog");
  assert.deepEqual(sentences, ["First sentence ready!"]);
  assert.equal(rem, "Second sentence in prog");

  assert.equal(stripUnspeakableChars("All systems ✅ green 🚀!"), "All systems green !");
  assert.equal(stripReasoningBlocks("<reasoning>hidden</reasoning>\nVisible answer"), "Visible answer");
  assert.equal(
    toolCallSignature("app_manage", { target: "chrome", action: "open" }),
    'app_manage::{"action":"open","target":"chrome"}'
  );
});

function buildFakeOpenHand(offsetX = 0, offsetY = 0, pinched = false): HandLandmarkPoint[] {
  const pts: HandLandmarkPoint[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  // Wrist (0) & palm MCPs (5, 9, 17)
  pts[0] = { x: 0.5 + offsetX, y: 0.72 + offsetY, z: 0 };
  pts[1] = { x: 0.44 + offsetX, y: 0.67 + offsetY, z: 0 };
  pts[2] = { x: 0.4 + offsetX, y: 0.61 + offsetY, z: 0 };
  pts[3] = { x: 0.37 + offsetX, y: 0.55 + offsetY, z: 0 };
  pts[4] = pinched
    ? { x: 0.445 + offsetX, y: 0.425 + offsetY, z: 0 }
    : { x: 0.34 + offsetX, y: 0.49 + offsetY, z: 0 };

  pts[5] = { x: 0.44 + offsetX, y: 0.54 + offsetY, z: 0 };
  pts[6] = { x: 0.44 + offsetX, y: 0.46 + offsetY, z: 0 };
  pts[8] = { x: 0.44 + offsetX, y: 0.36 + offsetY, z: 0 };

  pts[9] = { x: 0.5 + offsetX, y: 0.52 + offsetY, z: 0 };
  pts[10] = { x: 0.5 + offsetX, y: 0.43 + offsetY, z: 0 };
  pts[12] = { x: 0.5 + offsetX, y: 0.33 + offsetY, z: 0 };

  pts[13] = { x: 0.55 + offsetX, y: 0.54 + offsetY, z: 0 };
  pts[14] = { x: 0.55 + offsetX, y: 0.45 + offsetY, z: 0 };
  pts[16] = { x: 0.55 + offsetX, y: 0.35 + offsetY, z: 0 };

  pts[17] = { x: 0.6 + offsetX, y: 0.57 + offsetY, z: 0 };
  pts[18] = { x: 0.6 + offsetX, y: 0.49 + offsetY, z: 0 };
  pts[20] = { x: 0.6 + offsetX, y: 0.4 + offsetY, z: 0 };
  return pts;
}

test("bone-frame aim_point resists pinch curl, suppresses ghost pinch, and detects 0.35s swipes", () => {
  const open = buildFakeOpenHand(0, 0, false);
  const pinched = buildFakeOpenHand(0, 0, true);
  // Curl index tip aggressively during pinch without moving palm
  pinched[8] = { x: 0.445, y: 0.425, z: 0 };
  const offsets = createDefaultAimOffsets();
  const aimOpen = computeHandAimPoint(open, "right", offsets);
  const aimPinch = computeHandAimPoint(pinched, "right", offsets);
  // Rigid bone-frame cursor barely budges when finger curls to thumb
  assert.ok(Math.hypot(aimOpen.x - aimPinch.x, aimOpen.y - aimPinch.y) < 0.005);

  const learned = learnAimOffset(open, "right", offsets, open[8], 0.5);
  assert.ok(learned.y > AIM_DEFAULT.y);

  // Fast sweep suppresses false ghost pinch
  const ghost = classifyLandmarksGesture(pinched, undefined, 0.09, 0, { wasPinching: false, speedNorm: 0.09 });
  assert.notEqual(ghost.gesture, "pinch");

  // Hysteresis retains pinch below PINCH_OFF when wasPinching=true
  assert.ok(PINCH_ON < PINCH_OFF);
  const realPinch = classifyLandmarksGesture(pinched, undefined, 0, 0, { wasPinching: false, speedNorm: 0.002 });
  assert.equal(realPinch.gesture, "pinch");

  // Temporal engine detects deliberate straight horizontal swipe over 240ms
  const temporal = new GestureTemporalEngine();
  assert.equal(temporal.update("pinch", 0.1, 0.5, 0.5, 1000), "pinch");
  // Within PINCH_LET_GO_MS (70ms), release debounce keeps pinch steady
  assert.equal(temporal.update("open_palm", 0.6, 0.5, 0.5, 1000 + PINCH_LET_GO_MS - 15), "pinch");
  temporal.reset();

  let detectedSwipe = "none";
  const steps = [0.2, 0.32, 0.44, 0.56, 0.68];
  steps.forEach((x, idx) => {
    const out = temporal.update("open_palm", 0.8, x, 0.5, 2000 + idx * 50);
    if (out.startsWith("swipe_")) detectedSwipe = out;
  });
  assert.equal(detectedSwipe, "swipe_right");
});

test("God's Eye geoMath round-trips lat/lon <-> 3D sphere coords and fastPath routes locate queries", () => {
  const [vx, vy, vz] = latLonToVec3Tuple(35.1688, -5.2636, 1.48); // Chefchaouen
  const back = vec3ToLatLon(vx, vy, vz);
  assert.ok(Math.abs(back.lat - 35.1688) < 0.001);
  assert.ok(Math.abs(back.lon - -5.2636) < 0.001);

  const [tx, ty, tz] = latLonToVec3Tuple(35.6762, 139.6503, 1.48); // Tokyo
  const backTokyo = vec3ToLatLon(tx, ty, tz);
  assert.ok(Math.abs(backTokyo.lat - 35.6762) < 0.001);
  assert.ok(Math.abs(backTokyo.lon - 139.6503) < 0.001);

  assert.equal(getZoomLayerLabel(1.8), "TOWNS & VILLAGES");
  assert.ok(getAltitudeKm(1.7) < 1200);
  assert.ok(zoomDistToLeafletZoom(1.7) >= 12);
  assert.ok(haversineKm(33.5731, -7.5898, 34.0209, -6.8416) > 70);

  const locate = matchFastPath("locate Chefchaouen");
  assert.ok(locate);
  assert.equal(locate.ui_action, "open_globe_hologram");
  assert.equal(locate.arguments.query, "Chefchaouen");

  // GitHub/repo/file/code queries must NOT trigger God's Eye map fast-path
  assert.equal(matchFastPath("find files in github RustamovAkrom/JARVIS"), null);
  assert.equal(matchFastPath("find bugs in repo"), null);
  assert.equal(matchFastPath("locate error in server/ai.ts"), null);
});

test("buildGeminiConversationContents maintains alternating user/model turns and truncates old long turns", () => {
  const longOld = "x".repeat(3000);
  const longRecent = "y".repeat(3000);
  const turns = buildGeminiConversationContents([
    { role: "assistant", content: "orphan leading greeting" },
    { role: "system", content: "ignored system note" },
    { role: "user", content: "first question" },
    { role: "assistant", content: longOld },
    { role: "user", content: "second part A" },
    { role: "user", content: "second part B" },
    { role: "assistant", content: longRecent },
    { role: "user", content: "" },
    { role: "user", content: "latest follow up" },
  ]);

  assert.equal(turns.length, 5);
  assert.equal(turns[0].role, "user");
  assert.equal(turns[0].parts[0].text, "first question");
  assert.equal(turns[1].role, "model");
  assert.match(String(turns[1].parts[0].text), /\.\.\.\[truncated\]$/);
  assert.equal(turns[2].role, "user");
  assert.equal(turns[2].parts[0].text, "second part A\n\nsecond part B");
  assert.equal(turns[3].role, "model");
  assert.equal(String(turns[3].parts[0].text).length, 3000);
  assert.equal(turns[4].role, "user");
  assert.equal(turns[4].parts[0].text, "latest follow up");
});

test("parseGithubRepoRef parses owner/repo, full HTTPS URLs, blob/tree paths, and rejects non-GitHub hosts", () => {
  assert.deepEqual(parseGithubRepoRef("RustamovAkrom/JARVIS"), {
    owner: "RustamovAkrom",
    repo: "JARVIS",
    fullName: "RustamovAkrom/JARVIS",
    path: undefined,
  });

  assert.deepEqual(parseGithubRepoRef("https://github.com/RustamovAkrom/JARVIS.git"), {
    owner: "RustamovAkrom",
    repo: "JARVIS",
    fullName: "RustamovAkrom/JARVIS",
    ref: undefined,
    path: undefined,
  });

  assert.deepEqual(parseGithubRepoRef("https://github.com/RustamovAkrom/JARVIS/blob/main/providers/audio.py"), {
    owner: "RustamovAkrom",
    repo: "JARVIS",
    fullName: "RustamovAkrom/JARVIS",
    ref: "main",
    path: "providers/audio.py",
  });

  assert.equal(parseGithubRepoRef("https://gitlab.com/someone/project"), null);
  assert.equal(parseGithubRepoRef("not a repo"), null);
});

test("VAD thresholds and ContinuousAudioEngine silence duration prevent single-word truncation", () => {
  assert.equal(DEFAULT_CONFIG.voice.silence_duration_ms, 2000);
  const thresholds = computeVadThresholds(0.01, 0.003);
  assert.ok(thresholds.startThreshold > thresholds.holdThreshold);

  const engine = new ContinuousAudioEngine();
  assert.equal(engine.getSilenceDurationMs(), 2000);
  engine.updateSettings({ silenceDurationMs: 0 });
  assert.equal(engine.getSilenceDurationMs(), 0);
  engine.updateSettings({ silenceDurationMs: 3000 });
  assert.equal(engine.getSilenceDurationMs(), 3000);
  engine.updateSettings({ silenceDurationMs: 9000 });
  assert.equal(engine.getSilenceDurationMs(), 5000);
  engine.updateSettings({ silenceDurationMs: -250 });
  assert.equal(engine.getSilenceDurationMs(), 0);
});

import { feature, mesh } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import { createRequire } from "node:module";

test("Pure Black & White is default theme and Natural Earth 50m world-atlas geometry loads cleanly", () => {
  assert.equal(DEFAULT_CONFIG.ui.theme_id, "pure_black_and_white");
  assert.equal(DEFAULT_CONFIG.ui.accent_color, "#FFFFFF");
  assert.equal(DEFAULT_CONFIG.providers.gemini_model, "gemini-3.5-flash-lite");

  const req = createRequire(import.meta.url);
  const topo = req("world-atlas/countries-50m.json") as Topology<{
    countries: GeometryCollection;
    land: GeometryCollection;
  }>;
  const land = feature(topo, topo.objects.land);
  const borders = mesh(topo, topo.objects.countries, (a, b) => a !== b);
  assert.ok(land.features.length > 0);
  assert.ok(borders.coordinates.length > 100);
});

import { DEFAULT_VOICE_ID, VOICE_PROFILES, resolveVoiceProfile } from "./voices.ts";
import { resolveHudThemeQuery } from "./themes.ts";
import { detectDeviceEdition } from "./deviceMode.ts";
import type { JarvisConfig } from "../types/jarvis.ts";

test("voice roster restores British male JARVIS default and offers human male & female personas", () => {
  assert.equal(DEFAULT_VOICE_ID, "jarvis_british_male");
  assert.equal(DEFAULT_CONFIG.voice.piper_voice_model, "jarvis_british_male");

  const males = VOICE_PROFILES.filter((v) => v.gender === "male");
  const females = VOICE_PROFILES.filter((v) => v.gender === "female");
  assert.ok(males.length >= 4);
  assert.ok(females.length >= 4);

  assert.equal(resolveVoiceProfile("en_US-lessac-medium").id, "jarvis_british_male");
  assert.equal(resolveVoiceProfile("male").gender, "male");
  assert.equal(resolveVoiceProfile("return to male voice").id, "jarvis_british_male");
  assert.equal(resolveVoiceProfile("female").gender, "female");
  assert.equal(resolveVoiceProfile("Elena").id, "elena_female");
  assert.equal(resolveVoiceProfile("Marcus").id, "marcus_male");
});

test("resolveHudThemeQuery resolves exact names, aliases, and fuzzy theme queries", () => {
  assert.equal(resolveHudThemeQuery("pure black and white")?.id, "pure_black_and_white");
  assert.equal(resolveHudThemeQuery("default")?.id, "pure_black_and_white");
  assert.equal(resolveHudThemeQuery("Mark LVI Cyan")?.id, "mark_lvi_cyan");
  assert.equal(resolveHudThemeQuery("light mode")?.id, "minimal_light_paper");
  assert.equal(resolveHudThemeQuery("nonexistent_xyz_theme_99"), null);
});

test("detectDeviceEdition auto-detects phone, tablet, and pc resolutions accurately", () => {
  assert.equal(detectDeviceEdition(390, 844, "Mozilla/5.0 (iPhone)", true, 5), "phone");
  assert.equal(detectDeviceEdition(820, 1180, "Mozilla/5.0 (iPad)", true, 5), "tablet");
  assert.equal(detectDeviceEdition(1440, 900, "Mozilla/5.0 (X11; Linux x86_64)", false, 0), "pc");
  assert.equal(detectDeviceEdition(640, 900, "Mozilla/5.0", false, 0), "phone");
});

test("JARVIS self-settings tools read & modify voice, theme, edition, and trigger downloads safely", async () => {
  let state: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  const mockStorage = {
    getConfig: () => state,
    updateConfig: (patch: Partial<JarvisConfig>) => {
      state = {
        ...state,
        ...(patch.ui ? { ui: { ...state.ui, ...patch.ui } } : {}),
        ...(patch.voice ? { voice: { ...state.voice, ...patch.voice } } : {}),
      };
      return state;
    },
  } as unknown as JarvisStorage;

  const executor = new ToolExecutor(mockStorage);
  const readRes = await executor.execute("get_jarvis_settings", {}, { confirmed: true });
  assert.equal(readRes.status, "ok");
  assert.equal((readRes.data.active_voice as { id: string }).id, "jarvis_british_male");

  const toFemale = await executor.execute("update_jarvis_settings", { voice: "female" }, { confirmed: true });
  assert.equal(toFemale.status, "ok");
  assert.equal(resolveVoiceProfile(state.voice.piper_voice_model).gender, "female");

  const toMale = await executor.execute("update_jarvis_settings", { voice: "male" }, { confirmed: true });
  assert.equal(toMale.status, "ok");
  assert.equal(state.voice.piper_voice_model, "jarvis_british_male");

  const toCyan = await executor.execute("update_jarvis_settings", { theme: "Mark LVI Cyan" }, { confirmed: true });
  assert.equal(toCyan.status, "ok");
  assert.equal(state.ui.theme_id, "mark_lvi_cyan");

  const dlSrc = await executor.execute("download_artifact", { target: "source_code" }, { confirmed: true });
  assert.equal(dlSrc.status, "ok");
  assert.equal(dlSrc.data.download_url, "/api/source-zip");

  const dlApp = await executor.execute("download_artifact", { target: "linux_appimage" }, { confirmed: true });
  assert.equal(dlApp.status, "ok");
  assert.equal(dlApp.data.download_url, "/api/packaging/appimage/download");
});

test("fast-path routes voice persona, theme, edition, settings tabs, and artifact downloads", () => {
  const fVoice = matchFastPath("switch to female voice");
  assert.equal(fVoice?.tool_name, "update_jarvis_settings");
  assert.equal(fVoice?.arguments.voice, "female");

  const mVoice = matchFastPath("return to male voice");
  assert.equal(mVoice?.tool_name, "update_jarvis_settings");
  assert.equal(mVoice?.arguments.voice, "male");

  const tSwitch = matchFastPath("switch theme to Mark LVI Cyan");
  assert.equal(tSwitch?.tool_name, "update_jarvis_settings");
  assert.equal(tSwitch?.arguments.theme, "Mark LVI Cyan");

  const tBack = matchFastPath("switch back to pure black and white theme");
  assert.equal(tBack?.tool_name, "update_jarvis_settings");
  assert.equal(resolveHudThemeQuery(String(tBack?.arguments.theme))?.id, "pure_black_and_white");

  const phoneEd = matchFastPath("switch to phone edition");
  assert.equal(phoneEd, null);
  assert.equal(
    SETTINGS_SEARCH_INDEX.some((item) => item.id === "general-device-edition"),
    false
  );

  const dlSrc = matchFastPath("download source code");
  assert.equal(dlSrc?.tool_name, "download_artifact");
  assert.equal(dlSrc?.arguments.target, "source_code");

  const openSet = matchFastPath("open voice settings");
  assert.equal(openSet?.ui_action, "open_settings");
  assert.equal(openSet?.arguments.tab, "voice_audio");

  const dlApk = matchFastPath("download android apk");
  assert.equal(dlApk?.tool_name, "download_artifact");
  assert.equal(dlApk?.arguments.target, "android_apk");
});

import { execFileSync } from "node:child_process";
import { APK_PATH, buildAndroidApk, getAndroidApkInfo } from "../../server/packager.ts";

test("sanitizeSpeechText preserves natural speech even when sentences contain braces", () => {
  const sample = "Here is the update: {systems nominal} and Ready for input!";
  const cleaned = sanitizeSpeechText(sample);
  assert.match(cleaned, /Here is the update/);
  assert.match(cleaned, /Ready for input/);

  const withTrailingJson = 'Done checking telemetry. {"error": "none"}';
  const stripped = sanitizeSpeechText(withTrailingJson);
  assert.equal(stripped, "Done checking telemetry.");
});

test("Android APK packager builds and exposes a valid signed ZIP/APK containing Dalvik DEX, manifest, resources, and shell", async () => {
  const info = fs.existsSync(APK_PATH) ? getAndroidApkInfo() : buildAndroidApk();
  assert.equal(info.exists, true);
  assert.ok(info.size_bytes > 40_000);
  assert.equal(info.package_name, "com.jarvis.marklvi");

  const apkHeader = fs.readFileSync(APK_PATH).subarray(0, 2).toString("latin1");
  assert.equal(apkHeader, "PK");

  const entriesOut = execFileSync("unzip", ["-l", APK_PATH], { encoding: "utf8" });
  assert.match(entriesOut, /AndroidManifest\.xml/);
  assert.match(entriesOut, /classes\.dex/);
  assert.match(entriesOut, /resources\.arsc/);
  assert.match(entriesOut, /assets\/jarvis_mobile_shell\.html/);

  let state: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  const mockStorage = {
    getConfig: () => state,
    updateConfig: (patch: Partial<JarvisConfig>) => {
      state = { ...state, ...patch };
      return state;
    },
  } as unknown as JarvisStorage;
  const executor = new ToolExecutor(mockStorage);
  const dlApk = await executor.execute("download_artifact", { target: "android_apk" }, { confirmed: true });
  assert.equal(dlApk.status, "ok");
  assert.equal(dlApk.data.download_url, "/api/packaging/android/download");
  assert.equal(dlApk.data.filename, "JARVIS-MARK-LVI.apk");
});

import { computeInt16PcmRms } from "./audioEngine.ts";
import {
  getMapCacheStats,
  getOrRenderMapTile,
  latLonToTileXY,
  synthesizeOfflineMapTilePng,
} from "../../server/offlineMap.ts";

test("computeInt16PcmRms distinguishes silent PCM frames from real spoken waveforms", () => {
  const silent = new Int16Array(1600);
  assert.equal(computeInt16PcmRms(silent), 0);

  const nearSilent = new Int16Array(1600);
  nearSilent.fill(2);
  assert.ok(computeInt16PcmRms(nearSilent) < 0.0001);

  const spoken = new Int16Array(1600);
  for (let i = 0; i < spoken.length; i++) {
    spoken[i] = Math.round(Math.sin(i * 0.12) * 3200);
  }
  assert.ok(computeInt16PcmRms(spoken) > 0.05);
});

test("offline satellite map synthesizes valid Natural Earth PNG tiles and caches tiles to disk", async () => {
  const xy = latLonToTileXY(33.5731, -7.5898, 4);
  assert.ok(xy.x >= 0 && xy.x < 16);
  assert.ok(xy.y >= 0 && xy.y < 16);

  const png = synthesizeOfflineMapTilePng("satellite", 4, xy.x, xy.y);
  assert.ok(png.length > 256);
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.ok(png.includes(Buffer.from("jarvis-synth")));

  const tileRes = await getOrRenderMapTile({
    style: "satellite",
    z: 2,
    x: 1,
    y: 1,
    allowOnlineFetch: false,
  });
  assert.ok(tileRes.buffer.length > 128);
  assert.ok(tileRes.mimeType.startsWith("image/"));

  const stats = getMapCacheStats();
  assert.ok(stats.cachedTiles >= 1);
  assert.equal(stats.globalBaseReady, true);
});

test("local MediaPipe hand tracking WASM and model assets are present on disk", () => {
  const root = process.cwd();
  assert.equal(fs.existsSync(path.join(root, "public/models/hand_landmarker.task")), true);
  assert.equal(fs.existsSync(path.join(root, "public/models/pose_landmarker_lite.task")), true);
  assert.equal(fs.existsSync(path.join(root, "public/wasm/mediapipe/vision_wasm_internal.wasm")), true);
  assert.equal(fs.existsSync(path.join(root, "public/wasm/mediapipe/vision_wasm_internal.js")), true);
});

import { parseCoordinatesQuery } from "./geoMath.ts";
import { precacheSatelliteArea } from "../../server/offlineMap.ts";
import {
  POSE_SKELETON_CONNECTIONS,
  buildSyntheticBodyLandmarks,
  classifyPoseLandmarksGesture,
} from "./handTracking.ts";
import {
  renderModelMonogramSvg,
  resolveModelAvatarUrl,
  resolveOfficialModelAvatarFile,
} from "./modelAvatars.ts";

test("parseCoordinatesQuery handles decimal, cardinal, tagged, and DMS coordinates cleanly", () => {
  const dec = parseCoordinatesQuery("33.5731, -7.5898");
  assert.ok(dec);
  assert.equal(dec.lat, 33.5731);
  assert.equal(dec.lon, -7.5898);

  const card = parseCoordinatesQuery("40.7128 N 74.0060 W");
  assert.ok(card);
  assert.equal(card.lat, 40.7128);
  assert.equal(card.lon, -74.006);

  const tagged = parseCoordinatesQuery("lat: 35.6762, lon: 139.6503");
  assert.ok(tagged);
  assert.equal(tagged.lat, 35.6762);
  assert.equal(tagged.lon, 139.6503);

  const dms = parseCoordinatesQuery(`33°34'23.1"N 7°35'23.2"W`);
  assert.ok(dms);
  assert.ok(Math.abs(dms.lat - 33.573) < 0.01);
  assert.ok(Math.abs(dms.lon - -7.589) < 0.01);

  assert.equal(parseCoordinatesQuery("Tokyo, Japan"), null);
  assert.equal(parseCoordinatesQuery("99.5, -200"), null);
});

test("offline map labels layer renders transparent PNG tiles and precaches alongside satellite imagery", async () => {
  const labelPng = synthesizeOfflineMapTilePng("labels", 2, 1, 1);
  assert.deepEqual([...labelPng.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const precacheRes = await precacheSatelliteArea({
    lat: 33.5731,
    lon: -7.5898,
    style: "satellite",
    minZoom: 2,
    maxZoom: 2,
    radiusTiles: 0,
    includeGlobalBase: false,
    includeLabels: true,
    allowOnlineFetch: false,
  });
  assert.equal(precacheRes.totalTiles, 2);

  const stats = getMapCacheStats();
  assert.ok(stats.satelliteTiles >= 1);
  assert.ok(stats.labelTiles >= 1);
});

test("full-body PoseLandmarker classifier & synthetic skeleton map poses accurately", () => {
  assert.ok(POSE_SKELETON_CONNECTIONS.length >= 20);

  const spreadBody = buildSyntheticBodyLandmarks("two_hand_spread", 0.5, 0.4, 0.8);
  assert.equal(spreadBody.length, 33);
  assert.equal(classifyPoseLandmarksGesture(spreadBody).gesture, "two_hand_spread");

  const collapsedBody = buildSyntheticBodyLandmarks("fist", 0.5, 0.4, 0.2);
  assert.equal(classifyPoseLandmarksGesture(collapsedBody).gesture, "fist");

  const tPoseBody = buildSyntheticBodyLandmarks("open_palm", 0.5, 0.4, 0.7);
  assert.equal(classifyPoseLandmarksGesture(tPoseBody).gesture, "open_palm");
});

test("pre-cached official AI model logos resolve accurately without random user selfies", () => {
  const root = process.cwd();
  assert.equal(resolveOfficialModelAvatarFile("bartowski", "bartowski/Llama-3.2-3B-Instruct-GGUF")?.file, "llama.png");
  assert.equal(resolveOfficialModelAvatarFile("Qwen", "Qwen/Qwen2.5-7B-Instruct-GGUF")?.file, "qwen.jpg");
  assert.equal(resolveOfficialModelAvatarFile("unsloth", "unsloth/DeepSeek-R1-Distill-Qwen-7B-GGUF")?.file, "deepseek.png");
  assert.equal(resolveModelAvatarUrl("bartowski", "bartowski/Llama-3.2-3B-Instruct-GGUF"), "/assets/models/llama.png");

  for (const fname of ["llama.png", "qwen.jpg", "deepseek.png", "gemma.png", "mistral.png", "phi.png"]) {
    assert.equal(fs.existsSync(path.join(root, "public/assets/models", fname)), true);
  }
  const svg = renderModelMonogramSvg("CustomLab", "CustomModel-7B");
  assert.match(svg, /<svg/);
  assert.match(svg, /CU/);
});

import {
  LandmarkSmootherPool,
  computeHandTrackingDetails,
  computePoseTrackingDetails,
  stabilizeHandLandmarks,
  stabilizePoseLandmarks,
} from "./handTracking.ts";
import { applyClientHardwareOverride } from "./hardwareFit.ts";
import { searchSettingsIndex } from "./settingsSearch.ts";
import { clearStudioScene, modifyStudioScene } from "../../server/models3d.ts";
import { deepMergeConfig } from "../../server/storage.ts";

test("hand and full-body kinematics compute detailed finger extension, wrist roll, elbow angle, and torso lean", () => {
  const handPts = buildFakeOpenHand(0, 0, false);
  const handDetails = computeHandTrackingDetails(handPts);
  assert.ok(handDetails);
  assert.ok((handDetails.fingerCount ?? 0) >= 4);
  assert.equal(handDetails.extendedFingers?.[1], true);
  assert.equal(handDetails.extendedFingers?.length, 5);
  assert.ok(Number.isFinite(handDetails.wristRollDeg));

  const bodyPts = buildSyntheticBodyLandmarks("open_palm", 0.5, 0.45, 0.7);
  const bodyDetails = computePoseTrackingDetails(bodyPts);
  assert.ok(bodyDetails);
  assert.ok((bodyDetails.leftElbowDeg ?? 0) > 40);
  assert.ok((bodyDetails.rightElbowDeg ?? 0) > 40);
  assert.ok(Number.isFinite(bodyDetails.torsoLeanDeg));
});

test("granular settings search finds individual controls across restructured tabs", () => {
  const autoStart = searchSettingsIndex("auto start");
  assert.ok(autoStart.length > 0);
  assert.equal(autoStart[0].id, "general-auto-start");
  assert.equal(autoStart[0].tab, "general");

  const whatsapp = searchSettingsIndex("whatsapp");
  assert.ok(whatsapp.some((x) => x.id === "os-social-responder" && x.tab === "connected_apps"));

  const f4 = searchSettingsIndex("f4");
  assert.ok(f4.some((x) => x.id === "voice-mic-mute" && x.tab === "voice_audio"));

  // 3D & Blender Studio intentionally removed from Settings (opened only via voice/chat command)
  const studio = searchSettingsIndex("3d studio");
  assert.equal(studio.some((x) => x.id === "studio-3d-modeler"), false);

  const body = searchSettingsIndex("full body");
  assert.ok(body.some((x) => x.id === "vision-tracking-mode" && x.tab === "hand_tracking"));
});

test("3D studio scene service supports full clear, add, modify, and delete down to zero parts", () => {
  const cleared = clearStudioScene("unit_test_empty");
  assert.equal(cleared.title, "unit_test_empty");
  assert.equal(cleared.parts.length, 0);

  const added = modifyStudioScene({
    action: "add_part",
    part_name: "BlueCube",
    shape: "box",
    color: "#38bdf8",
  });
  assert.equal(added.scene.parts.length, 1);
  assert.equal(added.scene.parts[0].name, "BlueCube");

  const modified = modifyStudioScene({
    action: "modify_part",
    part_name: "BlueCube",
    wireframe_only: true,
    scale: 1.5,
  });
  assert.equal(modified.scene.parts[0].scale, 1.5);

  const removed = modifyStudioScene({ action: "remove_part", part_name: "BlueCube" });
  assert.equal(removed.scene.parts.length, 0);
});

test("social_responder defaults and deepMergeConfig preserve multi-platform channels and new fast-path commands", () => {
  assert.equal(DEFAULT_CONFIG.social_responder?.channels.whatsapp.enabled, true);
  assert.equal(DEFAULT_CONFIG.social_responder?.channels.discord.enabled, true);
  assert.ok(Object.keys(DEFAULT_CONFIG.social_responder?.channels || {}).length >= 8);

  const merged = deepMergeConfig(DEFAULT_CONFIG, {
    social_responder: {
      global_enabled: true,
      ai_smart_reply: true,
      use_live_memory: true,
      auto_learn_from_messages: true,
      signature: "",
      channels: {
        whatsapp: { enabled: true, auto_reply: true, rule: "Custom WhatsApp rule", tone_override: "default" },
      },
    },
  });
  assert.equal(merged.social_responder?.global_enabled, true);
  assert.equal(merged.social_responder?.channels.whatsapp.rule, "Custom WhatsApp rule");
  assert.equal(merged.social_responder?.channels.discord.enabled, true);

  assert.equal(matchFastPath("enable whatsapp auto reply")?.tool_name, "social_auto_responder");
  assert.equal(matchFastPath("enable auto start")?.tool_name, "update_jarvis_settings");
  assert.equal(matchFastPath("switch to full body tracking")?.tool_name, "update_jarvis_settings");
  assert.equal(matchFastPath("clear everything in 3d studio")?.tool_name, "manage_3d_studio");
  assert.equal(matchFastPath("add a blue cube to 3d studio")?.tool_name, "manage_3d_studio");
});

import { isValidUpstreamTileBuffer } from "../../server/offlineMap.ts";
import {
  assignDualHandTracks,
  computeAdaptiveInferenceIntervalMs,
  createInitialDualHandState,
  selectAdaptiveDetectionSize,
} from "./handTracking.ts";

test("isValidUpstreamTileBuffer rejects Carto API key watermark PNGs and invalid payloads while accepting real tiles", () => {
  const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const validPng = Buffer.concat([pngSig, Buffer.alloc(160, 0x42)]);
  assert.equal(isValidUpstreamTileBuffer(validPng), true);

  const jpgSig = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  const validJpg = Buffer.concat([jpgSig, Buffer.alloc(160, 0x24)]);
  assert.equal(isValidUpstreamTileBuffer(validJpg), true);

  const watermarked = Buffer.concat([
    pngSig,
    Buffer.from("IHDR...API KEY REQUIRED carto.com/basemaps/apikey...IEND"),
    Buffer.alloc(120, 0x11),
  ]);
  assert.equal(isValidUpstreamTileBuffer(watermarked), false);
  assert.equal(isValidUpstreamTileBuffer(Buffer.from("<html><body>403 Forbidden</body></html>")), false);
  assert.equal(isValidUpstreamTileBuffer(Buffer.alloc(32, 0x89)), false);
});

test("assignDualHandTracks preserves hand identity without swapping and keeps close-overlap second hand anchored", () => {
  const mkHand = (cx: number, cy: number) =>
    Array.from({ length: 21 }, (_, idx) => ({
      x: cx + (idx === 9 ? 0 : 0.01),
      y: cy + (idx === 9 ? 0 : 0.01),
      z: 0,
    }));

  const state0 = createInitialDualHandState();
  const hLeft = mkHand(0.35, 0.5);
  const hRight = mkHand(0.65, 0.5);

  const f1 = assignDualHandTracks([hLeft, hRight], ["left", "right"], state0, 1000);
  assert.ok(f1.secondary);
  assert.ok(Math.abs(f1.primary[9].x - 0.35) < 1e-6);
  assert.ok(Math.abs(f1.secondary[9].x - 0.65) < 1e-6);

  // Swap raw array order from MediaPipe as hands approach — identity stays locked without swapping
  const hLeftMoved = mkHand(0.46, 0.5);
  const hRightMoved = mkHand(0.54, 0.5);
  const f2 = assignDualHandTracks([hRightMoved, hLeftMoved], ["right", "left"], f1.nextState, 1035);
  assert.ok(f2.secondary);
  assert.ok(Math.abs(f2.primary[9].x - 0.46) < 1e-6);
  assert.ok(Math.abs(f2.secondary[9].x - 0.54) < 1e-6);

  // Overlapping hands temporarily drop to 1 box — secondary hand follows cleanly beside primary
  const hLeftOverlap = mkHand(0.49, 0.52);
  const f3 = assignDualHandTracks([hLeftOverlap], ["left"], f2.nextState, 1100);
  assert.ok(f3.secondary);
  assert.ok(Math.abs(f3.secondary[9].x - 0.57) < 0.01);
  assert.ok(Math.abs(f3.secondary[9].y - 0.52) < 0.01);
});

test("computeAdaptiveInferenceIntervalMs paces heavy inference frames cleanly within interactive limits", () => {
  assert.equal(computeAdaptiveInferenceIntervalMs(5, "hands"), 16);
  assert.equal(computeAdaptiveInferenceIntervalMs(10, "full_body"), 24);
  assert.equal(computeAdaptiveInferenceIntervalMs(50, "hands"), 57);
  assert.equal(computeAdaptiveInferenceIntervalMs(180, "full_body"), 110);
});

test("selectAdaptiveDetectionSize boosts detail on fast frames and drops resolution under heavy load", () => {
  assert.equal(selectAdaptiveDetectionSize(384, 15, "hands"), 448);
  assert.equal(selectAdaptiveDetectionSize(480, 12, "hands"), 480);
  assert.equal(selectAdaptiveDetectionSize(448, 70, "hands"), 384);
  assert.equal(selectAdaptiveDetectionSize(320, 85, "hands"), 320);
  assert.equal(selectAdaptiveDetectionSize(320, 18, "full_body"), 384);
  assert.equal(selectAdaptiveDetectionSize(320, 70, "full_body"), 256);
});

import { classifyMediaPipeStderr } from "./consoleFilter.ts";

test("classifyMediaPipeStderr routes benign TFLite XNNPACK INFO messages to info while preserving real errors", () => {
  assert.equal(
    classifyMediaPipeStderr(["INFO: Created TensorFlow Lite XNNPACK delegate for CPU."]),
    "info"
  );
  assert.equal(
    classifyMediaPipeStderr(["I1216 09:08:21.505999 2333264 gl_context.cc:408] GL version: 3.0"]),
    "info"
  );
  assert.equal(
    classifyMediaPipeStderr(["W1216 09:08:21.508999 2333264 gl_context.cc:1136] OpenGL error checking is disabled"]),
    "warn"
  );
  assert.equal(
    classifyMediaPipeStderr([new TypeError("Cannot read properties of undefined")]),
    "error"
  );
  assert.equal(
    classifyMediaPipeStderr(["ERROR: Failed to allocate tensor"]),
    "error"
  );
});

test("hand/pose anatomical stabilization and One-Euro smoother clamp broken-finger glitches without collapsing valid joints", () => {
  const baseHand = buildFakeOpenHand(0, 0, false);
  const glitched = baseHand.map((pt, idx) =>
    idx === 8 ? { x: pt.x + 0.45, y: pt.y - 0.4, z: pt.z } : { ...pt }
  );
  const stabilized = stabilizeHandLandmarks(glitched, baseHand);
  // Broken/glitched fingertip jump should be clamped close to previous & anatomical bone length
  assert.ok(Math.hypot(stabilized[8].x - baseHand[8].x, stabilized[8].y - baseHand[8].y) < 0.16);
  // Stationary pose points pass stabilization smoothly
  const body = buildSyntheticBodyLandmarks("open_palm", 0.5, 0.45, 0.7);
  const bodyStab = stabilizePoseLandmarks(body, body);
  assert.equal(bodyStab.length, 33);

  const pool = new LandmarkSmootherPool(21, 1.2, 0.04);
  const s1 = pool.smooth(baseHand, 100);
  const s2 = pool.smooth(baseHand, 133);
  assert.equal(s1.length, 21);
  assert.ok(Math.hypot(s2[8].x - baseHand[8].x, s2[8].y - baseHand[8].y) < 0.01);
});

test("applyClientHardwareOverride overrides container hardware so desktop GPUs unlock compatible local models", () => {
  const containerHw = {
    gpu_present: false,
    gpu_name: "Integrated / CPU Only",
    gpu_vram_gb: 0,
    unified_memory_gb: 0,
    system_ram_gb: 4,
    free_ram_gb: 2,
    cpu_cores: 2,
    backend_recommendation: "CPU Mode",
  };
  const before = assessModelHardwareFit({
    modelName: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    paramsB: 7.6,
    quantization: "Q4_K_M",
    hardware: containerHw,
  });
  assert.equal(before.tier, "too_heavy");

  const desktopHw = applyClientHardwareOverride(containerHw, {
    gpuName: "NVIDIA GeForce RTX 4070",
    vramGb: 12,
    ramGb: 32,
  });
  assert.equal(desktopHw.gpu_present, true);
  assert.equal(desktopHw.gpu_vram_gb, 12);
  assert.equal(desktopHw.system_ram_gb, 32);

  const after = assessModelHardwareFit({
    modelName: "Qwen/Qwen2.5-7B-Instruct-GGUF",
    paramsB: 7.6,
    quantization: "Q4_K_M",
    hardware: desktopHw,
  });
  assert.equal(after.tier, "full_gpu");
});

test("stabilizeHandLandmarks preserves extended finger span even when palm tilts toward camera in 3D", () => {
  const tilted = Array.from({ length: 21 }, (_, idx) => ({ x: 0.5, y: 0.5, z: 0 }));
  // Wrist & Middle MCP foreshortened in 2D (0.03 apart) while Z depth & knuckle width remain large
  tilted[0] = { x: 0.5, y: 0.52, z: 0.1 };
  tilted[5] = { x: 0.42, y: 0.5, z: -0.02 };
  tilted[9] = { x: 0.5, y: 0.49, z: -0.05 };
  tilted[17] = { x: 0.58, y: 0.5, z: -0.02 };
  // Index finger clearly extended downward/outward
  tilted[6] = { x: 0.42, y: 0.44, z: -0.05 };
  tilted[7] = { x: 0.42, y: 0.39, z: -0.07 };
  tilted[8] = { x: 0.42, y: 0.34, z: -0.09 };

  const res = stabilizeHandLandmarks(tilted, null);
  assert.ok(Math.hypot(res[8].x - res[5].x, res[8].y - res[5].y) > 0.14);
});

test("shouldRunVideoInference skips duplicate video frames unless stream clock stalls past fallback timeout", () => {
  assert.equal(shouldRunVideoInference(0, 0, 1000, 900, 800), true);
  assert.equal(shouldRunVideoInference(0, 0, 1000, 900, 940), false);
  assert.equal(shouldRunVideoInference(1.04, 1.0, 1000, 900, 995), true);
  assert.equal(shouldRunVideoInference(1.04, 1.0, 900, 1000, 800), false);
});

test("getSpeechErrorTriggersFailover immediately swaps to PCM+MediaRecorder on network or permission error", () => {
  assert.equal(getSpeechErrorTriggersFailover("network", 1), true);
  assert.equal(getSpeechErrorTriggersFailover("service-not-allowed", 0), true);
  assert.equal(getSpeechErrorTriggersFailover("not-allowed", 0), true);
  assert.equal(getSpeechErrorTriggersFailover("aborted", 1), true);
  assert.equal(getSpeechErrorTriggersFailover("no-speech", 0), false);
});

test("Linux AppImage packaging uses native C++ X11/Cairo ELF binary with zero WebKit or browser fallback", () => {
  const root = process.cwd();
  const appRun = fs.readFileSync(path.join(root, "packaging/linux/AppRun"), "utf8");
  const buildSh = fs.readFileSync(path.join(root, "packaging/linux/build_appimage.sh"), "utf8");
  const nativeCpp = fs.readFileSync(path.join(root, "packaging/linux/native_desktop.cpp"), "utf8");

  assert.match(appRun, /jarvis-desktop/);
  assert.doesNotMatch(appRun, /PySide6|QtWebEngine|WebKit|xdg-open|google-chrome|chromium/i);
  assert.doesNotMatch(appRun, /mkdir -p "\$SELF_DIR\/usr\/bin"/);
  assert.match(appRun, /\$JARVIS_DATA_DIR\/jarvis-desktop/);
  assert.match(buildSh, /native_desktop\.cpp/);
  assert.match(buildSh, /dist-server\/server\.mjs/);
  assert.match(buildSh, /bundled-map-cache/);
  assert.match(nativeCpp, /libX11\.so\.6/);
  assert.match(nativeCpp, /libcairo\.so\.2/);
  assert.match(nativeCpp, /ChunkedStreamDecoder/);
  assert.match(nativeCpp, /\/api\/geocode\/search\?q=/);
  assert.match(nativeCpp, /\/api\/map\/tile-bmp\//);
  assert.doesNotMatch(nativeCpp, /std::thread\s*\(\s*\[\s*&\s*\]/);
});

import {
  reverseOfflineGazetteer,
  searchOfflineGazetteer,
  tileBufferToBmp32,
} from "../../server/offlineMap.ts";

test("offline world gazetteer finds small global cities, reverse geocodes, and decodes PNG tiles to 32-bit BGRA BMP", async () => {
  const chef = searchOfflineGazetteer("Chefchaouen", 3);
  assert.ok(chef.length >= 1);
  assert.match(chef[0].name, /Chefchaouen/i);
  assert.ok(Math.abs(chef[0].lat - 35.17) < 0.2);

  const tokyo = searchOfflineGazetteer("Tokyo", 3);
  assert.ok(tokyo.length >= 1);
  assert.match(tokyo[0].name, /Tokyo/i);

  const rev = reverseOfflineGazetteer(35.6762, 139.6503);
  assert.ok((rev.place.displayName || rev.place.name).length > 0);
  assert.ok(rev.distDeg < 1);

  const pngTile = synthesizeOfflineMapTilePng("satellite", 2, 1, 1);
  const bmp = tileBufferToBmp32(pngTile);
  assert.ok(bmp);
  assert.equal(bmp.subarray(0, 2).toString("ascii"), "BM");
  assert.equal(bmp.readInt32LE(18), 256);
  assert.equal(bmp.readInt32LE(22), -256);
  assert.equal(bmp.readUInt16LE(28), 32);
  assert.equal(bmp.length, 54 + 256 * 256 * 4);

  const offlineCfg: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  offlineCfg.providers.simulate_offline = true;
  offlineCfg.providers.routing_mode = "offline_only";
  const executor = new ToolExecutor({ getConfig: () => offlineCfg } as unknown as JarvisStorage);
  const routeRes = await executor.execute(
    "geocode_and_route",
    { query: "Casablanca", destination: "Tokyo" },
    { confirmed: true }
  );
  assert.equal(routeRes.status, "ok");
  assert.ok(routeRes.data.source === "offline_gazetteer" || routeRes.data.source === "disk_cache");
  const route = routeRes.data.route as { distance_km: number; mode: string };
  assert.equal(route.mode, "offline_geodesic");
  assert.ok(route.distance_km > 9000);
});

test("Gemini API key payload aligns client/server and local AI loop emits studio & social SSE events", () => {
  const root = process.cwd();
  const providersView = fs.readFileSync(path.join(root, "src/components/ProvidersView.tsx"), "utf8");
  const serverTs = fs.readFileSync(path.join(root, "server.ts"), "utf8");
  const aiTs = fs.readFileSync(path.join(root, "server/ai.ts"), "utf8");

  assert.match(providersView, /JSON\.stringify\(\{\s*apiKey:\s*trimmed\s*\}\)/);
  assert.match(serverTs, /req\.body\?\.apiKey\s*\?\?\s*req\.body\?\.api_key/);
  assert.match(aiTs, /studio_3d_updated/);
  assert.match(aiTs, /social_auto_responder/);
});

import {
  clampVoiceSendDelayMs,
  computeVoiceVisualState,
  DEFAULT_VOICE_SEND_DELAY_MS,
  normalizeSpeechSignature,
  resolveOrbSpeechEffectVisuals,
} from "./audioEngine.ts";

test("user_voice_waves_enabled hides user-speaking waves while preserving sphere & JARVIS TTS waves", async () => {
  assert.equal(DEFAULT_CONFIG.voice.user_voice_waves_enabled, true);

  // User speaking with waves enabled -> active
  const userOn = computeVoiceVisualState({
    micMuted: false,
    hudStatus: "LISTENING",
    gatedEnergy: 0.42,
    speakingTts: false,
    vadActive: true,
    userVoiceWavesEnabled: true,
  });
  assert.equal(userOn.targetEnergy, 0.42);
  assert.equal(userOn.orbReactive, true);
  assert.equal(userOn.barsActive, true);
  assert.equal(userOn.isSpeakingVisual, true);

  // User speaking with waves disabled -> calm (no waves or mic ripple)
  const userOff = computeVoiceVisualState({
    micMuted: false,
    hudStatus: "LISTENING",
    gatedEnergy: 0.42,
    speakingTts: false,
    vadActive: true,
    userVoiceWavesEnabled: false,
  });
  assert.equal(userOff.targetEnergy, 0);
  assert.equal(userOff.orbReactive, false);
  assert.equal(userOff.barsActive, false);
  assert.equal(userOff.isSpeakingVisual, false);

  // JARVIS speaking TTS with user waves disabled -> JARVIS waves STILL active
  const jarvisSpeaking = computeVoiceVisualState({
    micMuted: false,
    hudStatus: "SPEAKING",
    gatedEnergy: 0.5,
    speakingTts: true,
    vadActive: false,
    userVoiceWavesEnabled: false,
  });
  assert.equal(jarvisSpeaking.targetEnergy, 0.5);
  assert.equal(jarvisSpeaking.orbReactive, true);
  assert.equal(jarvisSpeaking.barsActive, true);
  assert.equal(jarvisSpeaking.isSpeakingVisual, true);

  // Fast-path voice/chat commands
  const offCmd = matchFastPath("Jarvis disable waves when I'm talking");
  assert.equal(offCmd?.tool_name, "update_jarvis_settings");
  assert.equal(offCmd?.arguments.user_voice_waves_enabled, false);

  const onCmd = matchFastPath("enable voice waves");
  assert.equal(onCmd?.tool_name, "update_jarvis_settings");
  assert.equal(onCmd?.arguments.user_voice_waves_enabled, true);

  const searchHits = searchSettingsIndex("voice waves");
  assert.ok(searchHits.some((x) => x.id === "voice-user-waves" && x.tab === "voice_audio"));

  // ToolExecutor updates config
  let state: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  const mockStorage = {
    getConfig: () => state,
    updateConfig: (patch: Partial<JarvisConfig>) => {
      state = {
        ...state,
        ...(patch.voice ? { voice: { ...state.voice, ...patch.voice } } : {}),
      };
      return state;
    },
  } as unknown as JarvisStorage;
  const executor = new ToolExecutor(mockStorage);
  const res = await executor.execute(
    "update_jarvis_settings",
    { user_voice_waves_enabled: false },
    { confirmed: true }
  );
  assert.equal(res.status, "ok");
  assert.equal(state.voice.user_voice_waves_enabled, false);
});

test("orb_speech_effect switches classic orb talking overlay between waves, spikes/net, and off", async () => {
  assert.equal(DEFAULT_CONFIG.voice.orb_speech_effect, "waves");

  // Default "waves": replaces protruding spikes & inner crystal mesh with smooth wave rings
  const wavesMode = resolveOrbSpeechEffectVisuals({
    effect: "waves",
    micMuted: false,
    speakStrength: 0.65,
    currentEnergy: 0.4,
  });
  assert.equal(wavesMode.showSpikes, false);
  assert.equal(wavesMode.showCrystalCore, false);
  assert.equal(wavesMode.showWaveRings, true);

  // "spikes": restores the original protruding wireframe net and inner crystal mesh
  const spikesMode = resolveOrbSpeechEffectVisuals({
    effect: "spikes",
    micMuted: false,
    speakStrength: 0.65,
    currentEnergy: 0.4,
  });
  assert.equal(spikesMode.showSpikes, true);
  assert.equal(spikesMode.showCrystalCore, true);
  assert.equal(spikesMode.showWaveRings, false);

  // "off": clean dotted sphere only
  const offMode = resolveOrbSpeechEffectVisuals({
    effect: "off",
    micMuted: false,
    speakStrength: 0.65,
    currentEnergy: 0.4,
  });
  assert.equal(offMode.showSpikes, false);
  assert.equal(offMode.showCrystalCore, false);
  assert.equal(offMode.showWaveRings, false);

  // Muted suppresses all overlays
  const mutedMode = resolveOrbSpeechEffectVisuals({
    effect: "spikes",
    micMuted: true,
    speakStrength: 0.8,
    currentEnergy: 0.6,
  });
  assert.equal(mutedMode.showSpikes, false);
  assert.equal(mutedMode.showCrystalCore, false);
  assert.equal(mutedMode.showWaveRings, false);

  // Fast-path voice/chat commands
  const replaceCmd = matchFastPath("Jarvis replace the lines around the orb with waves");
  assert.equal(replaceCmd?.tool_name, "update_jarvis_settings");
  assert.equal(replaceCmd?.arguments.orb_speech_effect, "waves");

  const offCmd = matchFastPath("disable the net getting out from the orb when I'm talking");
  assert.equal(offCmd?.tool_name, "update_jarvis_settings");
  assert.equal(offCmd?.arguments.orb_speech_effect, "off");

  const onCmd = matchFastPath("enable orb spikes");
  assert.equal(onCmd?.tool_name, "update_jarvis_settings");
  assert.equal(onCmd?.arguments.orb_speech_effect, "spikes");

  const searchHits = searchSettingsIndex("net lines orb");
  assert.ok(searchHits.some((x) => x.id === "voice-orb-speech-effect" && x.tab === "voice_audio"));

  // ToolExecutor updates & reports orb_speech_effect
  let state: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  const mockStorage = {
    getConfig: () => state,
    updateConfig: (patch: Partial<JarvisConfig>) => {
      state = {
        ...state,
        ...(patch.voice ? { voice: { ...state.voice, ...patch.voice } } : {}),
      };
      return state;
    },
  } as unknown as JarvisStorage;
  const executor = new ToolExecutor(mockStorage);
  const resOff = await executor.execute(
    "update_jarvis_settings",
    { orb_speech_effect: "off" },
    { confirmed: true }
  );
  assert.equal(resOff.status, "ok");
  assert.equal(state.voice.orb_speech_effect, "off");

  const resWaves = await executor.execute(
    "update_jarvis_settings",
    { orb_speech_effect: "waves" },
    { confirmed: true }
  );
  assert.equal(resWaves.status, "ok");
  assert.equal(state.voice.orb_speech_effect, "waves");
});

test("message send delay (0-5s, default 2s) clamps cleanly, routes voice commands, and persists via tools", async () => {
  assert.equal(DEFAULT_VOICE_SEND_DELAY_MS, 2000);
  assert.equal(DEFAULT_CONFIG.voice.silence_duration_ms, 2000);
  assert.equal(clampVoiceSendDelayMs(undefined), 2000);
  assert.equal(clampVoiceSendDelayMs(-500), 0);
  assert.equal(clampVoiceSendDelayMs(0), 0);
  assert.equal(clampVoiceSendDelayMs(3000), 3000);
  assert.equal(clampVoiceSendDelayMs(5000), 5000);
  assert.equal(clampVoiceSendDelayMs(8500), 5000);

  const cmd3 = matchFastPath("Jarvis set message send delay to 3 seconds");
  assert.equal(cmd3?.tool_name, "update_jarvis_settings");
  assert.equal(cmd3?.arguments.message_send_delay_seconds, 3);

  const cmdWait = matchFastPath("wait 2.5 seconds before sending");
  assert.equal(cmdWait?.tool_name, "update_jarvis_settings");
  assert.equal(cmdWait?.arguments.message_send_delay_seconds, 2.5);

  const cmdZero = matchFastPath("set send speed to 0 seconds");
  assert.equal(cmdZero?.tool_name, "update_jarvis_settings");
  assert.equal(cmdZero?.arguments.message_send_delay_seconds, 0);

  const searchHits = searchSettingsIndex("message send delay");
  assert.ok(searchHits.some((x) => x.id === "voice-send-delay" && x.tab === "voice_audio"));

  let state: JarvisConfig = structuredClone(DEFAULT_CONFIG);
  const mockStorage = {
    getConfig: () => state,
    updateConfig: (patch: Partial<JarvisConfig>) => {
      state = {
        ...state,
        ...(patch.voice ? { voice: { ...state.voice, ...patch.voice } } : {}),
      };
      return state;
    },
  } as unknown as JarvisStorage;
  const executor = new ToolExecutor(mockStorage);

  const res3 = await executor.execute(
    "update_jarvis_settings",
    { message_send_delay_seconds: 3 },
    { confirmed: true }
  );
  assert.equal(res3.status, "ok");
  assert.equal(state.voice.silence_duration_ms, 3000);

  const getRes = await executor.execute("get_jarvis_settings", {}, { confirmed: true });
  assert.equal((getRes.data as { voice: { message_send_delay_seconds: number } }).voice.message_send_delay_seconds, 3);

  const resClamp = await executor.execute(
    "update_jarvis_settings",
    { message_send_delay_seconds: 9 },
    { confirmed: true }
  );
  assert.equal(resClamp.status, "ok");
  assert.equal(state.voice.silence_duration_ms, 5000);
});

test("BrowserSpeechFallback ignores punctuation/duplicate jitter so silence timer fires on time", async () => {
  assert.equal(normalizeSpeechSignature("Hello, Jarvis!"), "hello jarvis");
  assert.equal(normalizeSpeechSignature("  hello   jarvis. "), "hello jarvis");

  const holder: { instance: MockSpeechRecognition | null } = { instance: null };

  class MockSpeechRecognition {
    continuous = false;
    interimResults = false;
    lang = "en-US";
    onresult: ((ev: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null = null;
    onend: (() => void) | null = null;
    onerror: ((ev: { error?: string }) => void) | null = null;
    start() {
      holder.instance = this;
    }
    stop() {
      this.onend?.();
    }
    abort() {
      // ignore
    }
  }

  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { SpeechRecognition: MockSpeechRecognition };

  try {
    const finals: string[] = [];
    const startedAt = Date.now();
    const speech = new BrowserSpeechFallback();
    const ok = speech.start({
      lang: "en",
      continuousLoop: true,
      pauseCommitMs: 220,
      onFinal: (txt) => finals.push(txt),
    });
    assert.equal(ok, true);
    assert.ok(holder.instance);

    // First spoken phrase
    holder.instance.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: "hello jarvis" }], { isFinal: false })],
    });
    await new Promise((r) => setTimeout(r, 90));
    // Repeated jitter with same words + punctuation must NOT push the timer out
    holder.instance.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: "Hello, Jarvis." }], { isFinal: false })],
    });
    await new Promise((r) => setTimeout(r, 170));
    assert.equal(finals.length, 1);
    assert.equal(finals[0], "Hello, Jarvis.");
    assert.ok(Date.now() - startedAt < 450, `Expected prompt send, took ${Date.now() - startedAt}ms`);
    speech.stop();
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

import {
  MODEL_3D_ACCEPT_ATTR,
  SUPPORTED_3D_EXTENSIONS,
  buildBlendSceneGroup,
  buildImportedHologramBlueprint,
  isSupported3DExtension,
  parseOffGeometry,
} from "./model3dLoader.ts";
import { MODEL_3D_EXTS as SERVER_MODEL_3D_EXTS } from "../../server/models3d.ts";

test("universal 3D format registry covers 23 formats including .blend and matches server extensions", () => {
  assert.ok(SUPPORTED_3D_EXTENSIONS.length >= 23);
  for (const ext of [".blend", ".glb", ".gltf", ".obj", ".stl", ".fbx", ".dae", ".3mf", ".ply", ".off", ".splat", ".ksplat", ".spz", ".svg", ".bvh", ".pdb", ".gcode"]) {
    assert.equal(isSupported3DExtension(`model${ext}`), true, `Expected ${ext} supported`);
    assert.equal(SERVER_MODEL_3D_EXTS.has(ext), true, `Expected server to allow ${ext}`);
    assert.ok(MODEL_3D_ACCEPT_ATTR.includes(ext), `Expected accept attr to include ${ext}`);
  }
  assert.equal(isSupported3DExtension("notes.txt"), false);
  assert.equal(SUPPORTED_3D_EXTENSIONS.length, SERVER_MODEL_3D_EXTS.size);
});

test("parseOffGeometry parses ASCII OFF quad/triangle mesh and computes vertex normals", () => {
  const off = [
    "OFF",
    "4 1 0",
    "0 0 0",
    "1 0 0",
    "1 1 0",
    "0 1 0",
    "4 0 1 2 3",
  ].join("\n");
  const geom = parseOffGeometry(off);
  const pos = geom.attributes.position;
  assert.ok(pos);
  // 1 quad triangulated => 2 triangles => 6 vertices
  assert.equal(pos.count, 6);
  assert.ok(geom.attributes.normal);
  assert.throws(() => parseOffGeometry("NOT_OFF\n0 0 0"));
});

test("parseBlendHeaderAndBlocks extracts real Blender ID block names (OB/ME/MA)", () => {
  const chunks: number[] = [];
  const pushStr = (s: string) => {
    for (let i = 0; i < s.length; i++) chunks.push(s.charCodeAt(i));
  };
  const pushU32LE = (n: number) => {
    chunks.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff);
  };
  const pushBlock = (code4: string, idName: string) => {
    // Realistic 64-bit Blender ID header: next(8) + prev(8) + name[66]
    const body = new Array(16 + 66).fill(0);
    for (let i = 0; i < Math.min(64, idName.length); i++) body[16 + i] = idName.charCodeAt(i);
    // 64-bit pointer BHead: code(4) + size(4) + oldptr(8) + sdna(4) + count(4) = 24 bytes
    pushStr(code4);
    pushU32LE(body.length);
    chunks.push(0, 0, 0, 0, 0, 0, 0, 0);
    pushU32LE(1);
    pushU32LE(1);
    chunks.push(...body);
  };

  pushStr("BLENDER-v402");
  pushBlock("OB\0\0", "OBReactorCore");
  pushBlock("ME\0\0", "METurbineMesh");
  pushBlock("MA\0\0", "MATitaniumMat");
  pushStr("ENDB");
  pushU32LE(0);
  chunks.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

  const info = parseBlendHeaderAndBlocks(new Uint8Array(chunks));
  assert.equal(info.valid, true);
  assert.equal(info.blenderVersion, "4.02");
  assert.equal(info.pointerSize, 64);
  assert.equal(info.endianness, "little");
  assert.ok(info.objectNames?.includes("ReactorCore"));
  assert.ok(info.meshNames?.includes("TurbineMesh"));
  assert.ok(info.materialNames?.includes("TitaniumMat"));

  const bp = buildImportedHologramBlueprint({
    name: "reactor.blend",
    ext: ".blend",
    url: "/api/models3d/file?rel=reactor.blend",
    accentColor: "#00E5FF",
    blendInfo: info,
    convertedFromBlend: false,
  });
  assert.equal(bp.parts.length, 0);
  assert.equal(bp.importedModel?.ext, ".blend");
  assert.equal(bp.importedModel?.convertedFromBlend, false);

  const glbBp = buildImportedHologramBlueprint({
    name: "drone.glb",
    ext: ".glb",
    url: "/api/models3d/file?rel=drone.glb",
    accentColor: "#00E5FF",
  });
  assert.equal(glbBp.parts.length, 0);
  assert.equal(glbBp.importedModel?.ext, ".glb");
});

test("parseBlendScene decodes real SDNA Blender meshes & builds Three.js geometry (no fake circles)", async () => {
  const fs = await import("node:fs");
  const zlib = await import("node:zlib");

  // 1) If user uploaded moss_01_4k.blend is present, verify exact real Blender 4.5 zstd decode
  const samplePath = ".jarvis-data/models3d/moss_01_4k.blend";
  if (fs.existsSync(samplePath)) {
    const raw = new Uint8Array(fs.readFileSync(samplePath));
    const scene = await parseBlendScene(raw);
    assert.equal(scene.header.valid, true);
    assert.equal(scene.header.compression, "zstd");
    assert.equal(scene.objects.length, 73);
    assert.equal(scene.totalVertices, 1398);
    assert.equal(scene.totalFaces, 1026);
    assert.equal(scene.totalTriangles, 1692);
  }

  // 2) Deterministic self-contained SDNA Blender 4.05 mesh (raw + gzip)
  const makeBuilder = () => {
    const parts: Buffer[] = [];
    const u16 = (v: number) => { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); return b; };
    const i16 = (v: number) => { const b = Buffer.alloc(2); b.writeInt16LE(v, 0); return b; };
    const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v, 0); return b; };
    const f32 = (v: number) => { const b = Buffer.alloc(4); b.writeFloatLE(v, 0); return b; };
    const u64 = (v: bigint | number) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v), 0); return b; };
    const fixStr = (s: string, n: number) => { const b = Buffer.alloc(n); b.write(s, 0, Math.min(n - 1, s.length), "latin1"); return b; };
    const align4 = () => { const pad = (4 - (parts.reduce((a, x) => a + x.length, 0) % 4)) % 4; if (pad) parts.push(Buffer.alloc(pad)); };
    const bhead = (code: string, body: Buffer, oldPtr: bigint, sdnaNr: number, nr: number) => {
      const c = Buffer.alloc(4); c.write(code, 0, Math.min(4, code.length), "latin1");
      parts.push(c, i32(body.length), u64(oldPtr), i32(sdnaNr), i32(nr), body);
    };
    return { parts, u16, i16, i32, f32, u64, fixStr, align4, bhead, done: () => Buffer.concat(parts) };
  };

  const b = makeBuilder();
  b.parts.push(Buffer.from("BLENDER-v405", "latin1"));
  const names = ["*next", "*prev", "name[66]", "id", "type", "*data", "loc[3]", "rot[3]", "size[3]", "rotmode", "totvert", "totedge", "totpoly", "totloop", "*poly_offset_indices", "vdata", "ldata", "totcol", "**mat", "totlayer", "*layers", "name[68]", "*data", "x", "y", "z", "v", "r", "g", "b", "a", "metallic", "roughness"];
  const types = ["void", "char", "short", "int", "float", "ID", "Object", "Mesh", "CustomData", "CustomDataLayer", "vec3f", "MIntProperty", "Material"];
  const tlens = [0, 1, 2, 4, 4, 82, 0, 0, 12, 80, 12, 4, 106];
  const structDefs: Array<[string, Array<[string, string]>]> = [
    ["ID", [["void", "*next"], ["void", "*prev"], ["char", "name[66]"]]],
    ["Object", [["ID", "id"], ["short", "type"], ["void", "*data"], ["float", "loc[3]"], ["float", "rot[3]"], ["float", "size[3]"], ["short", "rotmode"]]],
    ["Mesh", [["ID", "id"], ["int", "totvert"], ["int", "totedge"], ["int", "totpoly"], ["int", "totloop"], ["int", "*poly_offset_indices"], ["CustomData", "vdata"], ["CustomData", "ldata"], ["short", "totcol"], ["Material", "**mat"]]],
    ["CustomData", [["int", "totlayer"], ["CustomDataLayer", "*layers"]]],
    ["CustomDataLayer", [["int", "type"], ["char", "name[68]"], ["void", "*data"]]],
    ["vec3f", [["float", "x"], ["float", "y"], ["float", "z"]]],
    ["MIntProperty", [["int", "v"]]],
    ["Material", [["ID", "id"], ["float", "r"], ["float", "g"], ["float", "b"], ["float", "a"], ["float", "metallic"], ["float", "roughness"]]],
  ];
  const tIdx = (n: string) => types.indexOf(n);
  const nIdx = (n: string) => names.indexOf(n);
  for (const [sn, fields] of structDefs) {
    let sz = 0;
    for (const [ft, fn] of fields) {
      const isPtr = fn.includes("*");
      let mul = 1;
      for (const m of fn.matchAll(/\[(\d+)\]/g)) mul *= Number(m[1]);
      sz += (isPtr ? 8 : tlens[tIdx(ft)]) * mul;
    }
    tlens[tIdx(sn)] = sz;
  }
  const dna = makeBuilder();
  dna.parts.push(Buffer.from("SDNA", "latin1"), Buffer.from("NAME", "latin1"), dna.i32(names.length));
  for (const n of names) dna.parts.push(Buffer.from(n + "\0", "latin1"));
  dna.align4();
  dna.parts.push(Buffer.from("TYPE", "latin1"), dna.i32(types.length));
  for (const t of types) dna.parts.push(Buffer.from(t + "\0", "latin1"));
  dna.align4();
  dna.parts.push(Buffer.from("TLEN", "latin1"));
  for (const l of tlens) dna.parts.push(dna.u16(l));
  dna.align4();
  dna.parts.push(Buffer.from("STRC", "latin1"), dna.i32(structDefs.length));
  for (const [sn, fields] of structDefs) {
    dna.parts.push(dna.u16(tIdx(sn)), dna.u16(fields.length));
    for (const [ft, fn] of fields) dna.parts.push(dna.u16(tIdx(ft)), dna.u16(nIdx(fn)));
  }

  const verts = [[-1, -1, 0], [1, -1, 0], [1, 1, 0], [-1, 1, 0], [0, 0, 1.5]];
  const faces = [[0, 1, 2, 3], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]];
  const polyOffsets = [0];
  const cornerVerts: number[] = [];
  for (const f of faces) { cornerVerts.push(...f); polyOffsets.push(cornerVerts.length); }

  b.bhead("MA\0\0", Buffer.concat([b.u64(0), b.u64(0), b.fixStr("MATestCyan", 66), b.f32(0.1), b.f32(0.7), b.f32(0.9), b.f32(1), b.f32(0.6), b.f32(0.2)]), 0x1000n, 7, 1);
  b.bhead("DATA", b.u64(0x1000n), 0x1100n, 0, 1);
  b.bhead("DATA", Buffer.concat(verts.flat().map(b.f32)), 0x3000n, 5, verts.length);
  b.bhead("DATA", Buffer.concat([b.i32(48), b.fixStr("position", 68), b.u64(0x3000n)]), 0x3100n, 4, 1);
  b.bhead("DATA", Buffer.concat(polyOffsets.map(b.i32)), 0x4000n, 6, 1);
  b.bhead("DATA", Buffer.concat(cornerVerts.map(b.i32)), 0x4100n, 6, cornerVerts.length);
  b.bhead("DATA", Buffer.concat([b.i32(11), b.fixStr(".corner_vert", 68), b.u64(0x4100n)]), 0x4200n, 4, 1);
  b.bhead("ME\0\0", Buffer.concat([b.u64(0), b.u64(0), b.fixStr("MEPyramid", 66), b.i32(verts.length), b.i32(8), b.i32(faces.length), b.i32(cornerVerts.length), b.u64(0x4000n), b.i32(1), b.u64(0x3100n), b.i32(1), b.u64(0x4200n), b.i16(1), b.u64(0x1100n)]), 0x2000n, 2, 1);
  b.bhead("OB\0\0", Buffer.concat([b.u64(0), b.u64(0), b.fixStr("OBPyramidObj", 66), b.i16(1), b.u64(0x2000n), b.f32(0), b.f32(0), b.f32(0), b.f32(0), b.f32(0), b.f32(0), b.f32(1), b.f32(1), b.f32(1), b.i16(1)]), 0x5000n, 1, 1);
  b.bhead("DNA1", dna.done(), 0x9000n, 0, 1);
  b.bhead("ENDB", Buffer.alloc(0), 0n, 0, 0);

  const rawBuf = b.done();
  for (const [label, buf] of [["raw", rawBuf], ["gzip", zlib.gzipSync(rawBuf)]] as const) {
    const sc = await parseBlendScene(new Uint8Array(buf));
    assert.equal(sc.header.valid, true, label);
    assert.equal(sc.objects.length, 1, label);
    assert.equal(sc.objects[0].name, "PyramidObj", label);
    assert.equal(sc.totalVertices, 5, label);
    assert.equal(sc.totalFaces, 5, label);
    assert.equal(sc.totalTriangles, 6, label); // 1 quad (2 tris) + 4 tris
    assert.equal(sc.materials[0].name, "TestCyan", label);

    const grp = buildBlendSceneGroup(sc, "#00E5FF", false);
    assert.equal(grp.rotation.x, -Math.PI / 2);
    let posCount = 0;
    grp.traverse((c) => {
      if ("geometry" in c) {
        const attr = (c as { geometry?: { attributes?: { position?: { count: number } } } }).geometry?.attributes?.position;
        if (attr) posCount += attr.count;
      }
    });
    assert.equal(posCount, 18, label); // 6 triangles * 3 vertices
  }
});

test("stabilizePoseLandmarks tracks fast arm motion responsively while clamping impossible teleports", () => {
  const prev = buildSyntheticBodyLandmarks("open_palm", 0.5, 0.45, 0.7);
  // Moderate fast wrist lift should follow strongly (>55% toward target)
  const fastMove = prev.map((pt, i) => (i === 15 ? { x: pt.x + 0.08, y: pt.y - 0.12, z: pt.z } : { ...pt }));
  const fastOut = stabilizePoseLandmarks(fastMove, prev);
  assert.ok(prev[15].y - fastOut[15].y > 0.06, "Expected responsive fast-limb tracking");

  // Single-frame impossible teleport (> shoulderSpan * 2.8) should be clamped
  const glitch = prev.map((pt, i) => (i === 16 ? { x: pt.x + 2.5, y: pt.y - 2.5, z: pt.z } : { ...pt }));
  const glitchOut = stabilizePoseLandmarks(glitch, prev);
  assert.ok(Math.hypot(glitchOut[16].x - prev[16].x, glitchOut[16].y - prev[16].y) < 1.2);
});






