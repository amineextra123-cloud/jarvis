export interface FastPathMatch {
  intent: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  summary_template: string;
  ui_action?:
    | "switch_to_hand_tracking"
    | "close_hand_tracking"
    | "open_globe_hologram"
    | "close_to_core"
    | "open_3d_studio"
    | "open_media_studio"
    | "open_os_assistant"
    | "enter_core_only_fullscreen"
    | "exit_core_only_fullscreen"
    | "open_settings"
    | "mute_mic"
    | "unmute_mic";
}

const COMPLEX_GUARD = /\b(and|then|explain|search|summarize|write|why|how|compare)\b/i;

export function matchFastPath(prompt: string): FastPathMatch | null {
  const text = prompt.trim();
  if (!text || text.length > 140) {
    return null;
  }

  // Instant UI mode switching: "switch to hand tracking", "enter to hand tracking mode", etc.
  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:switch\s+to|enable|activate|open|start|enter(?:\s+(?:to|into))?|use)\s+(?:the\s+)?hand[\s-]tracking(?:\s+mode|\s+studio|\s+feed|\s+camera)?$/i.test(
      text
    )
  ) {
    return {
      intent: "switch_hand_tracking",
      tool_name: "ui_mode_switch",
      arguments: { target: "hand_tracking" },
      summary_template: "Inline Hand Tracking Camera Feed activated inside center viewport.",
      ui_action: "switch_to_hand_tracking",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:close|stop|exit|disable)\s+(?:the\s+)?hand[\s-]tracking(?:\s+mode|\s+feed|\s+camera)?$/i.test(
      text
    )
  ) {
    return {
      intent: "close_hand_tracking",
      tool_name: "ui_mode_switch",
      arguments: { target: "core" },
      summary_template: "Hand Tracking Camera Feed closed; geodesic core restored.",
      ui_action: "close_hand_tracking",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:show|open|enter(?:\s+(?:to|into))?|switch\s+to|display|generate)(?:\s+for\s+me)?\s+(?:the\s+)?(?:earth|world|globe|global\s+map|3d\s+map|map)(?:\s+hologram|\s+map|\s+mode)?$/i.test(
      text
    )
  ) {
    return {
      intent: "open_globe_hologram",
      tool_name: "ui_mode_switch",
      arguments: { target: "globe" },
      summary_template: "God's Eye Global Map & 3D Earth activated.",
      ui_action: "open_globe_hologram",
    };
  }

  const locateMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:locate|find|zoom(?:\s+in)?\s+to|fly\s+to|go\s+to|show\s+me)\s+([a-z0-9\u00C0-\u024F\u0600-\u06FF\s,'-]{2,60})(?:\s+on\s+(?:the\s+)?(?:map|globe))?[!?.]*$/i
  );
  if (
    locateMatch &&
    !/\b(?:folder|file|files|setting|settings|app|hand|core|studio|blender|terminal|theme|github|repo|repository|code|bug|bugs|error|issue|issues|pr|url|link|branch|commit|project)\b/i.test(
      locateMatch[1]
    ) &&
    !/[/:]/.test(locateMatch[1])
  ) {
    const placeQuery = locateMatch[1].trim();
    return {
      intent: "locate_on_globe",
      tool_name: "ui_mode_switch",
      arguments: { target: "globe", query: placeQuery },
      summary_template: `Locking God's Eye onto "${placeQuery}".`,
      ui_action: "open_globe_hologram",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:(?:exit|close|leave|stop)\s+(?:the\s+)?(?:earth|world|globe|global\s+map|map|hologram)(?:\s+mode)?|(?:return|back|go\s+back|switch)(?:\s+to)?\s+(?:the\s+)?core(?:\s+mode)?|enter(?:\s+(?:to|into))?\s+(?:the\s+)?core(?:\s+mode)?)$/i.test(
      text
    )
  ) {
    return {
      intent: "close_to_core",
      tool_name: "ui_mode_switch",
      arguments: { target: "core" },
      summary_template: "Returned to JARVIS Geodesic Core viewport.",
      ui_action: "close_to_core",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:generate|create|make|draw)(?:\s+for\s+me)?\s+(?:an?\s+)?image(?:\s+of)?\s+(.+)$/i.test(
      text
    )
  ) {
    const match = text.match(
      /^(?:jarvis\s+)?(?:please\s+)?(?:generate|create|make|draw)(?:\s+for\s+me)?\s+(?:an?\s+)?image(?:\s+of)?\s+(.+)$/i
    );
    const subject = match?.[1]?.trim() || "holographic system";
    return {
      intent: "generate_image",
      tool_name: "generate_image",
      arguments: { prompt: subject, aspect_ratio: "1:1" },
      summary_template: `Synthesized image for: "${subject}".`,
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:generate|create|make|render)(?:\s+for\s+me)?\s+(?:an?\s+)?video(?:\s+of)?\s+(.+)$/i.test(
      text
    )
  ) {
    const match = text.match(
      /^(?:jarvis\s+)?(?:please\s+)?(?:generate|create|make|render)(?:\s+for\s+me)?\s+(?:an?\s+)?video(?:\s+of)?\s+(.+)$/i
    );
    const subject = match?.[1]?.trim() || "cinematic sequence";
    return {
      intent: "generate_video",
      tool_name: "generate_video",
      arguments: { prompt: subject, duration_seconds: 6 },
      summary_template: `Synthesized video clip for: "${subject}".`,
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:open|switch\s+to|launch|enter(?:\s+(?:to|into))?)\s+(?:the\s+)?(?:3d\s+studio|3d\s+engine|blender|3d\s+viewer|model\s+viewer)(?:\s+mode)?$/i.test(
      text
    )
  ) {
    return {
      intent: "open_3d_studio",
      tool_name: "ui_mode_switch",
      arguments: { target: "studio_3d" },
      summary_template: "Opening Native 3D Engine & Blender Studio.",
      ui_action: "open_3d_studio",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:enter|switch\s+to|enable|open)\s+(?:core[\s-]?only|fullscreen|zen)(?:\s+mode)?$/i.test(
      text
    )
  ) {
    return {
      intent: "core_fullscreen",
      tool_name: "ui_mode_switch",
      arguments: { target: "core_only_fullscreen" },
      summary_template: "Entering Core-Only Fullscreen mode.",
      ui_action: "enter_core_only_fullscreen",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:exit|leave|restore)\s+(?:core[\s-]?only|fullscreen|zen)(?:\s+mode)?$/i.test(
      text
    )
  ) {
    return {
      intent: "exit_core_fullscreen",
      tool_name: "ui_mode_switch",
      arguments: { target: "standard" },
      summary_template: "Restoring full Command Center workspace.",
      ui_action: "exit_core_only_fullscreen",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:open|show|view|go\s+to)\s+(?:your\s+|the\s+|my\s+)?settings(?:\s+(?:menu|panel|modal|page))?$/i.test(
      text
    )
  ) {
    return {
      intent: "open_settings",
      tool_name: "ui_mode_switch",
      arguments: { target: "settings", tab: "general" },
      summary_template: "Opening JARVIS Settings.",
      ui_action: "open_settings",
    };
  }

  const settingsTabMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:open|show|view|go\s+to)\s+(?:the\s+)?(voice|audio|appearance|themes?|hand[\s-]tracking|providers?|explorer|plugins?|security|memory|general)\s+settings$/i
  );
  if (settingsTabMatch) {
    const raw = settingsTabMatch[1].toLowerCase();
    const tab =
      raw === "voice" || raw === "audio"
        ? "voice_audio"
        : raw.startsWith("theme") || raw === "appearance"
        ? "appearance"
        : raw.includes("hand")
        ? "hand_tracking"
        : raw.startsWith("provider")
        ? "providers"
        : raw === "explorer"
        ? "web_explorer"
        : raw.startsWith("plugin")
        ? "plugins"
        : raw;
    return {
      intent: "open_settings_tab",
      tool_name: "ui_mode_switch",
      arguments: { target: "settings", tab },
      summary_template: `Opening ${tab.replace("_", " ")} settings.`,
      ui_action: "open_settings",
    };
  }

  // Instant Voice Switching (Male, Female, or named persona)
  const voiceSwitchMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:switch|return|go\s+back|change|use|set)(?:\s+back)?(?:\s+to|\s+your|\s+the)?(?:\s+voice)?(?:\s+to)?\s+(?:the\s+|a\s+)?(?:(male|female|man|woman)\s+voice|(jarvis|arthur|marcus|orion|elena|nova|clara|sophia)(?:\s+voice)?|voice\s+(?:to\s+)?(male|female|jarvis|arthur|marcus|orion|elena|nova|clara|sophia))[!?.]*$/i
  );
  if (voiceSwitchMatch) {
    const chosen = (voiceSwitchMatch[1] || voiceSwitchMatch[2] || voiceSwitchMatch[3] || "jarvis").trim();
    return {
      intent: "switch_voice",
      tool_name: "update_jarvis_settings",
      arguments: { voice: chosen },
      summary_template: "{result}",
    };
  }

  // Instant Theme Switching ("switch theme to Pure Black & White", "switch back to pure black and white theme", etc.)
  const themeSwitchMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:switch|return|go\s+back|change|set|use|apply)(?:\s+back)?(?:\s+(?:the\s+|to\s+)?)?(?:theme\s+(?:to\s+)?|to\s+(?:the\s+)?)?([a-z0-9&\-\s]{3,42}?)(?:\s+theme)?[!?.]*$/i
  );
  if (
    themeSwitchMatch &&
    (/\btheme\b/i.test(text) ||
      /^(?:pure\s+black|black\s*(?:and|&)\s*white|mark\s*lvi|arc\s*reactor|ultron|emerald|minimal\s+light|stealth|cyber\s+rose|obsidian\s+lime)/i.test(
        themeSwitchMatch[1].trim()
      ))
  ) {
    const themeQuery = themeSwitchMatch[1].trim();
    return {
      intent: "switch_theme",
      tool_name: "update_jarvis_settings",
      arguments: { theme: themeQuery },
      summary_template: "{result}",
    };
  }

  // Instant Downloads ("download source code", "download linux appimage", "download windows bundle")
  if (
    /^(?:jarvis\s+)?(?:please\s+)?download\s+(?:the\s+)?(?:source\s+code|repo|repository|zip|jarvis\s+source)[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "download_source_code",
      tool_name: "download_artifact",
      arguments: { target: "source_code" },
      summary_template: "{result}",
    };
  }
  if (
    /^(?:jarvis\s+)?(?:please\s+)?download\s+(?:the\s+)?(?:linux\s+appimage|appimage|linux\s+app|linux\s+bundle)[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "download_linux_appimage",
      tool_name: "download_artifact",
      arguments: { target: "linux_appimage" },
      summary_template: "{result}",
    };
  }
  if (
    /^(?:jarvis\s+)?(?:please\s+)?download\s+(?:the\s+)?(?:windows\s+bundle|windows\s+exe|windows\s+app|windows\s+installer)[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "download_windows_bundle",
      tool_name: "download_artifact",
      arguments: { target: "windows_bundle" },
      summary_template: "{result}",
    };
  }
  if (
    /^(?:jarvis\s+)?(?:please\s+)?download\s+(?:the\s+)?(?:android\s+apk|apk(?:\s+file)?|android\s+app|android\s+edition|mobile\s+app|phone\s+app)[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "download_android_apk",
      tool_name: "download_artifact",
      arguments: { target: "android_apk" },
      summary_template: "{result}",
    };
  }

  // 3D & Blender Studio Full Control
  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:clear|remove|delete|wipe|empty|reset)\s+(?:everything|all|all\s+objects?|all\s+parts?|scene)?\s*(?:in|from)?\s*(?:the\s+)?(?:3d\s*(?:&|and)?\s*blender\s*studio|3d\s*studio|blender\s*studio)(?:\s+scene)?$/i.test(
      text
    )
  ) {
    return {
      intent: "studio_3d_clear",
      tool_name: "manage_3d_studio",
      arguments: { action: "clear_all" },
      summary_template: "{result}",
    };
  }

  const studioAddMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?add\s+(?:a\s+|an\s+)?(?:(cyan|blue|red|crimson|gold|amber|yellow|green|emerald|purple|violet|white|silver|black)\s+)?(box|cube|cylinder|sphere|ball|torus|ring|cone|octahedron|icosahedron|capsule)(?:\s+named\s+([a-z0-9 _-]{2,24}))?\s+(?:to|in)\s+(?:the\s+)?(?:3d\s*(?:&|and)?\s*blender\s*studio|3d\s*studio|blender\s*studio|scene)$/i
  );
  if (studioAddMatch) {
    const rawShape = studioAddMatch[2].toLowerCase();
    const shape = rawShape === "cube" ? "box" : rawShape === "ball" ? "sphere" : rawShape;
    return {
      intent: "studio_3d_add_part",
      tool_name: "manage_3d_studio",
      arguments: {
        action: "add_part",
        shape,
        ...(studioAddMatch[1] ? { color: studioAddMatch[1].toLowerCase() } : {}),
        ...(studioAddMatch[3] ? { part_name: studioAddMatch[3].trim() } : {}),
      },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:enable|turn\s+on|activate)\s+(?:auto\s*-?\s*start|start\s+on\s+boot)$/i.test(text)
  ) {
    return {
      intent: "enable_auto_start",
      tool_name: "update_jarvis_settings",
      arguments: { auto_start: true },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:disable|turn\s+off|deactivate)\s+(?:auto\s*-?\s*start|start\s+on\s+boot)$/i.test(text)
  ) {
    return {
      intent: "disable_auto_start",
      tool_name: "update_jarvis_settings",
      arguments: { auto_start: false },
      summary_template: "{result}",
    };
  }

  // Toggle user speaking waves (without disabling the sphere or JARVIS's own speaking waves)
  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:disable|turn\s+off|hide|stop|mute|remove|deactivate)\s+(?:the\s+|my\s+)?(?:(?:user|mic|microphone|input|talking|speaking|voice)\s+)?(?:voice\s+)?waves?(?:\s+(?:when\s+i(?:'m|\s+am)?\s+(?:talking|speaking)|while\s+i(?:'m|\s+am)?\s+(?:talking|speaking)|for\s+my\s+voice|for\s+me))?[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "disable_user_voice_waves",
      tool_name: "update_jarvis_settings",
      arguments: { user_voice_waves_enabled: false },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:enable|turn\s+on|show|restore|start|unmute|activate)\s+(?:the\s+|my\s+)?(?:(?:user|mic|microphone|input|talking|speaking|voice)\s+)?(?:voice\s+)?waves?(?:\s+(?:when\s+i(?:'m|\s+am)?\s+(?:talking|speaking)|while\s+i(?:'m|\s+am)?\s+(?:talking|speaking)|for\s+my\s+voice|for\s+me))?[!?.]*$/i.test(
      text
    )
  ) {
    return {
      intent: "enable_user_voice_waves",
      tool_name: "update_jarvis_settings",
      arguments: { user_voice_waves_enabled: true },
      summary_template: "{result}",
    };
  }

  // Toggle or replace the protruding outer lines/net/spikes on the classic orb when speaking
  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:replace|switch|change|set|swap)\s+(?:the\s+|those\s+)?(?:(?:orb|sphere|outer|extra|spiky)\s+)?(?:lines?|nets?|spikes?|wireframe|mesh(?:\s+overlay)?|overlay)(?:\s+(?:around|on|over|from)\s+(?:the\s+)?(?:orb|sphere))?(?:\s+when\s+i(?:'m|\s+am)?\s+(?:talking|speaking))?\s+(?:with|to|for)\s+(?:smooth\s+)?(?:wave\s*rings?|waves?)[!?.]*$/i.test(
      text
    ) ||
    /^(?:jarvis\s+)?(?:please\s+)?(?:set\s+)?orb\s+speech\s+effect\s+(?:to\s+)?waves?[!?.]*$/i.test(text)
  ) {
    return {
      intent: "orb_speech_effect_waves",
      tool_name: "update_jarvis_settings",
      arguments: { orb_speech_effect: "waves" },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:disable|turn\s+off|hide|stop|remove|deactivate)\s+(?:the\s+|those\s+)?(?:(?:orb|sphere|outer|extra|spiky|speaking)\s+)?(?:lines?|nets?|spikes?|crystal\s+core|wireframe\s+overlay)(?:\s+(?:around|on|over|from|getting\s+out\s+(?:of|from))\s+(?:the\s+)?(?:orb|sphere))?(?:\s+(?:when|while)\s+i(?:'m|\s+am)?\s+(?:talking|speaking))?[!?.]*$/i.test(
      text
    ) ||
    /^(?:jarvis\s+)?(?:please\s+)?(?:set\s+)?orb\s+speech\s+effect\s+(?:to\s+)?off[!?.]*$/i.test(text)
  ) {
    return {
      intent: "orb_speech_effect_off",
      tool_name: "update_jarvis_settings",
      arguments: { orb_speech_effect: "off" },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:enable|turn\s+on|show|restore|activate)\s+(?:the\s+|those\s+)?(?:(?:orb|sphere|outer|extra|spiky|speaking)\s+)?(?:lines?|nets?|spikes?|crystal\s+core|wireframe\s+overlay)(?:\s+(?:around|on|over|from)\s+(?:the\s+)?(?:orb|sphere))?(?:\s+(?:when|while)\s+i(?:'m|\s+am)?\s+(?:talking|speaking))?[!?.]*$/i.test(
      text
    ) ||
    /^(?:jarvis\s+)?(?:please\s+)?(?:set\s+)?orb\s+speech\s+effect\s+(?:to\s+)?(?:spikes?|net|lines?)[!?.]*$/i.test(text)
  ) {
    return {
      intent: "orb_speech_effect_spikes",
      tool_name: "update_jarvis_settings",
      arguments: { orb_speech_effect: "spikes" },
      summary_template: "{result}",
    };
  }

  // Configure voice message send delay (silence wait before auto-sending, 0 to 5 seconds)
  const delayMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:set|change|make|adjust|configure)\s+(?:the\s+)?(?:message\s+send\s+(?:delay|speed|wait|time)|send\s+(?:delay|speed|wait|time)|silence\s+(?:wait|delay|duration|timeout)|pause\s+(?:wait|delay|before\s+sending))\s+(?:to\s+)?(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)?[!?.]*$/i
  ) || text.match(
    /^(?:jarvis\s+)?(?:please\s+)?wait\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|second|seconds)\s+(?:before\s+sending(?:\s+(?:the|my)\s+message)?|after\s+i\s+stop\s+talking)[!?.]*$/i
  );
  if (delayMatch) {
    const rawSec = Number(delayMatch[1]);
    if (Number.isFinite(rawSec)) {
      const clampedSec = Math.max(0, Math.min(5, Math.round(rawSec * 2) / 2));
      return {
        intent: "set_message_send_delay",
        tool_name: "update_jarvis_settings",
        arguments: { message_send_delay_seconds: clampedSec },
        summary_template: "{result}",
      };
    }
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:switch\s+to|enable|activate)\s+(?:full[\s-]*body(?:\s+motion)?(?:\s+tracking)?|pose\s+tracking)$/i.test(
      text
    )
  ) {
    return {
      intent: "tracking_full_body",
      tool_name: "update_jarvis_settings",
      arguments: { tracking_mode: "full_body" },
      summary_template: "{result}",
      ui_action: "switch_to_hand_tracking",
    };
  }

  // Social Media Auto-Responder Fast-Path
  const socialToggleMatch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(enable|turn\s+on|activate|disable|turn\s+off|pause)\s+(whatsapp|discord|telegram|instagram|messenger|facebook|slack|twitter|x|sms|social\s*(?:media)?)(?:\s+auto[\s-]*(?:reply|replies|responder))?$/i
  );
  if (socialToggleMatch) {
    const isEnable = /^(enable|turn\s+on|activate)/i.test(socialToggleMatch[1]);
    const target = socialToggleMatch[2].toLowerCase();
    if (/social/.test(target)) {
      return {
        intent: isEnable ? "social_enable_all" : "social_disable_all",
        tool_name: "social_auto_responder",
        arguments: { action: isEnable ? "enable_all" : "disable_all" },
        summary_template: "{result}",
      };
    }
    const platform = target === "facebook" ? "messenger" : target === "twitter" ? "x" : target;
    return {
      intent: isEnable ? "social_enable_platform" : "social_disable_platform",
      tool_name: "social_auto_responder",
      arguments: { action: isEnable ? "enable_platform" : "disable_platform", platform },
      summary_template: "{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:open|show)\s+(?:social\s+(?:media\s+)?(?:auto[\s-]*responder|messages|hub)|auto[\s-]*responder)$/i.test(
      text
    )
  ) {
    return {
      intent: "open_os_assistant",
      tool_name: "ui_mode_switch",
      arguments: { target: "os_assistant", tab: "os_assistant" },
      summary_template: "Opening Social Auto-Responder & OS Assistant Suite.",
      ui_action: "open_os_assistant",
    };
  }

  if (/^(?:jarvis\s+)?mute\s+(?:my\s+)?(?:mic|microphone)$/i.test(text)) {
    return {
      intent: "mute_mic",
      tool_name: "ui_mode_switch",
      arguments: { target: "mute_mic" },
      summary_template: "Microphone muted.",
      ui_action: "mute_mic",
    };
  }

  if (/^(?:jarvis\s+)?unmute\s+(?:my\s+)?(?:mic|microphone)$/i.test(text)) {
    return {
      intent: "unmute_mic",
      tool_name: "ui_mode_switch",
      arguments: { target: "unmute_mic" },
      summary_template: "Microphone active.",
      ui_action: "unmute_mic",
    };
  }

  if (/^(?:jarvis\s+)?(?:stop|abort|cancel|shut\s*up|be\s*quiet|silence)$/i.test(text)) {
    return {
      intent: "abort_all",
      tool_name: "system_abort",
      arguments: { reason: "command" },
      summary_template: "All active operations aborted.",
    };
  }

  if (/^(?:jarvis\s+)?mute(?:\s+volume|\s+audio)?$/i.test(text)) {
    return {
      intent: "volume_mute",
      tool_name: "media_control",
      arguments: { action: "mute" },
      summary_template: "Audio muted.",
    };
  }

  if (/^(?:jarvis\s+)?unmute(?:\s+volume|\s+audio)?$/i.test(text)) {
    return {
      intent: "volume_unmute",
      tool_name: "media_control",
      arguments: { action: "unmute" },
      summary_template: "Audio unmuted.",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:raise|increase|turn\s+up|boost)\s+(?:the\s+)?volume(?:\s+up)?$|^volume\s+up$/i.test(
      text
    )
  ) {
    return {
      intent: "volume_up",
      tool_name: "media_control",
      arguments: { action: "volume_delta", delta: 10 },
      summary_template: "Audio volume increased (+10%): {result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:lower|decrease|turn\s+down|reduce)\s+(?:the\s+)?volume(?:\s+down)?$|^volume\s+down$/i.test(
      text
    )
  ) {
    return {
      intent: "volume_down",
      tool_name: "media_control",
      arguments: { action: "volume_delta", delta: -10 },
      summary_template: "Audio volume decreased (-10%): {result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:restart|reset|reconnect|cycle|toggle|disconnect(?:\s+the)?\s+wi-?fi(?:\s+and\s+reconnect(?:\s+it)?)?)\s*(?:the\s+|my\s+)?(?:wi-?fi)?$/i.test(
      text
    ) ||
    /(?:restart|reconnect|toggle)\s+(?:the\s+|my\s+)?wi-?fi/i.test(text)
  ) {
    return {
      intent: "restart_wifi",
      tool_name: "execute_os_action",
      arguments: { action: "restart_wifi" },
      summary_template: "Wi-Fi interface action completed:\n{result}",
    };
  }

  if (/^(?:jarvis\s+)?(?:please\s+)?(?:close|kill|stop|quit)\s+steam$/i.test(text)) {
    return {
      intent: "close_steam",
      tool_name: "execute_os_action",
      arguments: { action: "close_steam" },
      summary_template: "Steam process result:\n{result}",
    };
  }

  if (/^(?:jarvis\s+)?(?:please\s+)?(?:reopen|open|launch|start|restart)\s+steam$/i.test(text)) {
    return {
      intent: "reopen_steam",
      tool_name: "execute_os_action",
      arguments: { action: "reopen_steam" },
      summary_template: "Steam launch result:\n{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:run|start|check)\s+(?:a\s+)?(?:system\s+update|os\s+update|updates?)$/i.test(
      text
    )
  ) {
    return {
      intent: "system_update",
      tool_name: "execute_os_action",
      arguments: { action: "run_system_update" },
      summary_template: "System update audit:\n{result}",
    };
  }

  if (
    /(?:detect|scan|check|list)\s+(?:all\s+)?(?:the\s+)?(?:connected\s+)?(?:usb|devices|peripherals|hardware)/i.test(
      text
    )
  ) {
    return {
      intent: "detect_usb",
      tool_name: "execute_os_action",
      arguments: { action: "detect_usb" },
      summary_template: "Connected hardware & USB scan:\n{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:please\s+)?(?:connect\s+to|open|launch)\s+github$/i.test(text)
  ) {
    return {
      intent: "open_github",
      tool_name: "app_manage",
      arguments: { action: "launch", target: "github" },
      summary_template: "GitHub connection ready:\n{result}",
    };
  }

  const volMatch = text.match(/^(?:jarvis\s+)?(?:set\s+)?volume\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (volMatch) {
    const level = Math.max(0, Math.min(100, Number.parseInt(volMatch[1], 10)));
    return {
      intent: "volume_set",
      tool_name: "media_control",
      arguments: { action: "set_volume", level },
      summary_template: `Audio volume set to ${level}%.`,
    };
  }

  const brightMatch = text.match(/^(?:jarvis\s+)?(?:set\s+)?brightness\s+(?:to\s+)?(\d{1,3})\s*%?$/i);
  if (brightMatch) {
    const level = Math.max(5, Math.min(100, Number.parseInt(brightMatch[1], 10)));
    return {
      intent: "brightness_set",
      tool_name: "media_control",
      arguments: { action: "set_brightness", level },
      summary_template: `Display brightness set to ${level}%.`,
    };
  }

  if (
    /^(?:jarvis\s+)?(?:(?:check|what(?:'s| is))\s+)?(?:my\s+|the\s+)?(?:battery|charge|power\s+status)(?:\s+status)?\??$/i.test(
      text
    )
  ) {
    return {
      intent: "battery_status",
      tool_name: "get_battery_telemetry",
      arguments: {},
      summary_template: "Battery telemetry retrieved:\n{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:(?:check|what(?:'s| is))\s+)?(?:my\s+|the\s+)?(?:cpu|gpu|system)?\s*(?:temp|temperature|thermals|heat)\??$/i.test(
      text
    )
  ) {
    return {
      intent: "thermal_status",
      tool_name: "get_thermal_telemetry",
      arguments: {},
      summary_template: "Hardware thermal & load telemetry:\n{result}",
    };
  }

  if (
    /^(?:jarvis\s+)?(?:(?:check|what(?:'s| is))\s+)?(?:my\s+|the\s+)?wi-?fi\s*(?:status|signal|network)?\??$/i.test(
      text
    )
  ) {
    return {
      intent: "wifi_status",
      tool_name: "get_network_status",
      arguments: {},
      summary_template: "Network & interface telemetry:\n{result}",
    };
  }

  const powerMatch = text.match(
    /^(?:jarvis\s+)?(?:switch|set)\s+(?:power\s+profile|mode)\s+(?:to\s+)?(power[- ]?saver|balanced|performance)$/i
  );
  if (powerMatch) {
    const raw = powerMatch[1].toLowerCase().replace(/\s+/g, "-");
    const profile = raw.includes("saver") ? "power-saver" : raw;
    return {
      intent: "power_profile",
      tool_name: "set_power_profile",
      arguments: { profile },
      summary_template: `Power profile switched to ${profile}.`,
    };
  }

  if (/^(?:jarvis\s+)?lock\s+(?:the\s+)?(?:screen|workstation|pc|computer)$/i.test(text)) {
    return {
      intent: "lock_screen",
      tool_name: "app_manage",
      arguments: { action: "lock_screen" },
      summary_template: "Workstation lock triggered.",
    };
  }

  const rawLaunch = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:open|launch|start|run)\s+(?:the\s+|my\s+|an?\s+)?([a-z0-9_.+\- ]{2,45}?)(?:\s+app|\s+please|\s+for\s+me|\s+now)?[!?.]*$/i
  );
  if (rawLaunch && !COMPLEX_GUARD.test(rawLaunch[1])) {
    const target = rawLaunch[1].trim();
    return {
      intent: "launch_app",
      tool_name: "app_manage",
      arguments: { action: "launch", target },
      summary_template: `Opening ${target}:\n{result}`,
    };
  }

  const rawClose = text.match(
    /^(?:jarvis\s+)?(?:please\s+)?(?:close|quit|exit|kill|stop)\s+(?:the\s+|my\s+|an?\s+)?([a-z0-9_.+\- ]{2,45}?)(?:\s+app|\s+please|\s+for\s+me|\s+now)?[!?.]*$/i
  );
  if (rawClose && !COMPLEX_GUARD.test(rawClose[1])) {
    const target = rawClose[1].trim();
    return {
      intent: "close_app",
      tool_name: "app_manage",
      arguments: { action: "close", target },
      summary_template: `Close request for ${target}:\n{result}`,
    };
  }

  return null;
}

export function matchVoiceConfirmDecision(prompt: string): "confirm" | "cancel" | null {
  const clean = prompt
    .trim()
    .toLowerCase()
    .replace(/[!?.,'"]/g, "")
    .replace(/\s+/g, " ");
  if (!clean || clean.length > 60) return null;
  if (
    /^(?:no|nope|nah|cancel|stop|abort|dont|don't|do not|keep it open|never mind|nevermind|non|annuler|لا|إلغاء)(?:\b|$)/.test(
      clean
    ) ||
    /\b(?:cancel|abort|never mind|nevermind|keep it open|dont close|don't close|do not close)\b/.test(clean)
  ) {
    return "cancel";
  }
  if (
    /^(?:yes|yeah|yep|yup|confirm|confirmed|do it|ok|okay|sure|proceed|go ahead|close it|kill it|oui|confirmer|نعم|أه|واخا|موافق)(?:\b|$)/.test(
      clean
    )
  ) {
    return "confirm";
  }
  return null;
}

export function matchNativeGreeting(
  prompt: string,
  toneMode: "formal" | "sarcastic" = "formal",
  lang = "en"
): string | null {
  const clean = prompt
    .trim()
    .toLowerCase()
    .replace(/[!?.,'"]/g, "")
    .replace(/\s+/g, " ");
  if (!clean || clean.length > 70) return null;

  // Moroccan Darija / Arabic greetings
  if (
    /^(?:salam|slm|salam jarvis|ahlan|ahlan jarvis|labas|labas jarvis|kidayr|wach jarvis|السلام عليكم|مرحبا|اهلا)$/.test(
      clean
    )
  ) {
    return "وعليكم السلام! أنا جارفيس واجد وكنسمعك مزيان. باش نقدر نعاونك اليوم؟";
  }

  // French greetings
  if (/^(?:bonjour|salut|coucou|bonsoir)(?:\s+jarvis)?$/.test(clean)) {
    return "Bonjour ! JARVIS est en ligne et à votre écoute. Comment puis-je vous aider ?";
  }

  // Direct hello / hi / hey / wake-up / mic check
  if (
    /^(?:hello|hi|hey|yo|hiya|good morning|good afternoon|good evening|morning|evening|wake up|are you there|you there|can you hear me|hear me|test|testing)(?:\s+(?:there|jarvis|my friend))?$/.test(
      clean
    ) ||
    /^(?:jarvis)$/.test(clean)
  ) {
    if (lang === "fr") {
      return "Bonjour ! JARVIS est en ligne et à votre écoute. Comment puis-je vous aider ?";
    }
    if (lang === "ary" || lang === "ar") {
      return "وعليكم السلام! أنا جارفيس متصل وأستمع إليك الآن. كيف أساعدك؟";
    }
    return toneMode === "sarcastic"
      ? "Hello! Yes, I'm right here and listening clearly. What are we working on?"
      : "Hello! JARVIS is online and listening. How can I assist you?";
  }

  // How are you / status chat
  if (
    /^(?:how are you|how are you doing|hows it going|how is it going|whats up|what up|are you ok|are you okay)(?:\s+jarvis)?$/.test(
      clean
    )
  ) {
    return toneMode === "sarcastic"
      ? "Running smoothly and waiting for your next bright idea. How can I help?"
      : "All systems are nominal and listening clearly. What would you like to do next?";
  }

  // Who are you
  if (/^(?:who are you|what is your name|whats your name|introduce yourself)$/.test(clean)) {
    return "I am JARVIS, your voice-enabled AI co-pilot and workstation assistant. You can talk to me anytime.";
  }

  // Thanks
  if (/^(?:thank you|thanks|thx|merci|shukran|chokran)(?:\s+jarvis)?$/.test(clean)) {
    return toneMode === "sarcastic"
      ? "Anytime. Let me know when you need me again."
      : "You're welcome. I'm right here whenever you need me.";
  }

  return null;
}

