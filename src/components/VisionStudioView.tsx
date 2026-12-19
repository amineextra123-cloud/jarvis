import { useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Hand, Plus, Sliders, Sparkles, Trash2 } from "lucide-react";
import {
  GestureTemporalEngine,
  OneEuroFilter,
  RealtimeWebcamHandTracker,
  buildSyntheticBodyLandmarks,
  buildSyntheticHandLandmarks,
  drawBodySkeletonOverlay,
  drawHandSkeletonOverlay,
  findMatchingCustomRule,
  type HandTrackingFrame,
  type VisionTrackingMode,
} from "../lib/handTracking";
import type {
  CustomGestureRule,
  GestureCommandCategory,
  GestureTriggerId,
  JarvisConfig,
} from "../types/jarvis";

interface VisionStudioViewProps {
  config: JarvisConfig;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  onHandFrame?: (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => void;
  onTriggerMacro?: (prompt: string) => void;
  accentColor: string;
}

const GESTURE_TRIGGERS: Array<{ id: GestureTriggerId; name: string }> = [
  { id: "two_hand_spread", name: "Two-Hand / Open Spread" },
  { id: "pinch", name: "Thumb-Index Pinch" },
  { id: "two_finger_pinch", name: "Two-Finger Depth Pinch" },
  { id: "index_point", name: "Index Finger Point" },
  { id: "open_palm", name: "Open Palm" },
  { id: "fist", name: "Closed Fist" },
  { id: "swipe_left", name: "Swipe Left" },
  { id: "swipe_right", name: "Swipe Right" },
  { id: "swipe_up", name: "Swipe Up" },
  { id: "swipe_down", name: "Swipe Down" },
  { id: "victory_peace", name: "Victory / Peace" },
  { id: "thumbs_up", name: "Thumbs Up" },
];

const ACTION_OPTIONS: Array<{ category: GestureCommandCategory; value: string; label: string }> = [
  { category: "system", value: "cursor_move", label: "Mouse: Move Spatial Cursor" },
  { category: "system", value: "left_click", label: "Mouse: Left Click at Cursor" },
  { category: "system", value: "right_click", label: "Mouse: Right Click (Context Menu)" },
  { category: "system", value: "window_minimize", label: "Window: Close to Background Tray" },
  { category: "hologram", value: "hologram_explode", label: "Hologram: Separate / Explode Objects" },
  { category: "hologram", value: "hologram_collapse", label: "Hologram: Assemble / Collapse" },
  { category: "hologram", value: "hologram_select_part", label: "Hologram: Select Target Part" },
  { category: "hologram", value: "hologram_rotate", label: "Hologram: Orbit / Rotate 3D" },
  { category: "hologram", value: "hologram_zoom", label: "Hologram: Zoom Depth" },
  { category: "hologram", value: "hologram_reset", label: "Hologram: Reset View" },
  { category: "system", value: "workspace_prev", label: "System: Previous View" },
  { category: "system", value: "workspace_next", label: "System: Next View" },
  { category: "system", value: "media_play_pause", label: "System: Media Play / Pause" },
  { category: "system", value: "volume_up", label: "System: Volume Up (+10%)" },
  { category: "system", value: "volume_down", label: "System: Volume Down (-10%)" },
  { category: "system", value: "voice_toggle", label: "System: Toggle Voice Mic [F4]" },
  { category: "system", value: "kill_switch", label: "System: Interrupt / Kill Switch" },
  { category: "macro", value: "run_macro", label: "Macro: Run Custom JARVIS Command" },
];

export function VisionStudioView({
  config,
  onUpdateConfig,
  onHandFrame,
  onTriggerMacro,
  accentColor,
}: VisionStudioViewProps) {
  const [camActive, setCamActive] = useState(false);
  const [camError, setCamError] = useState("");
  const [trackerEngine, setTrackerEngine] = useState<"mediapipe" | "optical_fallback" | "virtual_pad">(
    "virtual_pad"
  );
  const [fps, setFps] = useState(0);
  const [detectedGesture, setDetectedGesture] = useState<string>("none");
  const [lastExecutedAction, setLastExecutedAction] = useState<string>("Standby");

  const [virtualGesture, setVirtualGesture] = useState<GestureTriggerId>("two_hand_spread");
  const [virtualSpread, setVirtualSpread] = useState(0.65);
  const [virtualPos, setVirtualPos] = useState({ x: 0.5, y: 0.52 });
  const trackingMode: VisionTrackingMode =
    config.vision.tracking_mode === "full_body" ? "full_body" : "hands";

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackerRef = useRef<RealtimeWebcamHandTracker | null>(null);
  const lastCooldownRef = useRef<Record<string, number>>({});
  const virtualTemporalRef = useRef(new GestureTemporalEngine());
  const loopCleanupRef = useRef<(() => void) | null>(null);

  // One-Euro adaptive low-pass filters for virtual pad & smoothing
  const filterXRef = useRef(
    new OneEuroFilter(config.vision.one_euro_min_cutoff ?? 3.0, config.vision.one_euro_beta ?? 0.42)
  );
  const filterYRef = useRef(
    new OneEuroFilter(config.vision.one_euro_min_cutoff ?? 3.0, config.vision.one_euro_beta ?? 0.42)
  );
  const filterSpreadRef = useRef(
    new OneEuroFilter(config.vision.one_euro_min_cutoff ?? 2.6, config.vision.one_euro_beta ?? 0.28)
  );

  const rules = config.vision.custom_gestures || [];
  const rulesRef = useRef(rules);
  rulesRef.current = rules;
  const configRef = useRef(config);
  configRef.current = config;
  const accentColorRef = useRef(accentColor);
  accentColorRef.current = accentColor;
  const onHandFrameRef = useRef(onHandFrame);
  onHandFrameRef.current = onHandFrame;
  const onTriggerMacroRef = useRef(onTriggerMacro);
  onTriggerMacroRef.current = onTriggerMacro;
  const trackerEngineRef = useRef(trackerEngine);
  trackerEngineRef.current = trackerEngine;
  const detectedGestureRef = useRef(detectedGesture);
  detectedGestureRef.current = detectedGesture;

  useEffect(() => {
    const mc = config.vision.one_euro_min_cutoff ?? 3.0;
    const beta = config.vision.one_euro_beta ?? 0.42;
    filterXRef.current.configure(mc, beta);
    filterYRef.current.configure(mc, beta);
    filterSpreadRef.current.configure(mc, beta * 0.7);
  }, [config.vision.one_euro_min_cutoff, config.vision.one_euro_beta]);

  const dispatchFrame = (rawFrame: HandTrackingFrame) => {
    const nowMs = performance.now();
    const tSec = nowMs / 1000;
    let smoothFrame: HandTrackingFrame = rawFrame;
    if (rawFrame.engine === "virtual_pad") {
      const cx = Math.max(0, Math.min(1, filterXRef.current.filter(rawFrame.cursorX, tSec)));
      const cy = Math.max(0, Math.min(1, filterYRef.current.filter(rawFrame.cursorY, tSec)));
      const spreadFactor = Math.max(0, Math.min(1, filterSpreadRef.current.filter(rawFrame.spreadFactor, tSec)));
      const stableG = virtualTemporalRef.current.update(
        rawFrame.gesture,
        rawFrame.pinchDistance,
        cx,
        cy,
        nowMs
      );
      smoothFrame = {
        ...rawFrame,
        cursorX: cx,
        cursorY: cy,
        spreadFactor,
        gesture: stableG === "none" ? rawFrame.gesture : stableG,
      };
    }

    if (detectedGestureRef.current !== smoothFrame.gesture) {
      detectedGestureRef.current = smoothFrame.gesture;
      setDetectedGesture(smoothFrame.gesture);
    }
    const rule = findMatchingCustomRule(rulesRef.current, smoothFrame);
    if (rule) {
      const now = Date.now();
      const prev = lastCooldownRef.current[rule.id] || 0;
      if (now - prev >= rule.cooldown_ms) {
        lastCooldownRef.current[rule.id] = now;
        setLastExecutedAction(`${rule.label} -> ${rule.action}`);
        if (rule.category === "macro" && rule.macro_prompt && onTriggerMacroRef.current) {
          onTriggerMacroRef.current(rule.macro_prompt);
        }
        onHandFrameRef.current?.(smoothFrame, rule);
      } else {
        onHandFrameRef.current?.(smoothFrame, null);
      }
    } else {
      onHandFrameRef.current?.(smoothFrame, null);
    }
  };

  // Render Virtual Hand Pad when webcam is off
  useEffect(() => {
    if (camActive) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "rgba(4, 15, 25, 0.94)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = `${accentColor}1f`;
    ctx.lineWidth = 1;
    for (let x = 0; x < canvas.width; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, canvas.height);
      ctx.stroke();
    }
    for (let y = 0; y < canvas.height; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(canvas.width, y);
      ctx.stroke();
    }

    if (trackingMode === "full_body") {
      const bodyLm = buildSyntheticBodyLandmarks(
        virtualGesture,
        virtualPos.x,
        virtualPos.y,
        virtualSpread
      );
      drawBodySkeletonOverlay(ctx, canvas.width, canvas.height, bodyLm, accentColor, virtualGesture);
    } else {
      const landmarks = buildSyntheticHandLandmarks(
        virtualGesture,
        virtualPos.x,
        virtualPos.y,
        virtualSpread
      );
      drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, landmarks, accentColor, virtualGesture);
    }
  }, [camActive, trackingMode, virtualGesture, virtualPos, virtualSpread, accentColor]);

  // Live Camera + Shared RealtimeWebcamHandTracker (GPU -> CPU MediaPipe + YCbCr optical fallback)
  useEffect(() => {
    if (!camActive) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setFps(0);
      setTrackerEngine("virtual_pad");
      return;
    }

    let cancelled = false;
    let rafId = 0;
    let lastFrameTime = performance.now();
    let frameCounter = 0;
    const tracker = new RealtimeWebcamHandTracker();
    trackerRef.current = tracker;
    const initMode: VisionTrackingMode =
      configRef.current.vision.tracking_mode === "full_body" ? "full_body" : "hands";

    void tracker
      .init(configRef.current.vision.min_detection_confidence ?? 0.55, initMode)
      .then((engine) => {
        if (!cancelled) setTrackerEngine(engine);
      });

    const acquireCamera = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera API unavailable");
      }
      try {
        return await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 640 }, height: { ideal: 360 }, facingMode: "user" },
          audio: false,
        });
      } catch {
        return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
    };

    acquireCamera()
      .then(async (stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          try {
            await videoRef.current.play();
          } catch {
            // Safari/WebKit fallback
          }
        }

        let timerId = 0;
        const onVisibilityChange = () => {
          if (!document.hidden) {
            tracker.resetForVisibilityResume();
            lastFrameTime = performance.now();
            frameCounter = 0;
          }
        };
        document.addEventListener("visibilitychange", onVisibilityChange);

        const processFrame = () => {
          if (cancelled) return;
          if (document.hidden) {
            lastFrameTime = performance.now();
            timerId = window.setTimeout(() => {
              if (!cancelled) rafId = requestAnimationFrame(processFrame);
            }, 180);
            return;
          }
          const t0 = performance.now();
          const video = videoRef.current;
          const canvas = canvasRef.current;
          if (video && canvas && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
            const activeMode: VisionTrackingMode =
              configRef.current.vision.tracking_mode === "full_body" ? "full_body" : "hands";
            const frame = tracker.processVideoFrame(
              video,
              canvas,
              {
                minDetectionConfidence: configRef.current.vision.min_detection_confidence ?? 0.55,
                invertX: Boolean(configRef.current.vision.invert_x),
                invertY: Boolean(configRef.current.vision.invert_y),
                oneEuroMinCutoff: configRef.current.vision.one_euro_min_cutoff ?? 3.0,
                oneEuroBeta: configRef.current.vision.one_euro_beta ?? 0.42,
                trackingMode: activeMode,
              },
              accentColorRef.current
            );

            if (frame) {
              if (trackerEngineRef.current !== frame.engine) {
                trackerEngineRef.current = frame.engine;
                setTrackerEngine(frame.engine);
              }
              dispatchFrame(frame);
            }
          }

          frameCounter++;
          const now = performance.now();
          if (now - lastFrameTime >= 1000) {
            setFps(frameCounter);
            frameCounter = 0;
            lastFrameTime = now;
          }
          const elapsed = now - t0;
          if (elapsed > 22) {
            timerId = window.setTimeout(() => {
              if (!cancelled) rafId = requestAnimationFrame(processFrame);
            }, 16);
          } else {
            rafId = requestAnimationFrame(processFrame);
          }
        };
        rafId = requestAnimationFrame(processFrame);

        loopCleanupRef.current = () => {
          document.removeEventListener("visibilitychange", onVisibilityChange);
          window.clearTimeout(timerId);
        };
      })
      .catch((err) => {
        if (!cancelled) {
          setCamError(String(err));
          setCamActive(false);
        }
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      loopCleanupRef.current?.();
      loopCleanupRef.current = null;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      trackerRef.current = null;
      tracker.dispose();
    };
  }, [camActive]);

  const updateVision = async (patch: Partial<JarvisConfig["vision"]>) => {
    await onUpdateConfig({
      vision: { ...config.vision, ...patch },
    });
  };

  const updateRule = async (ruleId: string, patch: Partial<CustomGestureRule>) => {
    const nextRules = rules.map((r) => (r.id === ruleId ? { ...r, ...patch } : r));
    const nextLegacy = { ...config.vision.gesture_bindings };
    for (const r of nextRules) {
      if (r.enabled) nextLegacy[r.gesture] = r.action;
    }
    await updateVision({ custom_gestures: nextRules, gesture_bindings: nextLegacy });
  };

  const addCustomRule = async () => {
    const newRule: CustomGestureRule = {
      id: `g-${Date.now()}`,
      gesture: "swipe_up",
      label: "Custom Gesture Command",
      enabled: true,
      handedness: "any",
      category: "hologram",
      action: "hologram_explode",
      sensitivity: 0.7,
      cooldown_ms: 400,
    };
    await updateVision({ custom_gestures: [...rules, newRule] });
  };

  const removeRule = async (ruleId: string) => {
    await updateVision({ custom_gestures: rules.filter((r) => r.id !== ruleId) });
  };

  const triggerVirtualGesture = (g: GestureTriggerId, spreadVal = virtualSpread, pos = virtualPos) => {
    setVirtualGesture(g);
    const landmarks = trackingMode === "hands" ? buildSyntheticHandLandmarks(g, pos.x, pos.y, spreadVal) : [];
    const bodyLandmarks =
      trackingMode === "full_body" ? buildSyntheticBodyLandmarks(g, pos.x, pos.y, spreadVal) : undefined;
    dispatchFrame({
      detected: true,
      engine: "virtual_pad",
      trackingMode,
      handedness: trackingMode === "full_body" ? "both" : "right",
      cursorX: pos.x,
      cursorY: pos.y,
      pinchDistance: g === "pinch" ? 0.12 : 0.75,
      spreadFactor: g === "fist" ? 0 : g === "open_palm" ? 0.5 : spreadVal,
      gesture: g,
      confidence: 0.99,
      landmarks,
      bodyLandmarks,
    });
  };

  return (
    <div data-testid="hand-tracking-studio" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-50 tracking-wide">
            Spatial Hand Tracking & One-Euro Gesture Studio
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Control 3D Project Holograms (separate parts, rotate, zoom, select) and HUD commands with One-Euro smoothed gestures.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center rounded-lg border border-white/15 bg-black/40 p-0.5 text-xs font-mono">
            {(
              [
                { id: "hands", label: "Hand & Dual-Hand" },
                { id: "full_body", label: "Full Body" },
              ] as Array<{ id: VisionTrackingMode; label: string }>
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                data-testid={`studio-tracking-mode-${m.id}`}
                onClick={() => {
                  void updateVision({ tracking_mode: m.id });
                  if (trackerRef.current) {
                    void trackerRef.current.setTrackingMode(m.id).then((eng) => setTrackerEngine(eng));
                  }
                }}
                className="px-2.5 py-1 rounded-md transition-colors"
                style={{
                  backgroundColor: trackingMode === m.id ? `${accentColor}26` : "transparent",
                  color: trackingMode === m.id ? accentColor : "#94A3B8",
                }}
              >
                {m.label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer border border-white/15 bg-black/35 px-3 py-1.5 rounded-lg">
            <input
              type="checkbox"
              checked={config.vision.hologram_control_enabled}
              onChange={(e) => void updateVision({ hologram_control_enabled: e.target.checked })}
              className="accent-cyan-400"
            />
            Link Gestures to 3D Hologram
          </label>

          <button
            type="button"
            onClick={() => {
              setCamError("");
              setCamActive((v) => !v);
            }}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0"
            style={{
              backgroundColor: camActive ? "#EF4444" : accentColor,
              color: camActive ? "#FFFFFF" : "#040810",
            }}
          >
            {camActive ? <CameraOff className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
            {camActive ? "Stop Webcam Feed" : "Start Webcam Tracking"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <section className="xl:col-span-5 rounded-xl border border-white/10 bg-black/35 p-4 space-y-4">
          <div className="flex items-center justify-between text-xs text-slate-300 font-mono">
            <span>
              TRACKER: {trackerEngine.toUpperCase()} · {trackingMode === "full_body" ? "BODY" : "HANDS"} · {detectedGesture.toUpperCase()}
            </span>
            <span className="tabular-nums">{camActive ? `${fps} FPS` : "1€ PAD"}</span>
          </div>

          <div
            className="relative rounded-lg overflow-hidden border border-white/15 bg-black aspect-video cursor-crosshair"
            onPointerMove={(e) => {
              if (camActive || e.buttons !== 1) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const nx = Math.max(0.08, Math.min(0.92, (e.clientX - rect.left) / rect.width));
              const ny = Math.max(0.12, Math.min(0.88, (e.clientY - rect.top) / rect.height));
              const nextPos = { x: nx, y: ny };
              setVirtualPos(nextPos);
              triggerVirtualGesture(virtualGesture, virtualSpread, nextPos);
            }}
          >
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className="absolute w-px h-px opacity-0 pointer-events-none"
            />
            <canvas ref={canvasRef} width={640} height={360} className="w-full h-full object-cover" />
            <div className="pointer-events-none absolute bottom-2 left-2 right-2 flex items-center justify-between text-[11px] font-mono text-slate-200 bg-black/75 border border-white/15 px-2.5 py-1 rounded">
              <span>Action: {lastExecutedAction}</span>
              <span>{camError ? "Cam fallback" : "Drag or camera"}</span>
            </div>
          </div>

          <div className="space-y-2.5 border-t border-white/10 pt-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-slate-100 flex items-center gap-1.5">
                <Hand className="w-3.5 h-3.5" style={{ color: accentColor }} />
                Test Gesture & Spatial Spread
              </span>
              <span className="font-mono tabular-nums" style={{ color: accentColor }}>
                Spread {Math.round(virtualSpread * 100)}%
              </span>
            </div>

            <input
              type="range"
              aria-label="Virtual hand spread distance"
              min={0}
              max={1}
              step={0.01}
              value={virtualSpread}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVirtualSpread(v);
                triggerVirtualGesture("two_hand_spread", v, virtualPos);
              }}
              className="w-full accent-cyan-400"
            />

            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  "two_hand_spread",
                  "pinch",
                  "index_point",
                  "fist",
                  "open_palm",
                  "swipe_left",
                  "swipe_right",
                  "thumbs_up",
                ] as GestureTriggerId[]
              ).map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => triggerVirtualGesture(g)}
                  className={`px-2 py-1 rounded text-[11px] font-mono border transition-colors ${
                    virtualGesture === g
                      ? "bg-white/15 text-white"
                      : "border-white/10 bg-black/40 text-slate-300 hover:border-white/25"
                  }`}
                  style={{ borderColor: virtualGesture === g ? accentColor : undefined }}
                >
                  {g}
                </button>
              ))}
            </div>
          </div>

          {/* One-Euro & Axis Calibration */}
          <div className="grid grid-cols-2 gap-3 border-t border-white/10 pt-3">
            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <label htmlFor="vision-cutoff">1€ Min Cutoff</label>
                <span className="font-mono tabular-nums">
                  {(config.vision.one_euro_min_cutoff ?? 1.2).toFixed(2)}
                </span>
              </div>
              <input
                id="vision-cutoff"
                type="range"
                min={0.2}
                max={4.0}
                step={0.1}
                value={config.vision.one_euro_min_cutoff ?? 1.2}
                onChange={(e) => void updateVision({ one_euro_min_cutoff: Number(e.target.value) })}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <label htmlFor="vision-beta">1€ Speed Beta</label>
                <span className="font-mono tabular-nums">
                  {(config.vision.one_euro_beta ?? 0.04).toFixed(2)}
                </span>
              </div>
              <input
                id="vision-beta"
                type="range"
                min={0}
                max={0.25}
                step={0.01}
                value={config.vision.one_euro_beta ?? 0.04}
                onChange={(e) => void updateVision({ one_euro_beta: Number(e.target.value) })}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <label htmlFor="vision-conf">Confidence</label>
                <span className="font-mono tabular-nums">
                  {config.vision.min_detection_confidence.toFixed(2)}
                </span>
              </div>
              <input
                id="vision-conf"
                type="range"
                min={0.2}
                max={0.95}
                step={0.05}
                value={config.vision.min_detection_confidence}
                onChange={(e) => void updateVision({ min_detection_confidence: Number(e.target.value) })}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 text-xs text-slate-300">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config.vision.invert_x)}
                  onChange={(e) => void updateVision({ invert_x: e.target.checked })}
                  className="accent-cyan-400"
                />
                Invert X
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config.vision.invert_y)}
                  onChange={(e) => void updateVision({ invert_y: e.target.checked })}
                  className="accent-cyan-400"
                />
                Invert Y
              </label>
            </div>
          </div>
        </section>

        <section className="xl:col-span-7 rounded-xl border border-white/10 bg-black/35 p-4 space-y-3 flex flex-col">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4" style={{ color: accentColor }} />
              <h3 className="text-sm font-semibold text-slate-100">
                Custom Gesture Command Matrix ({rules.length} Rules)
              </h3>
            </div>

            <button
              type="button"
              onClick={() => void addCustomRule()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accentColor }}
            >
              <Plus className="w-3.5 h-3.5" />
              Add Custom Gesture Rule
            </button>
          </div>

          <div className="space-y-2.5 overflow-y-auto max-h-[520px] pr-1">
            {rules.map((rule) => (
              <div
                key={rule.id}
                className={`rounded-lg border p-3 space-y-2.5 transition-colors ${
                  rule.enabled
                    ? "border-white/15 bg-black/45"
                    : "border-white/5 bg-black/20 opacity-60"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Enable ${rule.label}`}
                      checked={rule.enabled}
                      onChange={(e) => void updateRule(rule.id, { enabled: e.target.checked })}
                      className="accent-cyan-400"
                    />
                    <input
                      type="text"
                      value={rule.label}
                      aria-label={`Rule name for ${rule.gesture}`}
                      onChange={(e) => void updateRule(rule.id, { label: e.target.value })}
                      className="bg-transparent border-b border-transparent focus:border-cyan-400 text-xs font-semibold text-slate-100 focus:outline-none px-1 py-0.5"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label={`Handedness for ${rule.label}`}
                      value={rule.handedness}
                      onChange={(e) =>
                        void updateRule(rule.id, {
                          handedness: e.target.value as CustomGestureRule["handedness"],
                        })
                      }
                      className="bg-black/60 border border-white/15 rounded px-2 py-1 text-[11px] text-slate-200"
                    >
                      <option value="any">Any Hand</option>
                      <option value="left">Left Hand</option>
                      <option value="right">Right Hand</option>
                    </select>

                    <button
                      type="button"
                      onClick={() => void removeRule(rule.id)}
                      aria-label={`Delete rule ${rule.label}`}
                      className="p-1 text-slate-500 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                  <div className="sm:col-span-4">
                    <select
                      aria-label={`Gesture trigger for ${rule.label}`}
                      value={rule.gesture}
                      onChange={(e) =>
                        void updateRule(rule.id, { gesture: e.target.value as GestureTriggerId })
                      }
                      className="w-full bg-black/60 border border-white/15 rounded px-2 py-1.5 text-xs font-mono text-slate-200"
                    >
                      {GESTURE_TRIGGERS.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <select
                      aria-label={`Bound action for ${rule.label}`}
                      value={rule.action}
                      onChange={(e) => {
                        const found = ACTION_OPTIONS.find((a) => a.value === e.target.value);
                        void updateRule(rule.id, {
                          action: e.target.value,
                          category: found?.category || "system",
                        });
                      }}
                      className="w-full bg-black/60 border border-white/15 rounded px-2 py-1.5 text-xs text-slate-100"
                    >
                      {ACTION_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3 flex items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
                    <span>CD {rule.cooldown_ms}ms</span>
                    <input
                      type="range"
                      aria-label={`Cooldown for ${rule.label}`}
                      min={100}
                      max={2500}
                      step={50}
                      value={rule.cooldown_ms}
                      onChange={(e) => void updateRule(rule.id, { cooldown_ms: Number(e.target.value) })}
                      className="w-16 accent-cyan-400"
                    />
                  </div>
                </div>

                {rule.category === "macro" && (
                  <div className="flex items-center gap-2 pt-1">
                    <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <input
                      type="text"
                      value={rule.macro_prompt || ""}
                      onChange={(e) => void updateRule(rule.id, { macro_prompt: e.target.value })}
                      placeholder="Custom JARVIS prompt triggered by this gesture..."
                      aria-label={`Macro prompt for ${rule.label}`}
                      className="flex-1 bg-black/60 border border-amber-500/30 rounded px-2.5 py-1 text-xs text-amber-100 placeholder:text-slate-500"
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
