import { resolveVoiceProfile } from "./voices.ts";

export interface AudioSampleState {
  micActive: boolean;
  muted: boolean;
  rms: number;
  gatedEnergy: number;
  bands: number[];
  speakingTts: boolean;
  hardwareMicAvailable: boolean;
  contextSuspended: boolean;
  vadActive: boolean;
  permissionError: string | null;
  framesReceived: number;
  sampleRate: number;
  captureEngine: "pcm+mediarecorder" | "mediarecorder" | "speech_recognition" | "inactive";
  deviceLabel: string;
}

export interface CapturedAudioClip {
  base64: string;
  mimeType: string;
  durationMs: number;
  peakRms: number;
  manual?: boolean;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
}

export function applyNoiseGate(
  rawRms: number,
  noiseGateThreshold: number,
  muted: boolean,
  speakingTts: boolean,
  ttsPulseLevel = 0
): number {
  if (speakingTts) {
    return Math.max(0.18, Math.min(1, ttsPulseLevel));
  }
  if (muted) {
    return 0;
  }
  const threshold = Math.max(0.002, Math.min(0.4, noiseGateThreshold));
  if (rawRms <= threshold) {
    return 0;
  }
  const normalized = (rawRms - threshold) / Math.max(0.05, 0.35 - threshold);
  return Math.max(0, Math.min(1, normalized));
}

export interface VoiceVisualState {
  targetEnergy: number;
  isSpeakingVisual: boolean;
  orbReactive: boolean;
  barsActive: boolean;
}

/**
 * Computes visual wave/orb reactivity separately for the user's mic vs JARVIS TTS output.
 * When userVoiceWavesEnabled is false, user microphone audio no longer animates the wave bars
 * or agitates the orb—while the sphere stays visible and JARVIS's own speaking waves remain active.
 */
export function computeVoiceVisualState(opts: {
  micMuted: boolean;
  hudStatus: "LISTENING" | "SPEAKING" | "THINKING" | "MICROPHONE MUTED";
  gatedEnergy: number;
  speakingTts: boolean;
  vadActive: boolean;
  userVoiceWavesEnabled: boolean;
}): VoiceVisualState {
  if (opts.micMuted) {
    return { targetEnergy: 0, isSpeakingVisual: false, orbReactive: false, barsActive: false };
  }
  const jarvisSpeaking = opts.hudStatus === "SPEAKING" || opts.speakingTts;
  const allowUserWaves = opts.userVoiceWavesEnabled;
  const targetEnergy = jarvisSpeaking || allowUserWaves ? opts.gatedEnergy : 0;
  const orbReactive = jarvisSpeaking || (allowUserWaves && opts.gatedEnergy > 0.015);
  const isSpeakingVisual = jarvisSpeaking || (allowUserWaves && opts.gatedEnergy > 0.08);
  const barsActive =
    jarvisSpeaking || (allowUserWaves && (opts.gatedEnergy > 0.015 || opts.vadActive));
  return { targetEnergy, isSpeakingVisual, orbReactive, barsActive };
}

export type OrbSpeechEffect = "waves" | "spikes" | "off";

export interface OrbSpeechEffectVisuals {
  showSpikes: boolean;
  showCrystalCore: boolean;
  showWaveRings: boolean;
}

/**
 * Decides which classic-orb speaking overlay renders on top of the dotted geodesic sphere.
 * - "off": clean dotted sphere only (no protruding net, no inner wireframe, no wave rings)
 * - "waves": smooth outward radial soundwave rings (replaces the jagged wireframe net)
 * - "spikes": original protruding wireframe net + inner crystal wireframe overlay
 */
export function resolveOrbSpeechEffectVisuals(opts: {
  effect: OrbSpeechEffect | undefined;
  micMuted: boolean;
  speakStrength: number;
  currentEnergy: number;
}): OrbSpeechEffectVisuals {
  if (opts.micMuted) {
    return { showSpikes: false, showCrystalCore: false, showWaveRings: false };
  }
  const mode: OrbSpeechEffect =
    opts.effect === "spikes" || opts.effect === "off" || opts.effect === "waves"
      ? opts.effect
      : "waves";
  const active = opts.speakStrength > 0.03;
  if (mode === "off") {
    return { showSpikes: false, showCrystalCore: false, showWaveRings: false };
  }
  if (mode === "spikes") {
    return { showSpikes: active, showCrystalCore: active, showWaveRings: false };
  }
  return {
    showSpikes: false,
    showCrystalCore: false,
    showWaveRings: active || opts.currentEnergy > 0.03,
  };
}

export const DEFAULT_VOICE_SEND_DELAY_MS = 2000;
export const MIN_VOICE_SEND_DELAY_MS = 0;
export const MAX_VOICE_SEND_DELAY_MS = 5000;
export const MAX_UTTERANCE_DURATION_MS = 60_000;

/**
 * Clamps the configured silence wait before sending a spoken message to [0..5000] ms.
 * Defaults to 2000 ms (2 seconds) so natural pauses mid-sentence never cut messages in half.
 */
export function clampVoiceSendDelayMs(ms: number | undefined | null): number {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return DEFAULT_VOICE_SEND_DELAY_MS;
  return Math.max(MIN_VOICE_SEND_DELAY_MS, Math.min(MAX_VOICE_SEND_DELAY_MS, Math.round(ms)));
}

/**
 * Normalizes a live speech transcript into lowercase alphanumeric words so
 * punctuation/capitalization/confidence flicker from Chromium SpeechRecognition
 * does not repeatedly reset the silence countdown timer.
 */
export function normalizeSpeechSignature(text: string): string {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function resampleLinearTo16k(samples: Float32Array, sourceRate: number): Int16Array {
  const targetRate = 16000;
  if (!samples.length) return new Int16Array(0);
  if (sourceRate === targetRate) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    }
    return out;
  }

  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
    const sample = Math.max(-1, Math.min(1, a + (b - a) * frac));
    out[i] = sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
  }
  return out;
}

/**
 * Measures true normalized RMS [0..1] of signed 16-bit PCM samples.
 */
export function computeInt16PcmRms(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let sq = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] / 32768;
    sq += v * v;
  }
  return Math.sqrt(sq / pcm.length);
}

/**
 * Normalizes quiet microphone PCM-16 waveforms up toward a target peak amplitude
 * without clipping, so soft laptop/headset mics remain crisp for speech-to-text.
 */
export function normalizePcm16Peak(pcm: Int16Array, targetPeak = 24000): Int16Array {
  if (!pcm.length) return pcm;
  let maxAbs = 0;
  for (let i = 0; i < pcm.length; i++) {
    const abs = Math.abs(pcm[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs < 8 || maxAbs >= 18000) {
    return pcm;
  }
  const gain = Math.min(24, targetPeak / maxAbs);
  if (gain <= 1.15) return pcm;
  const out = new Int16Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    const scaled = Math.round(pcm[i] * gain);
    out[i] = Math.max(-32768, Math.min(32767, scaled));
  }
  return out;
}

export function encodePcm16ToWav(pcm: Int16Array, sampleRate = 16000): Uint8Array {
  const dataBytes = pcm.length * 2;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);

  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      wav[offset + i] = text.charCodeAt(i);
    }
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  writeStr(36, "data");
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < pcm.length; i++) {
    view.setInt16(offset, pcm[i], true);
    offset += 2;
  }
  return wav;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

/**
 * Quietest-frame adaptive noise floor tracker (ported from RustamovAkrom/JARVIS).
 * Decays quickly down toward quieter frames while resisting upward speech pull,
 * preventing VAD startThreshold from ever climbing above real voice energy.
 */
export function updateAdaptiveNoiseFloor(currentFloor: number, frameEnergy: number): number {
  const safeFloor = Number.isFinite(currentFloor) ? Math.max(0.0015, Math.min(0.0065, currentFloor)) : 0.003;
  const safeEnergy = Number.isFinite(frameEnergy) ? Math.max(0, frameEnergy) : safeFloor;
  if (safeEnergy <= safeFloor) {
    return Math.max(0.0015, safeFloor * 0.78 + safeEnergy * 0.22);
  }
  const capped = Math.min(safeEnergy, 0.0065);
  return Math.max(0.0015, Math.min(0.0065, safeFloor * 0.985 + capped * 0.015));
}

export function computeVadThresholds(
  noiseGateThreshold: number,
  ambientFloor: number
): { startThreshold: number; holdThreshold: number } {
  const safeGate = Math.max(0.003, Math.min(0.05, Number.isFinite(noiseGateThreshold) ? noiseGateThreshold : 0.01));
  const safeFloor = Math.max(0.0015, Math.min(0.0065, Number.isFinite(ambientFloor) ? ambientFloor : 0.003));
  const startThreshold = Math.max(0.0038, Math.min(0.018, safeGate * 0.72), safeFloor * 2.15);
  const holdThreshold = Math.max(0.0025, startThreshold * 0.6);
  return { startThreshold, holdThreshold };
}

const UNSPEAKABLE_SYMBOL_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u200D\u2122\u2139\u2049\u203C]+/gu;

