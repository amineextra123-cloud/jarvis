export type VoiceGender = "male" | "female";

export interface VoiceProfile {
  id: string;
  name: string;
  gender: VoiceGender;
  accent: string;
  geminiVoice: "Charon" | "Fenrir" | "Orus" | "Puck" | "Kore" | "Aoede" | "Zephyr" | "Leda";
  stylePrompt: string;
  description: string;
  rateMul: number;
  pitchMul: number;
  browserVoicePattern: string;
  sampleLine: string;
}

export const DEFAULT_VOICE_ID = "jarvis_british_male";

export const VOICE_PROFILES: VoiceProfile[] = [
  {
    id: "jarvis_british_male",
    name: "JARVIS",
    gender: "male",
    accent: "British Refined",
    geminiVoice: "Charon",
    stylePrompt:
      "Warm, calm, poised British male co-pilot with natural human cadence, gentle conversational breathing, understated wit, and clear reassuring baritone warmth.",
    description: "Signature British male JARVIS — calm, intelligent, poised, and warm.",
    rateMul: 0.99,
    pitchMul: 0.95,
    browserVoicePattern: "daniel|arthur|oliver|george|ryan|brian|microsoft ryan|google uk english male|male",
    sampleLine: "Good evening. All core systems are online, and I am ready whenever you are.",
  },
  {
    id: "arthur_male",
    name: "Arthur",
    gender: "male",
    accent: "British Warm",
    geminiVoice: "Orus",
    stylePrompt:
      "Rich, friendly, articulated British gentleman speaking naturally like a trusted engineering partner, relaxed pacing, warm resonance, never stiff or robotic.",
    description: "Gentlemanly British baritone with relaxed conversational pacing.",
    rateMul: 0.96,
    pitchMul: 0.92,
    browserVoicePattern: "arthur|george|daniel|oliver|google uk english male|male",
    sampleLine: "Systems checked and calibrated. Tell me what we are building today.",
  },
  {
    id: "marcus_male",
    name: "Marcus",
    gender: "male",
    accent: "American Deep",
    geminiVoice: "Fenrir",
    stylePrompt:
      "Grounded, confident American male voice with deep chest resonance, genuine human warmth, natural pauses, and steady reassuring clarity.",
    description: "Deep, grounded American male voice for focused mission briefings.",
    rateMul: 0.97,
    pitchMul: 0.89,
    browserVoicePattern: "guy|christopher|andrew|david|mark|alex|google us english|male",
    sampleLine: "Telemetry looks solid. Let me know what action you want to execute next.",
  },
  {
    id: "orion_male",
    name: "Orion",
    gender: "male",
    accent: "American Energetic",
    geminiVoice: "Puck",
    stylePrompt:
      "Approachable, lively young-adult male voice with crisp articulation, bright human expressiveness, natural smile in tone, and conversational flow.",
    description: "Quick, expressive conversational male voice with crisp energy.",
    rateMul: 1.03,
    pitchMul: 0.98,
    browserVoicePattern: "ryan|brian|eric|jacob|guy|male",
    sampleLine: "Hey, microphone and audio channels are locked in cleanly. Ready to roll!",
  },
  {
    id: "elena_female",
    name: "Elena",
    gender: "female",
    accent: "British Crisp",
    geminiVoice: "Kore",
    stylePrompt:
      "Warm, intelligent British female voice with poised executive clarity, soft natural inflections, subtle human breath, and composed delivery.",
    description: "Poised, intelligent British female assistant with crisp diction.",
    rateMul: 1.0,
    pitchMul: 1.06,
    browserVoicePattern: "libby|sonia|serena|kate|martha|google uk english female|female",
    sampleLine: "Hello there. All neural routing channels are active and standing by.",
  },
  {
    id: "nova_female",
    name: "Nova",
    gender: "female",
    accent: "American Warm",
    geminiVoice: "Aoede",
    stylePrompt:
      "Natural, empathetic American female voice speaking warmly and effortlessly like a sharp human colleague, smooth rhythm and genuine expression.",
    description: "Smooth, natural American female voice — warm and engaging.",
    rateMul: 1.0,
    pitchMul: 1.05,
    browserVoicePattern: "aria|jenny|ava|emma|samantha|allison|google us english|female",
    sampleLine: "I'm right here and listening clearly. What would you like me to handle?",
  },
  {
    id: "clara_female",
    name: "Clara",
    gender: "female",
    accent: "Bright Friendly",
    geminiVoice: "Zephyr",
    stylePrompt:
      "Bright, upbeat, genuinely human female voice with light conversational cadence, natural warmth, and clear approachable phrasing.",
    description: "Light, bright, upbeat female voice with friendly natural flow.",
    rateMul: 1.02,
    pitchMul: 1.09,
    browserVoicePattern: "michelle|emma|victoria|karen|moira|samantha|female",
    sampleLine: "Systems are refreshed and ready to help with your workspace.",
  },
  {
    id: "sophia_female",
    name: "Sophia",
    gender: "female",
    accent: "Calm Studio",
    geminiVoice: "Leda",
    stylePrompt:
      "Velvety, calm, studio-quality female voice with relaxed human phrasing, attentive warmth, and gentle effortless articulation.",
    description: "Velvety, calm studio female voice for long working sessions.",
    rateMul: 0.96,
    pitchMul: 1.04,
    browserVoicePattern: "ava|sonia|samantha|serena|victoria|female",
    sampleLine: "Everything is quiet and synchronized. Take your time and tell me what you need.",
  },
];

export function resolveVoiceProfile(idOrQuery?: string | null): VoiceProfile {
  const raw = String(idOrQuery || "").trim().toLowerCase();
  if (!raw || raw === "en_us-lessac-medium" || raw === "default") {
    return VOICE_PROFILES[0];
  }

  const exactId = VOICE_PROFILES.find((v) => v.id.toLowerCase() === raw);
  if (exactId) return exactId;

  const exactName = VOICE_PROFILES.find((v) => v.name.toLowerCase() === raw);
  if (exactName) return exactName;

  if (/\b(?:male|man|guy|boy|masculine|jarvis|default male|return.*male|back.*male)\b/.test(raw)) {
    const namedMale = VOICE_PROFILES.find((v) => v.gender === "male" && raw.includes(v.name.toLowerCase()));
    return namedMale || VOICE_PROFILES[0];
  }

  if (/\b(?:female|woman|girl|lady|feminine)\b/.test(raw)) {
    const namedFemale = VOICE_PROFILES.find((v) => v.gender === "female" && raw.includes(v.name.toLowerCase()));
    return namedFemale || VOICE_PROFILES.find((v) => v.id === "elena_female") || VOICE_PROFILES[4];
  }

  const fuzzy = VOICE_PROFILES.find(
    (v) =>
      raw.includes(v.name.toLowerCase()) ||
      raw.includes(v.id.toLowerCase()) ||
      v.accent.toLowerCase().includes(raw)
  );
  return fuzzy || VOICE_PROFILES[0];
}
