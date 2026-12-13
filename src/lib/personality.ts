import type { ToneMode } from "../types/jarvis";

export interface VoicePersonalitySettings {
  verbosity: number;
  tone_mode: ToneMode;
  tts_speed: number;
  tts_pitch: number;
}

export interface VoiceProsodyParams {
  speed: number;
  pitch: number;
  piper_length_scale: number;
  pitch_semitones: number;
}

const VERBOSITY_BANDS: Array<{ min: number; max: number; desc: string }> = [
  {
    min: 1,
    max: 2,
    desc: "Ultra-concise tactical mode: reply in 1-2 short sentences or terse bullets without filler.",
  },
  {
    min: 3,
    max: 4,
    desc: "Crisp operational mode: keep explanations brief, direct, and focused on immediate actions.",
  },
  {
    min: 5,
    max: 6,
    desc: "Balanced mode: deliver clear, structured answers with essential context without rambling.",
  },
  {
    min: 7,
    max: 8,
    desc: "Detailed advisory mode: include useful technical reasoning, edge cases, and next steps.",
  },
  {
    min: 9,
    max: 10,
    desc: "Comprehensive deep-dive mode: provide thorough explanations, architecture details, and examples.",
  },
];

export function buildPersonalityDirective(voice: VoicePersonalitySettings): string {
  const verbosity = Math.max(1, Math.min(10, Math.round(voice.verbosity)));
  const band =
    VERBOSITY_BANDS.find((b) => verbosity >= b.min && verbosity <= b.max) ?? VERBOSITY_BANDS[2];

  const toneText =
    voice.tone_mode === "sarcastic"
      ? "Tone: Dry, razor-sharp British wit and subtle sarcasm in the manner of an overqualified AI butler. Stay genuinely helpful and technically accurate while seasoning observations with deadpan irony."
      : "Tone: Formal, poised, and executive. Use crisp, professional phrasing with composed courtesy.";

  return [
    "Personality & Response Calibration:",
    `- Verbosity Level (${verbosity}/10): ${band.desc}`,
    `- ${toneText}`,
  ].join("\n");
}

export function computeVoiceProsody(voice: VoicePersonalitySettings): VoiceProsodyParams {
  const speed = Math.max(0.5, Math.min(2.0, Number(voice.tts_speed) || 1.0));
  const pitch = Math.max(0.7, Math.min(1.3, Number(voice.tts_pitch) || 1.0));
  const piper_length_scale = Number((1.0 / speed).toFixed(3));
  const pitch_semitones = Number((12.0 * Math.log2(pitch)).toFixed(2));
  return { speed, pitch, piper_length_scale, pitch_semitones };
}

export function previewSampleLine(voice: VoicePersonalitySettings): string {
  if (voice.tone_mode === "sarcastic") {
    if (voice.verbosity <= 3) {
      return "Systems nominal. Try not to break anything before lunch.";
    }
    if (voice.verbosity >= 8) {
      return "All core subsystems, thermal sensors, and local inference nodes are operating within nominal parameters—which, frankly, is more than I can say for your open browser tabs.";
    }
    return "All systems are online and awaiting your next brilliantly impulsive command.";
  }

  if (voice.verbosity <= 3) {
    return "All systems operational. Ready for your command.";
  }
  if (voice.verbosity >= 8) {
    return "Good day. Hardware telemetry monitors, local inference endpoints, and security policy gates are initialized and operating at optimal capacity.";
  }
  return "Systems initialized and standing by. How may I assist you today?";
}