export function stripUnspeakableChars(text: string): string {
  return String(text || "")
    .replace(UNSPEAKABLE_SYMBOL_RE, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Stateful streaming filter that removes <think>...</think>, <thinking>...</thinking>,
 * and <reasoning>...</reasoning> blocks even when tags split across SSE chunks.
 */
export class StreamingReasoningFilter {
  private static readonly OPEN_TAGS = ["<think>", "<thinking>", "<reasoning>"];
  private static readonly CLOSE_TAGS = ["</think>", "</thinking>", "</reasoning>"];
  private static readonly HOLD = 12; // max("</reasoning>".length)

  private buf = "";
  private inside = false;
  public hiddenChars = 0;

  private static firstOf(text: string, tags: string[]): { idx: number; tag: string } {
    let best = -1;
    let found = "";
    for (const tag of tags) {
      const i = text.indexOf(tag);
      if (i >= 0 && (best < 0 || i < best)) {
        best = i;
        found = tag;
      }
    }
    return { idx: best, tag: found };
  }

  feed(chunk: string): string {
    if (!chunk) return "";
    this.buf += chunk;
    const out: string[] = [];

    while (true) {
      if (this.inside) {
        const { idx, tag } = StreamingReasoningFilter.firstOf(this.buf, StreamingReasoningFilter.CLOSE_TAGS);
        if (idx < 0) break;
        this.hiddenChars += idx + tag.length;
        this.buf = this.buf.slice(idx + tag.length);
        this.inside = false;
        continue;
      }
      const { idx, tag } = StreamingReasoningFilter.firstOf(this.buf, StreamingReasoningFilter.OPEN_TAGS);
      if (idx < 0) break;
      if (idx > 0) out.push(this.buf.slice(0, idx));
      this.buf = this.buf.slice(idx + tag.length);
      this.inside = true;
    }

    const keep = StreamingReasoningFilter.HOLD - 1;
    if (this.inside) {
      if (this.buf.length > keep) {
        this.hiddenChars += this.buf.length - keep;
        this.buf = this.buf.slice(-keep);
      }
      return out.join("");
    }

    if (this.buf.length > keep) {
      out.push(this.buf.slice(0, -keep));
      this.buf = this.buf.slice(-keep);
    }
    return out.join("");
  }

  flush(): string {
    if (this.inside) {
      this.hiddenChars += this.buf.length;
      this.buf = "";
      this.inside = false;
      return "";
    }
    const tail = this.buf;
    this.buf = "";
    return tail;
  }
}

const SENTENCE_END_RE = /(?<=[.!?…])\s+|(?<=[。！？؟۔।])\s*/;

/**
 * Extracts complete sentences from a streaming buffer so TTS speaks sentence 1
 * immediately while the LLM continues generating.
 */
export function takeCompleteSentences(buf: string): [string[], string] {
  const out: string[] = [];
  let rest = buf || "";
  while (true) {
    const m = SENTENCE_END_RE.exec(rest);
    if (!m || m.index === undefined) break;
    const endIdx = m.index + m[0].length;
    if (endIdx <= 0) break;
    const piece = rest.slice(0, endIdx).trim();
    if (piece) out.push(piece);
    rest = rest.slice(endIdx);
  }
  if (rest.length > 280) {
    const cut = rest.lastIndexOf(" ", 280);
    if (cut > 40) {
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trimStart();
    }
  }
  return [out, rest];
}

export function sanitizeSpeechText(rawText: string, maxChars = 650): string {
  const trimmed = String(rawText || "").trim();
  if (!trimmed || /^\s*\{\s*"error"\s*:/.test(trimmed)) return "";
  const noReasoning = trimmed.replace(/<(?:think|thinking|reasoning)>[\s\S]*?<\/(?:think|thinking|reasoning)>/gi, " ");
  const cleaned = stripUnspeakableChars(
    noReasoning
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/:\s*\{\s*"[^"]+"\s*:[\s\S]*\}$/g, ".")
      .replace(/\s*\{\s*"(?:error|tool|result|args)"\s*:[\s\S]*\}$/g, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/^\s{0,3}#{1,6}\s+/gm, "")
      .replace(/^\s*[-*•+]\s+/gm, "")
      .replace(/[`*_~|>]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
  );

  if (cleaned.length <= maxChars) return cleaned;
  const slice = cleaned.slice(0, maxChars);
  const lastBreak = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf("! "), slice.lastIndexOf("? "));
  return lastBreak > Math.floor(maxChars * 0.45) ? slice.slice(0, lastBreak + 1).trim() : slice.trim();
}

export async function listAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === "audioinput")
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label?.trim() || `Microphone ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: {
    resultIndex?: number;
    results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>;
  }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

function getSpeechRecCtor(): (new () => SpeechRecLike) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecLike;
    webkitSpeechRecognition?: new () => SpeechRecLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

export function isBrowserSpeechRecognitionSupported(): boolean {
  return getSpeechRecCtor() !== null;
}

export function isBraveBrowser(): boolean {
  if (typeof navigator === "undefined") return false;
  return Boolean((navigator as { brave?: unknown }).brave);
}

export function shouldPreferHardwareVadPrimary(webSpeechBroken = false): boolean {
  if (webSpeechBroken) return true;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (isBraveBrowser()) return true;
  return !isBrowserSpeechRecognitionSupported();
}

export function getSpeechErrorTriggersFailover(err: string, consecutiveNetErrors: number): boolean {
  if (/not-allowed|service-not-allowed|audio-capture/i.test(err)) return true;
  if (/network|aborted/i.test(err) && consecutiveNetErrors >= 1) return true;
  return false;
}

/**
 * Web Speech API recognizer supporting both one-shot manual dictation and
 * continuous hands-free looping so voice works reliably even offline or
 * without a cloud STT API key.
 */
export class BrowserSpeechFallback {
  private rec: SpeechRecLike | null = null;
  private active = false;
  private paused = false;
  private continuousLoop = false;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private lastError = "";
  private consecutiveNetErrors = 0;
  private lang = "en-US";
  private manualSegments: string[] = [];
  private manualLatestInterim = "";
  private lastWordSignature = "";
  private pauseCommitMs = DEFAULT_VOICE_SEND_DELAY_MS;
  private onInterim: ((text: string) => void) | null = null;
  private onFinal: ((text: string) => void) | null = null;
  private onFatalError: ((err: string) => void) | null = null;

  start(opts: {
    lang?: string;
    continuousLoop?: boolean;
    pauseCommitMs?: number;
    onInterim?: (text: string) => void;
    onFinal: (text: string) => void;
    onFatalError?: (err: string) => void;
  }): boolean {
    const Ctor = getSpeechRecCtor();
    if (!Ctor) return false;
    this.stop();

    this.lang =
      opts.lang === "fr"
        ? "fr-FR"
        : opts.lang === "es"
        ? "es-ES"
        : opts.lang === "ar" || opts.lang === "ary"
        ? "ar-MA"
        : "en-US";
    this.continuousLoop = Boolean(opts.continuousLoop);
    this.pauseCommitMs = clampVoiceSendDelayMs(opts.pauseCommitMs);
    this.manualSegments = [];
    this.manualLatestInterim = "";
    this.lastWordSignature = "";
    this.onInterim = opts.onInterim || null;
    this.onFinal = opts.onFinal;
    this.onFatalError = opts.onFatalError || null;
    this.paused = false;
    this.lastError = "";
    this.consecutiveNetErrors = 0;
    this.active = true;
    this.spawnRecognizer(Ctor);
    return true;
  }

  private clearPauseCommitTimer() {
    if (this.pauseCommitTimer) {
      clearTimeout(this.pauseCommitTimer);
      this.pauseCommitTimer = null;
    }
  }

  setPauseCommitMs(ms: number | undefined | null) {
    const next = clampVoiceSendDelayMs(ms);
    if (next === this.pauseCommitMs) return;
    this.pauseCommitMs = next;
    // If the user lowered the slider while an utterance is buffered, apply the new delay immediately
    if (this.pauseCommitTimer) {
      this.clearPauseCommitTimer();
      this.pauseCommitTimer = setTimeout(() => {
        this.flushAccumulated(this.continuousLoop);
      }, this.pauseCommitMs);
    }
  }

  getPauseCommitMs(): number {
    return this.pauseCommitMs;
  }

  private flushAccumulated(keepListening: boolean) {
    this.clearPauseCommitTimer();
    const hadInterim = Boolean(this.manualLatestInterim.trim());
    const combined = [...this.manualSegments, this.manualLatestInterim]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    this.manualSegments = [];
    this.manualLatestInterim = "";
    this.lastWordSignature = "";

    if (!keepListening) {
      if (!this.active && !combined) return;
      this.active = false;
      const rec = this.rec;
      this.rec = null;
      if (rec) {
        try {
          rec.onresult = null;
          rec.onend = null;
          rec.stop();
        } catch {
          // ignore
        }
      }
      if (combined) {
        this.onFinal?.(combined);
      }
      return;
    }

    // In continuous hands-free mode, restart Chromium recognizer only if an unfinalized interim chunk was flushed
    // so the browser clears stale interim buffers and never duplicates the same words on the next utterance.
    if (hadInterim && this.rec) {
      const rec = this.rec;
      this.rec = null;
      try {
        rec.onresult = null;
        rec.onend = null;
        rec.stop();
      } catch {
        // ignore
      }
      this.scheduleRestart();
    }
    if (combined) {
      this.onFinal?.(combined);
    }
  }

  private scheduleRestart() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (!this.active || this.paused) return;
    const Ctor = getSpeechRecCtor();
    if (!Ctor) return;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (this.active && !this.paused && !this.rec) {
        this.spawnRecognizer(Ctor);
      }
    }, 180);
  }

  private spawnRecognizer(Ctor: new () => SpeechRecLike) {
    if (!this.active || this.paused) return;
    try {
      const rec = new Ctor();
      // Always keep Chromium SpeechRecognition continuous=true so brief pauses never slice sentences
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = this.lang;
      rec.onresult = (ev) => {
        if (this.paused || !this.active) return;
        this.consecutiveNetErrors = 0;
        this.lastError = "";
        let finalChunk = "";
        let interimChunk = "";
        const startIdx = typeof ev.resultIndex === "number" ? ev.resultIndex : 0;
        for (let i = startIdx; i < ev.results.length; i++) {
          const r = ev.results[i];
          const txt = r[0]?.transcript || "";
          if (r.isFinal) finalChunk += ` ${txt}`;
          else interimChunk += ` ${txt}`;
        }

        const cleanFinal = finalChunk.replace(/\s+/g, " ").trim();
        const cleanInterim = interimChunk.replace(/\s+/g, " ").trim();

        // Accumulate across natural pauses in BOTH continuous hands-free and manual modes.
        // Only send the message after the user stays silent for pauseCommitMs (0-5s, default 2s).
        if (cleanFinal) {
          this.manualSegments.push(cleanFinal);
        }
        this.manualLatestInterim = cleanInterim;
        const fullLive = [...this.manualSegments, cleanInterim]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();

        if (!fullLive) return;

        this.onInterim?.(fullLive);

        const nextSig = normalizeSpeechSignature(fullLive);
        const wordsChanged = nextSig !== this.lastWordSignature;
        if (wordsChanged) {
          this.lastWordSignature = nextSig;
        }

        if (this.continuousLoop && this.pauseCommitMs === 0) {
          if (cleanFinal) {
            this.flushAccumulated(true);
          }
          return;
        }

        // Only reset the silence countdown when actual spoken words changed (or no timer is armed yet).
        // Chromium interim punctuation/confidence jitter must never stretch a 1.5s wait into 10+ seconds.
        if (wordsChanged || !this.pauseCommitTimer) {
          this.clearPauseCommitTimer();
          const waitMs = Math.max(0, this.pauseCommitMs);
          this.pauseCommitTimer = setTimeout(() => {
            this.flushAccumulated(this.continuousLoop);
          }, waitMs);
        }
      };
      rec.onerror = (ev) => {
        const err = String(ev?.error || "");
        this.lastError = err;
        if (/network|aborted/i.test(err)) {
          this.consecutiveNetErrors += 1;
        }
        if (getSpeechErrorTriggersFailover(err, this.consecutiveNetErrors)) {
          this.active = false;
          this.rec = null;
          this.clearPauseCommitTimer();
          this.onFatalError?.(err);
        }
      };
      rec.onend = () => {
        this.rec = null;
        if (
          this.active &&
          !this.paused &&
          !getSpeechErrorTriggersFailover(this.lastError, this.consecutiveNetErrors)
        ) {
          if (this.continuousLoop || this.pauseCommitTimer) {
            // Keep accumulating during active manual dictation if Chrome ended early during a pause
            this.scheduleRestart();
          } else if (this.manualSegments.length === 0 && !this.manualLatestInterim && this.lastError) {
            this.active = false;
            this.onFatalError?.(this.lastError);
          } else {
            this.flushAccumulated(false);
          }
        } else if (!this.continuousLoop) {
          if (this.manualSegments.length === 0 && !this.manualLatestInterim && this.lastError) {
            this.active = false;
            this.onFatalError?.(this.lastError);
          } else {
            this.flushAccumulated(false);
          }
        }
      };
      this.rec = rec;
      rec.start();
    } catch {
      this.rec = null;
      this.active = false;
      this.onFatalError?.("start_failed");
    }
  }

  getLatestTranscript(): string {
    return [...this.manualSegments, this.manualLatestInterim]
      .map((s) => s.trim())
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  setPaused(paused: boolean) {
    const wasPaused = this.paused;
    this.paused = paused;
    if (paused) {
      this.clearPauseCommitTimer();
      this.manualSegments = [];
      this.manualLatestInterim = "";
      this.lastWordSignature = "";
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      if (this.rec) {
        try {
          this.rec.abort();
        } catch {
          // ignore
        }
        this.rec = null;
      }
    } else if (wasPaused && this.active && this.continuousLoop && !this.rec) {
      this.scheduleRestart();
    }
  }

  isActive() {
    return this.active;
  }

  stop() {
    this.active = false;
    this.clearPauseCommitTimer();
    this.manualSegments = [];
    this.manualLatestInterim = "";
    this.lastWordSignature = "";
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.rec) {
      try {
        this.rec.abort();
      } catch {
        // ignore
      }
      this.rec = null;
    }
  }
}

function concatInt16(chunks: Int16Array[]): Int16Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = String(reader.result || "");
      const idx = res.indexOf(",");
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error("Failed to encode audio clip."));
    reader.readAsDataURL(blob);
  });
}

function pickSupportedRecorderMime(): string {
  if (typeof MediaRecorder === "undefined") return "";
  for (const mime of ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"]) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return "";
}

const TARGET_PCM_RATE = 16000;
const PRE_ROLL_MAX_SAMPLES = 22400; // 1.4s at 16kHz so first words are never clipped

export class ContinuousAudioEngine {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private highpass: BiquadFilterNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private workletBlobUrl: string | null = null;
  private processor: ScriptProcessorNode | null = null;
  private zeroGain: GainNode | null = null;

  private timeBuf = new Float32Array(512);
  private freqBuf = new Uint8Array(256);
  private smoothBands = new Float32Array(28);
  private smoothRms = 0;
  private latestFrameRms = 0;
  private latestFreqEnergy = 0;
  private framesReceivedCount = 0;
  private nonzeroPcmFrames = 0;
  private activeSampleRate = 16000;
  private activeDeviceLabel = "Default Microphone";

  private muted = false;
  private inputDeviceId = "";
  private noiseGateThreshold = 0.01;
  private highpassHz = 80;
  private noiseSuppression = true;
  private echoCancellation = true;
  private autoGain = true;
  private silenceDurationMs = DEFAULT_VOICE_SEND_DELAY_MS;
  private hardwareMicAvailable = false;
  private autoStartRequested = false;
  private lastProcFrameAt = 0;
  private runningSinceMs = 0;
  private attachScriptFallbackFn: (() => void) | null = null;
  private analyserMonitorId: ReturnType<typeof setInterval> | null = null;
  private permissionError: string | null = null;
  private speakingTts = false;
  private simulatedPulseUntil = 0;
  private startingPromise: Promise<void> | null = null;
  private unlockBound = false;

  private preRollChunks: Int16Array[] = [];
  private preRollSampleCount = 0;

  // Hands-free VAD capture state (16kHz PCM + Analyser MediaRecorder backup)
  private vadEnabled = false;
  private vadSpeaking = false;
  private vadVoiceFrameStreak = 0;
  private vadStartedAt = 0;
  private vadLastVoiceAt = 0;
  private vadPeakRms = 0;
  private vadPcmChunks: Int16Array[] = [];
  private vadMediaRecorder: MediaRecorder | null = null;
  private vadMediaChunks: BlobPart[] = [];
  private vadRecorderStartedAt = 0;
  private vadRecorderStopping = false;
  private ambientFloor = 0.004;
  private onVadClipCb: ((clip: CapturedAudioClip) => void) | null = null;
  private onVadStateCb: ((speaking: boolean) => void) | null = null;

  // Manual push/click-to-talk capture state (dual PCM + MediaRecorder parallel capture)
  private manualActive = false;
  private manualStartedAt = 0;
  private manualHeardSpeech = false;
  private manualLastVoiceAt = 0;
  private manualPeakRms = 0;
  private manualPcmChunks: Int16Array[] = [];
  private onManualAutoStopCb: ((clip: CapturedAudioClip | null) => void) | null = null;
  private fallbackMediaRecorder: MediaRecorder | null = null;
  private fallbackChunks: BlobPart[] = [];

  private onUserGesture = () => {
    this.unlockFromGesture();
    unlockPlaybackFromGesture();
    if (this.autoStartRequested && !this.hardwareMicAvailable && !this.muted && !this.startingPromise) {
      void this.ensureMicAccess();
    }
  };

  /**
   * Call synchronously inside pointer/click handlers BEFORE any await getUserMedia()
   * so Chromium keeps the user activation token on AudioContext.
   */
  unlockFromGesture() {
    if (typeof window === "undefined") return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      if (!this.ctx || this.ctx.state === "closed") {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === "suspended") {
        void this.ctx.resume().catch(() => {});
      }
      this.activeSampleRate = this.ctx.sampleRate || 16000;
    } catch {
      // Ignore blocked AudioContext in headless browsers
    }
  }

  async resumeContext() {
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch {
        // Ignore browser resume failures
      }
    }
  }

  getPermissionError() {
    return this.permissionError;
  }

  getFramesReceived() {
    return this.framesReceivedCount;
  }

  async restartWithDevice(deviceId: string): Promise<boolean> {
    this.inputDeviceId = deviceId;
    this.teardownAudioGraph();
    this.hardwareMicAvailable = false;
    return this.ensureMicAccess();
  }

  private stopVadMediaRecorder(emitClip: boolean, peakHint = 0.04) {
    const rec = this.vadMediaRecorder;
    if (!rec) return;
    this.vadMediaRecorder = null;
    const startedAt = this.vadRecorderStartedAt;
    if (!emitClip) {
      try {
        rec.onstop = null;
        if (rec.state !== "inactive") rec.stop();
      } catch {
        // ignore
      }
      this.vadMediaChunks = [];
      return;
    }

    if (rec.state === "inactive") {
      this.vadMediaChunks = [];
      return;
    }

    this.vadRecorderStopping = true;
    let settled = false;
    const stopSafetyTimer = setTimeout(() => {
      if (settled) return;
      settled = true;
      this.vadRecorderStopping = false;
      this.vadMediaChunks = [];
    }, 900);

    rec.onstop = () => {
      if (settled) return;
      settled = true;
      clearTimeout(stopSafetyTimer);
      this.vadRecorderStopping = false;
      const chunks = this.vadMediaChunks;
      this.vadMediaChunks = [];
      const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
      if (!chunks.length || durationMs < 150) return;
      const outMime = (rec.mimeType || "audio/webm").split(";")[0];
      const blob = new Blob(chunks, { type: outMime });
      if (blob.size < 200) return;
      void blobToBase64(blob)
        .then((base64) => {
          this.onVadClipCb?.({
            base64,
            mimeType: outMime,
            durationMs,
            peakRms: Math.max(0.02, peakHint),
            manual: false,
          });
        })
        .catch(() => {});
    };

    try {
      try {
        rec.requestData();
      } catch {
        // ignore unsupported requestData
      }
      rec.stop();
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(stopSafetyTimer);
      }
      this.vadRecorderStopping = false;
      this.vadMediaChunks = [];
    }
  }

  private startVadMediaRecorder() {
    if (!this.stream || this.vadMediaRecorder || this.vadRecorderStopping || typeof MediaRecorder === "undefined") {
      return;
    }
    try {
      const mime = pickSupportedRecorderMime();
      const rec = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
      this.vadMediaChunks = [];
      this.vadRecorderStartedAt = performance.now();
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) this.vadMediaChunks.push(ev.data);
      };
      this.vadMediaRecorder = rec;
      rec.start(100);
    } catch {
      this.vadMediaRecorder = null;
    }
  }

  private teardownAudioGraph() {
    if (this.analyserMonitorId) {
      clearInterval(this.analyserMonitorId);
      this.analyserMonitorId = null;
    }
    this.resetVadCapture();
    if (this.workletNode) {
      try {
        this.workletNode.port.onmessage = null;
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    if (this.workletBlobUrl) {
      try {
        URL.revokeObjectURL(this.workletBlobUrl);
      } catch {
        // ignore
      }
      this.workletBlobUrl = null;
    }
    if (this.processor) {
      try {
        this.processor.onaudioprocess = null;
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor = null;
    }
    if (this.zeroGain) {
      try {
        this.zeroGain.disconnect();
      } catch {
        // ignore
      }
      this.zeroGain = null;
    }
    if (this.highpass) {
      try {
        this.highpass.disconnect();
      } catch {
        // ignore
      }
      this.highpass = null;
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.analyser = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.runningSinceMs = 0;
    this.attachScriptFallbackFn = null;
  }

  private measureAnalyserEnergy(): { rms: number; freqEnergy: number } {
    if (!this.analyser) return { rms: 0, freqEnergy: 0 };
    this.analyser.getFloatTimeDomainData(this.timeBuf);
    let sq = 0;
    for (let i = 0; i < this.timeBuf.length; i++) {
      sq += this.timeBuf[i] * this.timeBuf[i];
    }
    const rms = Math.sqrt(sq / Math.max(1, this.timeBuf.length));

    this.analyser.getByteFrequencyData(this.freqBuf);
    let binSum = 0;
    const binCount = Math.min(48, Math.max(1, this.freqBuf.length - 2));
    for (let i = 2; i < 2 + binCount; i++) {
      binSum += (this.freqBuf[i] || 0) / 255;
    }
    const freqEnergy = binSum / binCount;
    this.latestFrameRms = rms;
    this.latestFreqEnergy = freqEnergy;
    return { rms, freqEnergy };
  }

  private startAnalyserMonitor() {
    if (this.analyserMonitorId) {
      clearInterval(this.analyserMonitorId);
      this.analyserMonitorId = null;
    }
    this.analyserMonitorId = setInterval(() => {
      if (!this.analyser || this.muted || this.speakingTts) return;
      const now = performance.now();
      const ctxRunning = !this.ctx || this.ctx.state === "running";

      // If AudioContext is suspended in manual mode, fail-safe auto-stop only via maxElapsed (15s)
      if (!ctxRunning) {
        this.runningSinceMs = 0;
        if (this.manualActive && now - this.manualStartedAt >= MAX_UTTERANCE_DURATION_MS && this.onManualAutoStopCb) {
          const cb = this.onManualAutoStopCb;
          this.onManualAutoStopCb = null;
          void this.stopManualRecording().then((clip) => cb?.(clip));
        }
        return;
      }

      if (!this.runningSinceMs) {
        this.runningSinceMs = now;
      } else if (
        this.ctx?.state === "running" &&
        now - this.runningSinceMs >= 600 &&
        (this.framesReceivedCount === 0 || (this.nonzeroPcmFrames === 0 && this.latestFreqEnergy > 0.04)) &&
        !this.processor &&
        this.attachScriptFallbackFn
      ) {
        this.attachScriptFallbackFn();
      }

      const { rms, freqEnergy } = this.measureAnalyserEnergy();
      const effectiveEnergy = Math.max(rms, freqEnergy * 0.16);
      const { startThreshold, holdThreshold } = computeVadThresholds(this.noiseGateThreshold, this.ambientFloor);

      // Manual push-to-talk auto-silence backup whenever PCM callback stalled or silenced
      if (this.manualActive) {
        if (now - this.lastProcFrameAt < 180 && this.nonzeroPcmFrames > 0) return;
        const maxElapsed = now - this.manualStartedAt;
        if (maxElapsed >= MAX_UTTERANCE_DURATION_MS && this.onManualAutoStopCb) {
          const cb = this.onManualAutoStopCb;
          this.onManualAutoStopCb = null;
          void this.stopManualRecording().then((clip) => cb?.(clip));
          return;
        }
        if (effectiveEnergy > this.manualPeakRms) this.manualPeakRms = effectiveEnergy;
        const stillTalkingManual =
          effectiveEnergy > holdThreshold &&
          (this.manualPeakRms <= 0.02 || effectiveEnergy >= this.manualPeakRms * 0.25);
        if (effectiveEnergy > startThreshold || (this.manualHeardSpeech && stillTalkingManual)) {
          this.manualHeardSpeech = true;
          this.manualLastVoiceAt = now;
        } else if (this.manualHeardSpeech) {
          const silentMs = now - this.manualLastVoiceAt;
          const autoSilenceMs = this.silenceDurationMs === 0 ? 220 : this.silenceDurationMs;
          if (silentMs >= autoSilenceMs && this.onManualAutoStopCb) {
            const cb = this.onManualAutoStopCb;
            this.onManualAutoStopCb = null;
            void this.stopManualRecording().then((clip) => {
              cb?.(clip);
            });
          }
        }
        return;
      }

      // Always-On VAD backup driven directly from AnalyserNode + MediaRecorder whenever PCM frames stall or carry zero signal
      if (!this.vadEnabled || !this.onVadClipCb) return;
      if (now - this.lastProcFrameAt < 220 && this.nonzeroPcmFrames > 0) {
        // Live non-silent PCM frames are actively flowing; let handleAudioProcessFrame lead
        return;
      }

      if (!this.vadSpeaking) {
        this.ambientFloor = updateAdaptiveNoiseFloor(this.ambientFloor, effectiveEnergy);
        if (effectiveEnergy > startThreshold) {
          this.vadSpeaking = true;
          this.vadStartedAt = now;
          this.vadLastVoiceAt = now;
          this.vadPeakRms = effectiveEnergy;
          this.startVadMediaRecorder();
          this.onVadStateCb?.(true);
        }
        return;
      }

      if (effectiveEnergy > this.vadPeakRms) this.vadPeakRms = effectiveEnergy;
      const effectiveHold = Math.min(0.06, Math.max(holdThreshold, this.ambientFloor * 2.0, this.vadPeakRms * 0.34));
      if (effectiveEnergy > effectiveHold) {
        this.vadLastVoiceAt = now;
      }

      const silenceElapsed = now - this.vadLastVoiceAt;
      const totalElapsed = now - this.vadStartedAt;
      const vadSilenceWaitMs = this.silenceDurationMs === 0 ? 220 : this.silenceDurationMs;
      if ((silenceElapsed >= vadSilenceWaitMs && totalElapsed >= 260) || totalElapsed >= MAX_UTTERANCE_DURATION_MS) {
        const peak = this.vadPeakRms;
        this.vadSpeaking = false;
        this.vadVoiceFrameStreak = 0;
        this.vadPcmChunks = [];
        this.vadPeakRms = 0;
        this.onVadStateCb?.(false);
        this.stopVadMediaRecorder(true, peak);
      }
    }, 45);
  }

  async start(opts: {
    muted: boolean;
    noiseSuppression: boolean;
    echoCancellation: boolean;
    autoGain: boolean;
    highpassHz: number;
    noiseGateThreshold: number;
    silenceDurationMs?: number;
    inputDeviceId?: string;
  }) {
    this.autoStartRequested = true;
    const deviceChanged =
      typeof opts.inputDeviceId === "string" &&
      opts.inputDeviceId !== this.inputDeviceId &&
      Boolean(this.stream);
    const hasLiveTrack = Boolean(
      this.stream?.getAudioTracks().some((t) => t.readyState === "live")
    );
    this.updateSettings(opts);
    if (deviceChanged || (this.stream && !hasLiveTrack)) {
      this.teardownAudioGraph();
      this.hardwareMicAvailable = false;
    }
    if (this.stream && hasLiveTrack && this.hardwareMicAvailable) {
      await this.resumeContext();
      return;
    }
    if (this.startingPromise) {
      return this.startingPromise;
    }

    if (!this.unlockBound && typeof window !== "undefined") {
      this.unlockBound = true;
      window.addEventListener("pointerdown", this.onUserGesture, { passive: true });
      window.addEventListener("keydown", this.onUserGesture, { passive: true });
    }

    this.startingPromise = (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          this.hardwareMicAvailable = false;
          this.permissionError = "Microphone capture API unavailable in this browser context.";
          return;
        }

        const audioConstraints: MediaTrackConstraints = {
          echoCancellation: this.echoCancellation,
          noiseSuppression: this.noiseSuppression,
          autoGainControl: this.autoGain,
          channelCount: 1,
        };
        if (this.inputDeviceId) {
          audioConstraints.deviceId = { ideal: this.inputDeviceId };
        }

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: false,
          });
        } catch (constraintErr) {
          // Retry with unconstrained default audio track if device/DSP flags failed on hardware
          const errName = constraintErr instanceof Error ? constraintErr.name : "";
          if (/OverconstrainedError|NotFoundError|ConstraintNotSatisfiedError/i.test(errName)) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          } else {
            throw constraintErr;
          }
        }

        this.stream = stream;
        this.hardwareMicAvailable = true;
        this.permissionError = null;
        this.framesReceivedCount = 0;
        this.nonzeroPcmFrames = 0;

        const firstTrack = stream.getAudioTracks()[0];
        this.activeDeviceLabel = firstTrack?.label?.trim() || "Default Microphone";
        if (firstTrack) {
          firstTrack.onended = () => {
            this.hardwareMicAvailable = false;
          };
        }

        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx =
          this.ctx && this.ctx.state !== "closed"
            ? this.ctx
            : new AudioCtx();
        this.ctx = ctx;
        this.activeSampleRate = ctx.sampleRate || 16000;

        const src = ctx.createMediaStreamSource(stream);
        this.sourceNode = src;

        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = this.highpassHz;
        hp.Q.value = 0.707;

        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        analyser.smoothingTimeConstant = 0.45;

        src.connect(hp);
        hp.connect(analyser);

        const attachScriptProcessor = () => {
          if (this.processor || typeof ctx.createScriptProcessor !== "function") return;
          const proc = ctx.createScriptProcessor(2048, 1, 1);
          const zeroGain = ctx.createGain();
          // Non-zero micro-gain keeps Chromium from culling the audio node graph
          zeroGain.gain.value = 0.00001;

          proc.onaudioprocess = (ev) => {
            const input = ev.inputBuffer.getChannelData(0);
            this.handleAudioProcessFrame(input, ctx.sampleRate);
          };

          hp.connect(proc);
          proc.connect(zeroGain);
          zeroGain.connect(ctx.destination);
          this.processor = proc;
          if (!this.zeroGain) this.zeroGain = zeroGain;
        };
        this.attachScriptFallbackFn = attachScriptProcessor;

        let workletAttached = false;
        if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
          try {
            const procCode = `
              class JarvisPcmCaptureProcessor extends AudioWorkletProcessor {
                constructor() {
                  super();
                  this._buf = new Float32Array(2048);
                  this._idx = 0;
                }
                process(inputs) {
                  const input = inputs && inputs[0] && inputs[0][0];
                  if (input && input.length) {
                    for (let i = 0; i < input.length; i++) {
                      this._buf[this._idx++] = input[i];
                      if (this._idx >= this._buf.length) {
                        this.port.postMessage(this._buf.slice(0));
                        this._idx = 0;
                      }
                    }
                  }
                  return true;
                }
              }
              registerProcessor('jarvis-pcm-capture', JarvisPcmCaptureProcessor);
            `;
            const blob = new Blob([procCode], { type: "application/javascript" });
            const url = URL.createObjectURL(blob);
            this.workletBlobUrl = url;
            await Promise.race([
              ctx.audioWorklet.addModule(url),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error("AudioWorklet load timeout")), 700)
              ),
            ]);
            const node = new AudioWorkletNode(ctx, "jarvis-pcm-capture");
            const zeroGain = ctx.createGain();
            zeroGain.gain.value = 0.00001;
            node.port.onmessage = (ev) => {
              const samples = ev.data as Float32Array;
              if (samples && samples.length) {
                this.handleAudioProcessFrame(samples, ctx.sampleRate);
              }
            };
            hp.connect(node);
            node.connect(zeroGain);
            zeroGain.connect(ctx.destination);
            this.workletNode = node;
            this.zeroGain = zeroGain;
            workletAttached = true;

            // Watchdog: if AudioWorklet delivers 0 frames while context is running, auto-attach ScriptProcessor
            setTimeout(() => {
              if (
                this.stream === stream &&
                this.ctx === ctx &&
                ctx.state === "running" &&
                this.framesReceivedCount === 0 &&
                !this.processor
              ) {
                attachScriptProcessor();
              }
            }, 650);
          } catch {
            workletAttached = false;
          }
        }

        if (!workletAttached) {
          attachScriptProcessor();
        }

        this.highpass = hp;
        this.analyser = analyser;
        this.timeBuf = new Float32Array(analyser.fftSize);
        this.freqBuf = new Uint8Array(analyser.frequencyBinCount);
        this.applyTrackMute();
        this.startAnalyserMonitor();
        await this.resumeContext();
      } catch (err) {
        this.hardwareMicAvailable = false;
        const msg = err instanceof Error ? err.message : "Microphone permission declined";
        this.permissionError = /Permission|NotAllowed|denied/i.test(msg)
          ? "Microphone permission denied in browser — click lock/mic icon in address bar to allow."
          : /NotFound|Requested device/i.test(msg)
          ? "No physical microphone detected on this device."
          : msg;
      } finally {
        this.startingPromise = null;
      }
    })();

    return this.startingPromise;
  }

  private pushPreRoll(chunk: Int16Array) {
    this.preRollChunks.push(chunk);
    this.preRollSampleCount += chunk.length;
    while (this.preRollSampleCount > PRE_ROLL_MAX_SAMPLES && this.preRollChunks.length > 1) {
      const removed = this.preRollChunks.shift();
      if (removed) this.preRollSampleCount -= removed.length;
    }
  }

  private finalizePcmClip(
    chunks: Int16Array[],
    _peakRms: number,
    startedAt: number,
    manual = false
  ): CapturedAudioClip | null {
    const rawPcm = concatInt16(chunks);
    const minSamples = manual ? 1000 : 1400;
    const minDuration = manual ? 70 : 100;
    const durationMs = Math.max(
      startedAt ? Math.round(performance.now() - startedAt) : 0,
      Math.round((rawPcm.length / TARGET_PCM_RATE) * 1000)
    );
    if (rawPcm.length < minSamples || durationMs < minDuration) {
      return null;
    }
    const actualRms = computeInt16PcmRms(rawPcm);
    // Reject silent/zeroed PCM buffers so MediaRecorder WebM/Opus fallback can deliver the real speech audio
    if (actualRms < 0.00035) {
      return null;
    }
    const normalizedPcm = normalizePcm16Peak(rawPcm);
    const wavBytes = encodePcm16ToWav(normalizedPcm, TARGET_PCM_RATE);
    return {
      base64: uint8ToBase64(wavBytes),
      mimeType: "audio/wav",
      durationMs,
      peakRms: actualRms,
      manual,
    };
  }

  private handleAudioProcessFrame(samples: Float32Array, sampleRate: number) {
    if (!samples.length) return;
    this.framesReceivedCount += 1;
    this.lastProcFrameAt = performance.now();
    let sq = 0;
    for (let i = 0; i < samples.length; i++) {
      sq += samples[i] * samples[i];
    }
    const frameRms = Math.sqrt(sq / samples.length);
    if (frameRms >= 0.00025) {
      this.nonzeroPcmFrames += 1;
    }
    const effectiveEnergy = Math.max(frameRms, this.latestFreqEnergy * 0.16);
    this.latestFrameRms = frameRms;

    if (this.muted || this.speakingTts) {
      return;
    }

    const pcm16 = resampleLinearTo16k(samples, sampleRate);
    const now = performance.now();
    const { startThreshold, holdThreshold } = computeVadThresholds(this.noiseGateThreshold, this.ambientFloor);

    if (this.manualActive) {
      this.manualPcmChunks.push(pcm16);
      const maxElapsed = now - this.manualStartedAt;
      if (maxElapsed >= MAX_UTTERANCE_DURATION_MS && this.onManualAutoStopCb) {
        const cb = this.onManualAutoStopCb;
        this.onManualAutoStopCb = null;
        void this.stopManualRecording().then((clip) => cb?.(clip));
        return;
      }
      if (effectiveEnergy > this.manualPeakRms) this.manualPeakRms = effectiveEnergy;
      const stillTalkingManual =
        effectiveEnergy > holdThreshold &&
        (this.manualPeakRms <= 0.02 || effectiveEnergy >= this.manualPeakRms * 0.25);
      if (effectiveEnergy > startThreshold || (this.manualHeardSpeech && stillTalkingManual)) {
        this.manualHeardSpeech = true;
        this.manualLastVoiceAt = now;
      } else if (this.manualHeardSpeech) {
        const silentMs = now - this.manualLastVoiceAt;
        const autoSilenceMs = this.silenceDurationMs === 0 ? 220 : this.silenceDurationMs;
        if (silentMs >= autoSilenceMs && this.onManualAutoStopCb) {
          const cb = this.onManualAutoStopCb;
          this.onManualAutoStopCb = null;
          void this.stopManualRecording().then((clip) => {
            cb?.(clip);
          });
        }
      }
      return;
    }

    if (!this.vadEnabled || !this.onVadClipCb) {
      this.ambientFloor = updateAdaptiveNoiseFloor(this.ambientFloor, effectiveEnergy);
      this.pushPreRoll(pcm16);
      return;
    }

    if (!this.vadSpeaking) {
      this.ambientFloor = updateAdaptiveNoiseFloor(this.ambientFloor, effectiveEnergy);
      this.pushPreRoll(pcm16);
      if (effectiveEnergy > startThreshold) {
        this.vadVoiceFrameStreak += 1;
        if (this.vadVoiceFrameStreak >= 2 || effectiveEnergy > startThreshold * 1.4) {
          this.vadSpeaking = true;
          this.vadStartedAt = now;
          this.vadLastVoiceAt = now;
          this.vadPeakRms = effectiveEnergy;
          this.vadPcmChunks = [...this.preRollChunks, pcm16];
          this.startVadMediaRecorder();
          this.onVadStateCb?.(true);
        }
      } else {
        this.vadVoiceFrameStreak = 0;
      }
      return;
    }

    this.vadPcmChunks.push(pcm16);
    if (effectiveEnergy > this.vadPeakRms) this.vadPeakRms = effectiveEnergy;
    const effectiveHold = Math.min(0.06, Math.max(holdThreshold, this.ambientFloor * 2.0, this.vadPeakRms * 0.34));
    if (effectiveEnergy > effectiveHold) {
      this.vadLastVoiceAt = now;
    }

    const silenceElapsed = now - this.vadLastVoiceAt;
    const totalElapsed = now - this.vadStartedAt;
    const vadSilenceWaitMs = this.silenceDurationMs === 0 ? 220 : this.silenceDurationMs;
    if ((silenceElapsed >= vadSilenceWaitMs && totalElapsed >= 260) || totalElapsed >= MAX_UTTERANCE_DURATION_MS) {
      const chunks = this.vadPcmChunks;
      const peak = this.vadPeakRms;
      const started = this.vadStartedAt;
      const clip = this.finalizePcmClip(chunks, peak, started, false);
      if (clip && clip.peakRms >= 0.00035) {
        this.resetVadCapture(false);
        this.onVadClipCb?.(clip);
      } else {
        // Fallback to encoded MediaRecorder blob whenever PCM buffer lacks clear energy
        this.resetVadCapture(true, peak);
      }
    }
  }

  private resetVadCapture(emitMediaRecorder = false, peakHint = 0.03) {
    const wasSpeaking = this.vadSpeaking;
    this.vadSpeaking = false;
    this.vadVoiceFrameStreak = 0;
    this.vadPcmChunks = [];
    this.vadPeakRms = 0;
    this.stopVadMediaRecorder(emitMediaRecorder, peakHint);
    if (wasSpeaking) {
      this.onVadStateCb?.(false);
    }
  }

  async ensureMicAccess(): Promise<boolean> {
    this.unlockFromGesture();
    await this.start({
      muted: this.muted,
      noiseSuppression: this.noiseSuppression,
      echoCancellation: this.echoCancellation,
      autoGain: this.autoGain,
      highpassHz: this.highpassHz,
      noiseGateThreshold: this.noiseGateThreshold,
      silenceDurationMs: this.silenceDurationMs,
      inputDeviceId: this.inputDeviceId,
    });
    await this.resumeContext();
    return this.hardwareMicAvailable;
  }

  setVadClipHandler(
    enabled: boolean,
    onClip: ((clip: CapturedAudioClip) => void) | null,
    onSpeakingChange?: ((speaking: boolean) => void) | null
  ) {
    this.vadEnabled = enabled;
    this.onVadClipCb = onClip;
    this.onVadStateCb = onSpeakingChange || null;
    if (!enabled) {
      this.resetVadCapture();
    }
  }

  /**
   * Dual-engine manual dictation: captures both 16kHz PCM frames (via AudioContext)
   * AND parallel encoded MediaRecorder chunks so Chromium iframe/audio-graph hiccups
   * still deliver real spoken audio to transcription.
   */
  async startManualRecording(onAutoComplete?: (clip: CapturedAudioClip | null) => void): Promise<boolean> {
    this.unlockFromGesture();
    const ok = await this.ensureMicAccess();
    if (!ok || !this.stream) return false;
    if (this.manualActive) return true;
    this.resetVadCapture();

    this.manualPcmChunks = [...this.preRollChunks.slice(-3)];
    this.manualStartedAt = performance.now();
    this.manualLastVoiceAt = performance.now();
    this.manualHeardSpeech = false;
    this.manualPeakRms = 0;
    this.onManualAutoStopCb = onAutoComplete || null;
    this.manualActive = true;

    if (typeof MediaRecorder !== "undefined") {
      try {
        const mime = pickSupportedRecorderMime();
        const rec = mime ? new MediaRecorder(this.stream, { mimeType: mime }) : new MediaRecorder(this.stream);
        this.fallbackChunks = [];
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) this.fallbackChunks.push(e.data);
        };
        this.fallbackMediaRecorder = rec;
        rec.start(100);
      } catch {
        this.fallbackMediaRecorder = null;
      }
    }

    return Boolean(this.workletNode || this.processor || this.fallbackMediaRecorder);
  }

  private finishManualPcmSync(): CapturedAudioClip | null {
    const chunks = this.manualPcmChunks;
    const peak = this.manualPeakRms;
    const started = this.manualStartedAt;
    this.manualPcmChunks = [];
    this.manualHeardSpeech = false;
    this.onManualAutoStopCb = null;
    return this.finalizePcmClip(chunks, peak, started, true);
  }

  stopManualRecording(): Promise<CapturedAudioClip | null> {
    if (!this.manualActive) {
      return Promise.resolve(null);
    }

    this.manualActive = false;
    const pcmClip = this.workletNode || this.processor ? this.finishManualPcmSync() : null;
    const rec = this.fallbackMediaRecorder;

    if (!rec || rec.state === "inactive") {
      this.fallbackMediaRecorder = null;
      this.fallbackChunks = [];
      return Promise.resolve(pcmClip);
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (clip: CapturedAudioClip | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(stopTimeout);
        resolve(clip);
      };
      const stopTimeout = setTimeout(() => {
        this.fallbackMediaRecorder = null;
        this.fallbackChunks = [];
        finish(pcmClip);
      }, 1200);

      rec.onstop = () => {
        const chunks = this.fallbackChunks;
        const durationMs = Math.max(0, Math.round(performance.now() - this.manualStartedAt));
        this.fallbackChunks = [];
        this.fallbackMediaRecorder = null;

        // Prefer lossless normalized 16kHz PCM WAV whenever clear real PCM energy flowed
        if (pcmClip && pcmClip.peakRms >= 0.0006) {
          finish(pcmClip);
          return;
        }

        if (!chunks.length) {
          finish(pcmClip);
          return;
        }
        const outMime = (rec.mimeType || "audio/webm").split(";")[0];
        const blob = new Blob(chunks, { type: outMime });
        if (blob.size < 160) {
          finish(pcmClip);
          return;
        }
        void blobToBase64(blob)
          .then((base64) => finish({ base64, mimeType: outMime, durationMs, peakRms: 0.05, manual: true }))
          .catch(() => finish(pcmClip));
      };
      try {
        try {
          rec.requestData();
        } catch {
          // ignore unsupported requestData
        }
        rec.stop();
      } catch {
        this.fallbackMediaRecorder = null;
        this.fallbackChunks = [];
        finish(pcmClip);
      }
    });
  }

  isManualRecording() {
    return this.manualActive;
  }

  getSilenceDurationMs(): number {
    return this.silenceDurationMs;
  }

  updateSettings(
    opts: Partial<{
      muted: boolean;
      noiseSuppression: boolean;
      echoCancellation: boolean;
      autoGain: boolean;
      highpassHz: number;
      noiseGateThreshold: number;
      silenceDurationMs: number;
      inputDeviceId: string;
    }>
  ) {
    if (typeof opts.muted === "boolean") {
      this.muted = opts.muted;
      this.applyTrackMute();
      if (opts.muted) {
        this.resetVadCapture();
      }
    }
    if (typeof opts.inputDeviceId === "string") {
      this.inputDeviceId = opts.inputDeviceId;
    }
    if (typeof opts.noiseGateThreshold === "number") {
      this.noiseGateThreshold = Math.max(0.003, Math.min(0.3, opts.noiseGateThreshold));
    }
    if (typeof opts.silenceDurationMs === "number") {
      this.silenceDurationMs = clampVoiceSendDelayMs(opts.silenceDurationMs);
    }
    if (typeof opts.highpassHz === "number") {
      this.highpassHz = opts.highpassHz;
      if (this.highpass) {
        this.highpass.frequency.value = opts.highpassHz;
      }
    }
    if (typeof opts.noiseSuppression === "boolean") this.noiseSuppression = opts.noiseSuppression;
    if (typeof opts.echoCancellation === "boolean") this.echoCancellation = opts.echoCancellation;
    if (typeof opts.autoGain === "boolean") this.autoGain = opts.autoGain;
  }

  private applyTrackMute() {
    if (!this.stream) return;
    for (const track of this.stream.getAudioTracks()) {
      track.enabled = !this.muted;
    }
  }

  triggerVoicePulse(durationMs = 1800) {
    this.simulatedPulseUntil = performance.now() + durationMs;
  }

  setSpeakingTts(speaking: boolean) {
    this.speakingTts = speaking;
    if (speaking) {
      this.resetVadCapture();
      this.preRollChunks = [];
      this.preRollSampleCount = 0;
    }
  }

  sample(nowMs = performance.now()): AudioSampleState {
    let rawRms = 0;
    const bands = new Array<number>(28).fill(0);
    const contextSuspended = Boolean(this.ctx && this.ctx.state === "suspended");

    if (this.analyser && !this.muted && !contextSuspended) {
      this.analyser.getFloatTimeDomainData(this.timeBuf);
      let sq = 0;
      for (let i = 0; i < this.timeBuf.length; i++) {
        sq += this.timeBuf[i] * this.timeBuf[i];
      }
      const instantRms = Math.max(Math.sqrt(sq / Math.max(1, this.timeBuf.length)), this.latestFrameRms);
      this.smoothRms =
        instantRms > this.smoothRms
          ? this.smoothRms * 0.45 + instantRms * 0.55
          : this.smoothRms * 0.8 + instantRms * 0.2;
      rawRms = this.smoothRms;

      this.analyser.getByteFrequencyData(this.freqBuf);
      for (let b = 0; b < 28; b++) {
        const idxA = 2 + Math.floor(b * 1.45);
        const idxB = Math.min(this.freqBuf.length - 1, idxA + 1);
        const val = ((this.freqBuf[idxA] || 0) * 0.65 + (this.freqBuf[idxB] || 0) * 0.35) / 255;
        this.smoothBands[b] =
          val > this.smoothBands[b]
            ? this.smoothBands[b] * 0.45 + val * 0.55
            : this.smoothBands[b] * 0.78 + val * 0.22;
        bands[b] = this.smoothBands[b];
      }
    }

    const pulseActive = nowMs < this.simulatedPulseUntil && !this.muted;
    const ttsEnergy =
      this.speakingTts || pulseActive
        ? 0.38 + 0.34 * Math.abs(Math.sin(nowMs * 0.01)) * Math.abs(Math.cos(nowMs * 0.0044))
        : 0;

    const gatedEnergy = applyNoiseGate(
      rawRms,
      this.noiseGateThreshold,
      this.muted,
      this.speakingTts || pulseActive,
      ttsEnergy
    );

    if (gatedEnergy > 0 && (this.speakingTts || pulseActive)) {
      for (let b = 0; b < 28; b++) {
        const distCenter = 1 - Math.abs(b - 13.5) / 14;
        bands[b] = Math.max(
          bands[b],
          gatedEnergy * distCenter * (0.55 + 0.45 * Math.abs(Math.sin(nowMs * 0.015 + b * 0.6)))
        );
      }
    } else if (gatedEnergy === 0) {
      bands.fill(0);
    }

    const hasPcm = Boolean(this.workletNode || this.processor);
    const hasMediaRec = Boolean(this.fallbackMediaRecorder || this.vadMediaRecorder);
    const captureEngine: AudioSampleState["captureEngine"] =
      hasPcm || hasMediaRec
        ? "pcm+mediarecorder"
        : "inactive";

    return {
      micActive: !this.muted,
      muted: this.muted,
      rms: Number(rawRms.toFixed(4)),
      gatedEnergy,
      bands,
      speakingTts: this.speakingTts || pulseActive,
      hardwareMicAvailable: this.hardwareMicAvailable,
      contextSuspended,
      vadActive: this.vadSpeaking || this.manualActive || (!this.muted && gatedEnergy > 0.01),
      permissionError: this.permissionError,
      framesReceived: this.framesReceivedCount,
      sampleRate: this.activeSampleRate,
      captureEngine,
      deviceLabel: this.activeDeviceLabel,
    };
  }

  dispose() {
    if (this.fallbackMediaRecorder && this.fallbackMediaRecorder.state !== "inactive") {
      try {
        this.fallbackMediaRecorder.stop();
      } catch {
        // ignore
      }
    }
    this.fallbackMediaRecorder = null;
    this.fallbackChunks = [];
    this.teardownAudioGraph();
    if (typeof window !== "undefined" && this.unlockBound) {
      window.removeEventListener("pointerdown", this.onUserGesture);
      window.removeEventListener("keydown", this.onUserGesture);
      this.unlockBound = false;
    }
    if (this.ctx && this.ctx.state !== "closed") {
      void this.ctx.close();
    }
    this.ctx = null;
  }
}

export type AudioChangerMode = "normal" | "deep_jarvis" | "cyber_synth" | "comms_radio" | "high_pitch";

export function getVoiceChangerProsody(
  preset: AudioChangerMode,
  baseRate: number,
  basePitch: number
): { rate: number; pitch: number } {
  switch (preset) {
    case "deep_jarvis":
      return { rate: Math.max(0.75, baseRate * 0.95), pitch: Math.max(0.6, basePitch * 0.78) };
    case "cyber_synth":
      return { rate: Math.min(1.5, baseRate * 1.03), pitch: Math.max(0.7, basePitch * 0.88) };
    case "comms_radio":
      return { rate: Math.min(1.5, baseRate * 1.08), pitch: Math.min(1.4, basePitch * 1.04) };
    case "high_pitch":
      return { rate: Math.min(1.5, baseRate * 1.06), pitch: Math.min(1.5, basePitch * 1.25) };
    default:
      return { rate: baseRate, pitch: basePitch };
  }
}

export interface JarvisSpeechOpts {
  enabled: boolean;
  rate: number;
  pitch: number;
  voiceId?: string;
  changer?: AudioChangerMode;
  changerPreset?: AudioChangerMode;
  fastWhisper?: boolean;
  lang?: string;
}

interface SpeechFetchResult {
  audioDataUrl?: string;
  fallback?: string;
  reason?: string;
}

interface QueuedSpeechItem {
  seq: number;
  clean: string;
  rate: number;
  pitch: number;
  voiceId: string;
  preset: AudioChangerMode;
  fastWhisper: boolean;
  lang: string;
  audioPromise: Promise<SpeechFetchResult | null> | null;
  onStart?: () => void;
}

// 44-byte 1-sample silent WAV used strictly inside user-gesture handlers to unlock mobile <audio> autoplay.
const SILENT_UNLOCK_WAV_URL =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

let sharedAudioEl: HTMLAudioElement | null = null;
let sharedAudioUnlocked = false;
let activeAudioBlobUrl: string | null = null;
let activePlaybackCtx: AudioContext | null = null;
let webAudioUnlocked = false;
let activeBufferSource: AudioBufferSourceNode | null = null;
let activeSpeechEndCb: (() => void) | null = null;
let activeSpeechDelayTimer: ReturnType<typeof setTimeout> | null = null;
let activeSpeechWatchdog: ReturnType<typeof setTimeout> | null = null;
let activeSpeechStartTimer: ReturnType<typeof setTimeout> | null = null;
let activeSpeechKeepAlive: ReturnType<typeof setInterval> | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
const retainedUtterances = new Set<SpeechSynthesisUtterance>();
let speechSeq = 0;
let clientTtsCooldownUntil = 0;
let lastSynthCancelAt = 0;
let cachedSynthVoices: SpeechSynthesisVoice[] = [];
let speechQueue: QueuedSpeechItem[] = [];
let speechWorkerRunning = false;
let speechStreamOpenSeq = -1;
let speechStreamStartedAny = false;
let speechStreamEndCb: (() => void) | null = null;
let lastBlockedSpeechReplay: { text: string; opts: JarvisSpeechOpts } | null = null;
let playbackBlockedState = false;
const playbackBlockedListeners = new Set<(blocked: boolean) => void>();
const activeFetchControllers = new Set<AbortController>();

function setPlaybackBlocked(blocked: boolean) {
  if (playbackBlockedState === blocked) return;
  playbackBlockedState = blocked;
  for (const listener of playbackBlockedListeners) {
    try {
      listener(blocked);
    } catch {
      // ignore
    }
  }
}

export function subscribeAudioPlaybackBlocked(listener: (blocked: boolean) => void): () => void {
  playbackBlockedListeners.add(listener);
  listener(playbackBlockedState);
  return () => {
    playbackBlockedListeners.delete(listener);
  };
}

export function replayBlockedSpeechIfAny(): boolean {
  unlockPlaybackFromGesture();
  if (!lastBlockedSpeechReplay) return false;
  const { text, opts } = lastBlockedSpeechReplay;
  lastBlockedSpeechReplay = null;
  setPlaybackBlocked(false);
  speakJarvisReply(text, opts);
  return true;
}

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  try {
    cachedSynthVoices = window.speechSynthesis.getVoices?.() || [];
    window.speechSynthesis.addEventListener?.("voiceschanged", () => {
      cachedSynthVoices = window.speechSynthesis.getVoices?.() || [];
    });
  } catch {
    // ignore in headless browsers
  }
}

function clearSpeechTimers() {
  if (activeSpeechDelayTimer) {
    clearTimeout(activeSpeechDelayTimer);
    activeSpeechDelayTimer = null;
  }
  if (activeSpeechWatchdog) {
    clearTimeout(activeSpeechWatchdog);
    activeSpeechWatchdog = null;
  }
  if (activeSpeechStartTimer) {
    clearTimeout(activeSpeechStartTimer);
    activeSpeechStartTimer = null;
  }
  if (activeSpeechKeepAlive) {
    clearInterval(activeSpeechKeepAlive);
    activeSpeechKeepAlive = null;
  }
}

function revokeActiveAudioBlobUrl() {
  if (activeAudioBlobUrl) {
    try {
      URL.revokeObjectURL(activeAudioBlobUrl);
    } catch {
      // ignore
    }
    activeAudioBlobUrl = null;
  }
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  const raw = atob(base64);
  const buf = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
  return buf;
}

function getOrCreateSharedAudio(): HTMLAudioElement | null {
  if (typeof window === "undefined" || typeof Audio === "undefined") return null;
  if (!sharedAudioEl) {
    sharedAudioEl = new Audio();
    sharedAudioEl.preload = "auto";
    (sharedAudioEl as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
    sharedAudioEl.setAttribute?.("playsinline", "true");
    sharedAudioEl.setAttribute?.("webkit-playsinline", "true");
  }
  return sharedAudioEl;
}

export function unlockPlaybackFromGesture() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      if (!activePlaybackCtx || activePlaybackCtx.state === "closed") {
        activePlaybackCtx = new AudioCtx();
      }
      if (activePlaybackCtx.state === "suspended") {
        void activePlaybackCtx.resume().catch(() => {});
      }
      if (!webAudioUnlocked && activePlaybackCtx) {
        try {
          const silentBuf = activePlaybackCtx.createBuffer(1, 1, 22050);
          const src = activePlaybackCtx.createBufferSource();
          src.buffer = silentBuf;
          src.connect(activePlaybackCtx.destination);
          src.start(0);
          webAudioUnlocked = true;
        } catch {
          // ignore if gesture has expired
        }
      }
    }

    const audio = getOrCreateSharedAudio();
    if (audio && !sharedAudioUnlocked) {
      try {
        // Never overwrite an actively playing clip during unrelated taps
        if (audio.paused && !audio.src) {
          audio.muted = true;
          audio.src = SILENT_UNLOCK_WAV_URL;
          const p = audio.play();
          if (p && typeof p.then === "function") {
            void p
              .then(() => {
                audio.pause();
                audio.currentTime = 0;
                audio.muted = false;
                audio.removeAttribute("src");
                audio.load();
                sharedAudioUnlocked = true;
                setPlaybackBlocked(false);
              })
              .catch(() => {
                audio.muted = false;
                audio.removeAttribute("src");
              });
          } else {
            sharedAudioUnlocked = true;
          }
        }
      } catch {
        audio.muted = false;
      }
    }

    if ("speechSynthesis" in window) {
      cachedSynthVoices = window.speechSynthesis.getVoices?.() || cachedSynthVoices;
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
    }
    if (activePlaybackCtx?.state === "running" || sharedAudioUnlocked) {
      setPlaybackBlocked(false);
    }
  } catch {
    // ignore in headless browsers
  }
}

export function stopJarvisSpeech() {
  speechSeq += 1;
  speechQueue = [];
  speechWorkerRunning = false;
  speechStreamOpenSeq = -1;
  speechStreamStartedAny = false;
  clearSpeechTimers();
  activeUtterance = null;
  retainedUtterances.clear();
  for (const ctrl of activeFetchControllers) {
    try {
      ctrl.abort();
    } catch {
      // ignore
    }
  }
  activeFetchControllers.clear();

  if (sharedAudioEl) {
    try {
      sharedAudioEl.onended = null;
      sharedAudioEl.onerror = null;
      sharedAudioEl.pause();
      sharedAudioEl.removeAttribute("src");
      sharedAudioEl.load();
    } catch {
      // ignore
    }
  }
  revokeActiveAudioBlobUrl();

  if (activeBufferSource) {
    try {
      activeBufferSource.onended = null;
      activeBufferSource.stop();
      activeBufferSource.disconnect();
    } catch {
      // ignore
    }
    activeBufferSource = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
        window.speechSynthesis.cancel();
        lastSynthCancelAt = Date.now();
      }
    } catch {
      // ignore
    }
  }
  const androidBridge =
    typeof window !== "undefined"
      ? (window as unknown as { JarvisAndroid?: { stopSpeech?: () => void } }).JarvisAndroid
      : undefined;
  try {
    androidBridge?.stopSpeech?.();
  } catch {
    // ignore
  }
  if (speechStreamEndCb) {
    const cb = speechStreamEndCb;
    speechStreamEndCb = null;
    cb();
  }
  if (activeSpeechEndCb) {
    const cb = activeSpeechEndCb;
    activeSpeechEndCb = null;
    cb();
  }
}

async function playWavDataUrlViaWebAudio(
  dataUrl: string,
  rate: number,
  seq: number,
  onStart?: () => void
): Promise<"ok" | "blocked" | "failed"> {
  if (typeof window === "undefined") return "failed";
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return "failed";
    if (!activePlaybackCtx || activePlaybackCtx.state === "closed") {
      activePlaybackCtx = new AudioCtx();
    }
    if (activePlaybackCtx.state === "suspended") {
      await Promise.race([
        activePlaybackCtx.resume().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, 350)),
      ]);
    }
    if (activePlaybackCtx.state === "suspended") {
      return "blocked";
    }
    const buf = dataUrlToBytes(dataUrl);
    const decoded = await activePlaybackCtx.decodeAudioData(buf.slice().buffer);
    if (seq !== speechSeq) return "ok";

    const src = activePlaybackCtx.createBufferSource();
    src.buffer = decoded;
    const safeRate = Math.max(0.8, Math.min(1.35, rate));
    src.playbackRate.value = safeRate;
    const gain = activePlaybackCtx.createGain();
    gain.gain.value = 1.05;
    src.connect(gain);
    gain.connect(activePlaybackCtx.destination);
    activeBufferSource = src;

    webAudioUnlocked = true;
    setPlaybackBlocked(false);
    onStart?.();
    const expectedMs = Math.max(1500, Math.round((decoded.duration * 1000) / safeRate) + 2000);
    return await new Promise<"ok">((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (activeBufferSource === src) activeBufferSource = null;
        resolve("ok");
      }, expectedMs);
      src.onended = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeBufferSource === src) activeBufferSource = null;
        resolve("ok");
      };
      src.start(0);
    });
  } catch {
    return "failed";
  }
}

async function playWavViaHtmlAudio(
  dataUrl: string,
  rate: number,
  seq: number,
  onStart?: () => void
): Promise<"ok" | "blocked" | "failed"> {
  const audio = getOrCreateSharedAudio();
  if (!audio) return "failed";

  try {
    revokeActiveAudioBlobUrl();
    const bytes = dataUrlToBytes(dataUrl);
    const blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: "audio/wav",
    });
    const blobUrl = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : dataUrl;
    if (blobUrl.startsWith("blob:")) {
      activeAudioBlobUrl = blobUrl;
    }

    audio.muted = false;
    audio.volume = 1.0;
    audio.playbackRate = Math.max(0.85, Math.min(1.35, rate));
    audio.src = blobUrl;

    return await new Promise<"ok" | "blocked" | "failed">((resolve) => {
      let settled = false;
      const cleanup = () => {
        audio.onended = null;
        audio.onerror = null;
        revokeActiveAudioBlobUrl();
      };
      const failSafe = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve("ok");
      }, 28_000);
      audio.onended = () => {
        if (settled) return;
        settled = true;
        clearTimeout(failSafe);
        cleanup();
        resolve("ok");
      };
      audio.onerror = () => {
        if (settled) return;
        settled = true;
        clearTimeout(failSafe);
        cleanup();
        resolve("failed");
      };
      if (seq !== speechSeq) {
        settled = true;
        clearTimeout(failSafe);
        cleanup();
        resolve("ok");
        return;
      }
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.then === "function") {
        playPromise
          .then(() => {
            sharedAudioUnlocked = true;
            setPlaybackBlocked(false);
            onStart?.();
          })
          .catch((err) => {
            if (settled) return;
            settled = true;
            clearTimeout(failSafe);
            cleanup();
            const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
            resolve(/NotAllowed|autoplay|gesture|user/i.test(msg) ? "blocked" : "failed");
          });
      } else {
        sharedAudioUnlocked = true;
        setPlaybackBlocked(false);
        onStart?.();
      }
    });
  } catch {
    revokeActiveAudioBlobUrl();
    return "failed";
  }
}

function speakWithBrowserFallback(
  clean: string,
  rate: number,
  pitch: number,
  lang: string,
  seq: number,
  onStart?: () => void,
  finish?: () => void,
  allowInterruptPrev = true,
  voiceId?: string
): Promise<boolean> {
  if (typeof window === "undefined" || seq !== speechSeq) {
    finish?.();
    return Promise.resolve(false);
  }

  // Prefer native Android TTS bridge when embedded inside APK WebView and offline/browser fallback triggers
  const androidBridge = (
    window as unknown as {
      JarvisAndroid?: { speak?: (txt: string, rate: number, pitch: number, lang: string) => boolean };
    }
  ).JarvisAndroid;
  if (androidBridge?.speak) {
    try {
      const okNative = androidBridge.speak(clean, rate, pitch, lang);
      if (okNative) {
        onStart?.();
        const estMs = Math.max(900, Math.min(18_000, clean.length * 62));
        return new Promise<boolean>((resolve) => {
          setTimeout(() => {
            finish?.();
            resolve(true);
          }, estMs);
        });
      }
    } catch {
      // fall through to Web Speech API
    }
  }

  if (!("speechSynthesis" in window)) {
    finish?.();
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    try {
      const profile = resolveVoiceProfile(voiceId);
      const synth = window.speechSynthesis;
      const msSinceCancel = Date.now() - lastSynthCancelAt;
      const needsDelay = allowInterruptPrev ? msSinceCancel < 55 || synth.speaking || synth.pending : false;
      if (allowInterruptPrev && (synth.speaking || synth.pending)) {
        synth.cancel();
        lastSynthCancelAt = Date.now();
      }

      const startSpeech = (useDefaultVoiceOnly = false) => {
        if (seq !== speechSeq) {
          finish?.();
          resolve(false);
          return;
        }
        clearSpeechTimers();
        const utt = new SpeechSynthesisUtterance(clean);
        activeUtterance = utt;
        retainedUtterances.add(utt);
        utt.volume = 1.0;
        utt.rate = Math.max(0.84, Math.min(1.32, rate * profile.rateMul));
        utt.pitch = Math.max(0.76, Math.min(1.28, pitch * profile.pitchMul));
        const targetLang =
          lang === "fr"
            ? "fr-FR"
            : lang === "es"
            ? "es-ES"
            : lang === "ar" || lang === "ary"
            ? "ar-MA"
            : profile.accent.startsWith("British")
            ? "en-GB"
            : "en-US";
        utt.lang = targetLang;

        if (!useDefaultVoiceOnly) {
          const voices = synth.getVoices?.() || cachedSynthVoices;
          if (voices.length) cachedSynthVoices = voices;
          const langPrefix = targetLang.slice(0, 2).toLowerCase();
          const profileRegex = new RegExp(profile.browserVoicePattern, "i");
          const oppositeRegex =
            profile.gender === "male"
              ? /\bfemale\b|libby|sonia|aria|jenny|samantha|victoria|serena|emma|ava|clara|karen|moira|zira|hazel|susan/i
              : /\bmale\b|daniel|arthur|oliver|george|ryan|brian|guy|christopher|david|andrew|mark|alex|james|richard/i;
          const isAllowedGender = (name: string) => !oppositeRegex.test(name) && !/whisper/i.test(name);

          const matchingVoice =
            voices.find(
              (v) => v.localService && v.lang.toLowerCase().startsWith(langPrefix) && profileRegex.test(v.name) && isAllowedGender(v.name)
            ) ||
            voices.find(
              (v) => v.lang.toLowerCase().startsWith(langPrefix) && profileRegex.test(v.name) && isAllowedGender(v.name)
            ) ||
            voices.find(
              (v) =>
                v.localService &&
                v.lang.toLowerCase().startsWith(langPrefix) &&
                /natural|neural|online|google|microsoft|english/i.test(v.name) &&
                isAllowedGender(v.name)
            ) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix) && isAllowedGender(v.name)) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(langPrefix) && !/whisper/i.test(v.name)) ||
            voices.find((v) => v.localService) ||
            voices[0];
          if (matchingVoice) {
            utt.voice = matchingVoice;
          }
        }

        let started = false;
        let finished = false;
        const done = (spokeOk: boolean) => {
          if (finished) return;
          finished = true;
          retainedUtterances.delete(utt);
          if (activeUtterance === utt) activeUtterance = null;
          clearSpeechTimers();
          finish?.();
          resolve(spokeOk);
        };

        utt.onstart = () => {
          started = true;
          if (activeSpeechStartTimer) {
            clearTimeout(activeSpeechStartTimer);
            activeSpeechStartTimer = null;
          }
          if (seq === speechSeq) onStart?.();
        };
        utt.onend = () => done(true);
        utt.onerror = (ev) => {
          const errCode = String((ev as { error?: string })?.error || "");
          if (/not-allowed/i.test(errCode)) {
            setPlaybackBlocked(true);
            done(false);
            return;
          }
          if (!useDefaultVoiceOnly && !started && seq === speechSeq) {
            synth.cancel();
            lastSynthCancelAt = Date.now();
            activeSpeechDelayTimer = setTimeout(() => startSpeech(true), 60);
            return;
          }
          done(started);
        };

        activeSpeechKeepAlive = setInterval(() => {
          if (seq !== speechSeq) {
            clearSpeechTimers();
            return;
          }
          try {
            if (synth.paused) synth.resume();
          } catch {
            // ignore
          }
        }, 2500);

        activeSpeechStartTimer = setTimeout(() => {
          if (finished || started || seq !== speechSeq) return;
          if (!useDefaultVoiceOnly) {
            synth.cancel();
            lastSynthCancelAt = Date.now();
            activeSpeechDelayTimer = setTimeout(() => startSpeech(true), 60);
          } else {
            synth.cancel();
            lastSynthCancelAt = Date.now();
            done(false);
          }
        }, 2400);

        const watchdogMs = Math.max(4500, Math.min(24000, Math.round((clean.length * 100) / Math.max(0.7, rate)) + 2000));
        activeSpeechWatchdog = setTimeout(() => done(started), watchdogMs);

        if (synth.paused) synth.resume();
        synth.speak(utt);
      };

      if (needsDelay) {
        activeSpeechDelayTimer = setTimeout(() => startSpeech(false), 60);
      } else {
        startSpeech(false);
      }
    } catch {
      clearSpeechTimers();
      finish?.();
      resolve(false);
    }
  });
}

function prefetchSentenceAudio(
  item: Pick<QueuedSpeechItem, "clean" | "preset" | "fastWhisper" | "lang" | "seq" | "voiceId">
): Promise<SpeechFetchResult | null> {
  if (Date.now() < clientTtsCooldownUntil || typeof fetch === "undefined") {
    return Promise.resolve(null);
  }
  const controller = new AbortController();
  activeFetchControllers.add(controller);
  const fetchTimeout = setTimeout(() => controller.abort(), 17_000);

  return fetch("/api/audio/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: controller.signal,
    body: JSON.stringify({
      text: item.clean,
      voiceId: item.voiceId,
      changer: item.preset,
      fastWhisper: item.fastWhisper,
      lang: item.lang,
    }),
  })
    .then(async (resp) => {
      if (!resp.ok || item.seq !== speechSeq) return null;
      const data = (await resp.json()) as SpeechFetchResult;
      if (data.fallback === "browser_speech" && data.reason === "quota_or_auth") {
        clientTtsCooldownUntil = Date.now() + 20_000;
        return null;
      }
      if (data.fallback === "browser_speech") {
        return null;
      }
      return data;
    })
    .catch(() => null)
    .finally(() => {
      clearTimeout(fetchTimeout);
      activeFetchControllers.delete(controller);
    });
}

async function playSingleQueuedItem(item: QueuedSpeechItem): Promise<void> {
  if (item.seq !== speechSeq) return;
  const notifyStart = () => {
    if (item.seq !== speechSeq) return;
    if (!speechStreamStartedAny) {
      speechStreamStartedAny = true;
      item.onStart?.();
    }
  };

  let data: SpeechFetchResult | null = null;
  if (item.audioPromise) {
    data = await item.audioPromise;
  }
  if (item.seq !== speechSeq) return;

  if (data?.audioDataUrl) {
    // WebAudio decoded playback works reliably on async mobile & desktop replies once unlocked by any tap
    const webAudioRes = await playWavDataUrlViaWebAudio(data.audioDataUrl, item.rate, item.seq, notifyStart);
    if (webAudioRes === "ok") return;
    if (item.seq !== speechSeq) return;

    const htmlAudioRes = await playWavViaHtmlAudio(data.audioDataUrl, item.rate, item.seq, notifyStart);
    if (htmlAudioRes === "ok") return;
    if (webAudioRes === "blocked" || htmlAudioRes === "blocked") {
      lastBlockedSpeechReplay = {
        text: item.clean,
        opts: {
          enabled: true,
          rate: item.rate,
          pitch: item.pitch,
          voiceId: item.voiceId,
          changer: item.preset,
          fastWhisper: item.fastWhisper,
          lang: item.lang,
        },
      };
      setPlaybackBlocked(true);
    }
  }

  if (item.seq !== speechSeq) return;
  const spoke = await speakWithBrowserFallback(
    item.clean,
    item.rate,
    item.pitch,
    item.lang,
    item.seq,
    notifyStart,
    undefined,
    false,
    item.voiceId
  );
  if (!spoke && playbackBlockedState && !lastBlockedSpeechReplay) {
    lastBlockedSpeechReplay = {
      text: item.clean,
      opts: {
        enabled: true,
        rate: item.rate,
        pitch: item.pitch,
        voiceId: item.voiceId,
        changer: item.preset,
        fastWhisper: item.fastWhisper,
        lang: item.lang,
      },
    };
  }
}

let speechStreamWatchdog: ReturnType<typeof setTimeout> | null = null;

function clearSpeechStreamWatchdog() {
  if (speechStreamWatchdog) {
    clearTimeout(speechStreamWatchdog);
    speechStreamWatchdog = null;
  }
}

async function runSpeechQueueWorker() {
  if (speechWorkerRunning) return;
  speechWorkerRunning = true;
  try {
    while (speechQueue.length > 0) {
      const next = speechQueue.shift()!;
      if (next.seq !== speechSeq) continue;
      await playSingleQueuedItem(next);
    }
  } finally {
    speechWorkerRunning = false;
    if (speechQueue.length > 0) {
      void runSpeechQueueWorker();
    } else if (speechStreamOpenSeq !== speechSeq) {
      clearSpeechStreamWatchdog();
      if (speechStreamEndCb) {
        const cb = speechStreamEndCb;
        speechStreamEndCb = null;
        speechStreamStartedAny = false;
        cb();
      }
    }
  }
}

export function beginJarvisSpeechStream(onEnd?: () => void): number {
  unlockPlaybackFromGesture();
  stopJarvisSpeech();
  clearSpeechStreamWatchdog();
  speechStreamOpenSeq = speechSeq;
  speechStreamStartedAny = false;
  speechStreamEndCb = onEnd || null;
  const activeSeq = speechSeq;
  speechStreamWatchdog = setTimeout(() => {
    if (speechSeq === activeSeq && speechStreamEndCb) {
      speechStreamOpenSeq = -1;
      speechQueue = [];
      speechWorkerRunning = false;
      const cb = speechStreamEndCb;
      speechStreamEndCb = null;
      speechStreamStartedAny = false;
      cb();
    }
  }, 35_000);
  return speechSeq;
}

export function enqueueJarvisSpeechChunk(
  text: string,
  opts: JarvisSpeechOpts,
  sessionSeq: number,
  onStart?: () => void
) {
  if (!opts.enabled || typeof window === "undefined" || sessionSeq !== speechSeq) return;
  const clean = sanitizeSpeechText(text);
  if (!clean) return;
  const preset = opts.changer || opts.changerPreset || "normal";
  const tuned = getVoiceChangerProsody(preset, opts.rate || 1.0, opts.pitch || 1.0);
  const item: QueuedSpeechItem = {
    seq: sessionSeq,
    clean,
    rate: tuned.rate,
    pitch: tuned.pitch,
    voiceId: opts.voiceId || "jarvis_british_male",
    preset,
    fastWhisper: Boolean(opts.fastWhisper),
    lang: opts.lang || "en",
    audioPromise: null,
    onStart,
  };
  item.audioPromise = prefetchSentenceAudio(item);
  speechQueue.push(item);
  void runSpeechQueueWorker();
}

export function finishJarvisSpeechStream(sessionSeq: number) {
  if (sessionSeq !== speechSeq) return;
  speechStreamOpenSeq = -1;
  if (!speechWorkerRunning && speechQueue.length === 0) {
    clearSpeechStreamWatchdog();
    if (speechStreamEndCb) {
      const cb = speechStreamEndCb;
      speechStreamEndCb = null;
      speechStreamStartedAny = false;
      cb();
    }
  }
}

export function speakJarvisReply(
  text: string,
  opts: JarvisSpeechOpts,
  onStart?: () => void,
  onEnd?: () => void
) {
  if (!opts.enabled || typeof window === "undefined") {
    onEnd?.();
    return;
  }
  const clean = sanitizeSpeechText(text);
  if (!clean) {
    onEnd?.();
    return;
  }
  const seq = beginJarvisSpeechStream(onEnd);
  const [sentences, tail] = takeCompleteSentences(clean);
  for (const s of sentences) {
    enqueueJarvisSpeechChunk(s, opts, seq, onStart);
  }
  if (tail.trim()) {
    enqueueJarvisSpeechChunk(tail, opts, seq, onStart);
  }
  finishJarvisSpeechStream(seq);
}

export function playVoiceChangerTestSound(
  preset: AudioChangerMode = "normal",
  baseRate = 1.0,
  basePitch = 1.0
) {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const prosody = getVoiceChangerProsody(preset, baseRate, basePitch);
    const now = ctx.currentTime;

    const filter = ctx.createBiquadFilter();
    filter.type = preset === "comms_radio" ? "bandpass" : "lowpass";
    filter.frequency.value =
      preset === "deep_jarvis"
        ? 900
        : preset === "comms_radio"
        ? 1400
        : preset === "high_pitch"
        ? 3600
        : 2200;
    filter.connect(ctx.destination);

    const baseFreq =
      preset === "deep_jarvis"
        ? 135
        : preset === "cyber_synth"
        ? 240
        : preset === "comms_radio"
        ? 310
        : preset === "high_pitch"
        ? 440
        : 220;

    const notes = [1, 1.25, 1.5].map((m) => m * baseFreq * prosody.pitch);
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = preset === "cyber_synth" ? "sawtooth" : preset === "comms_radio" ? "square" : "triangle";
      const t0 = now + idx * (0.11 / Math.max(0.6, prosody.rate));
      const dur = 0.16 / Math.max(0.6, prosody.rate);
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
      osc.connect(gain);
      gain.connect(filter);
      osc.start(t0);
      osc.stop(t0 + dur + 0.02);
    });

    setTimeout(() => {
      if (ctx.state !== "closed") void ctx.close();
    }, 900);
  } catch {
    // Ignore audio context block in headless test environments
  }
}
