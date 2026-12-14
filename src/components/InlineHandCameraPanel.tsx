import { useEffect, useRef, useState } from "react";
import { Hand, X } from "lucide-react";
import {
  GestureTemporalEngine,
  OneEuroFilter,
  RealtimeWebcamHandTracker,
  buildSyntheticHandLandmarks,
  drawHandSkeletonOverlay,
  findMatchingCustomRule,
  type HandTrackingFrame,
} from "../lib/handTracking";
import type { CustomGestureRule, GestureTriggerId, JarvisConfig } from "../types/jarvis";

interface InlineHandCameraPanelProps {
  config: JarvisConfig;
  accentColor: string;
  onHandFrame: (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => void;
  onClose: () => void;
}

const CONTINUOUS_ACTIONS = new Set([
  "cursor_move",
  "hologram_rotate",
  "hologram_zoom",
  "hologram_explode",
]);

export function InlineHandCameraPanel({
  config,
  accentColor,
  onHandFrame,
  onClose,
}: InlineHandCameraPanelProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [sourceMode, setSourceMode] = useState<"webcam" | "virtual">("virtual");
  const [engineBadge, setEngineBadge] = useState<"MEDIAPIPE" | "OPTICAL" | "VIRTUAL">("VIRTUAL");
  const [gestureLabel, setGestureLabel] = useState("Ready (Move hand in frame)");
  const [virtualGesture, setVirtualGesture] = useState<GestureTriggerId>("two_hand_spread");
  const [pos, setPos] = useState({ x: 0.5, y: 0.5 });
  const [localInvertX, setLocalInvertX] = useState(Boolean(config.vision.invert_x));
  const [camStatusNote, setCamStatusNote] = useState<string>("");
  const [camAttempt, setCamAttempt] = useState(0);

  const filterX = useRef(
    new OneEuroFilter(
      Math.max(1.6, config.vision.one_euro_min_cutoff ?? 1.6),
      Math.max(0.1, config.vision.one_euro_beta ?? 0.1)
    )
  );
  const filterY = useRef(
    new OneEuroFilter(
      Math.max(1.6, config.vision.one_euro_min_cutoff ?? 1.6),
      Math.max(0.1, config.vision.one_euro_beta ?? 0.1)
    )
  );
  const onHandFrameRef = useRef(onHandFrame);
  onHandFrameRef.current = onHandFrame;
  const posRef = useRef(pos);
  posRef.current = pos;
  const configRef = useRef(config);
  configRef.current = config;
  const localInvertXRef = useRef(localInvertX);
  localInvertXRef.current = localInvertX;
  const accentColorRef = useRef(accentColor);
  accentColorRef.current = accentColor;
  const lastCooldownRef = useRef<Record<string, number>>({});
  const virtualTemporalRef = useRef(new GestureTemporalEngine());

  useEffect(() => {
    setLocalInvertX(Boolean(config.vision.invert_x));
  }, [config.vision.invert_x]);

  useEffect(() => {
    const mc = Math.max(1.6, config.vision.one_euro_min_cutoff ?? 1.6);
    const beta = Math.max(0.1, config.vision.one_euro_beta ?? 0.1);
    filterX.current.configure(mc, beta);
    filterY.current.configure(mc, beta);
  }, [config.vision.one_euro_min_cutoff, config.vision.one_euro_beta]);

  const dispatchWithCooldown = (frame: HandTrackingFrame) => {
    if (!frame.detected) {
      setGestureLabel("Show hand in frame");
      onHandFrameRef.current(frame, null);
      return;
    }

    const rules = configRef.current.vision.custom_gestures || [];
    const matched = findMatchingCustomRule(rules, frame);
    let activeRule: CustomGestureRule | null = matched;

    if (matched && !CONTINUOUS_ACTIONS.has(matched.action)) {
      const now = Date.now();
      const prev = lastCooldownRef.current[matched.id] || 0;
      if (now - prev >= matched.cooldown_ms) {
        lastCooldownRef.current[matched.id] = now;
      } else {
        activeRule = null;
      }
    }

    setGestureLabel(
      matched ? `${frame.gesture} -> ${matched.action}` : `${frame.gesture} (${Math.round(frame.spreadFactor * 100)}%)`
    );
    onHandFrameRef.current(frame, activeRule);
  };

  const emitVirtualFrame = (gesture: GestureTriggerId, cx: number, cy: number, spread = 0.65) => {
    const t = performance.now() / 1000;
    const smoothX = Math.max(0, Math.min(1, filterX.current.filter(cx, t)));
    const smoothY = Math.max(0, Math.min(1, filterY.current.filter(cy, t)));
    const pinchDistance = gesture === "pinch" ? 0.18 : 0.72;
    const resolvedGesture = virtualTemporalRef.current.update(
      gesture,
      pinchDistance,
      smoothX,
      smoothY,
      performance.now()
    );
    const effectiveGesture = resolvedGesture === "none" ? gesture : resolvedGesture;
    const frame: HandTrackingFrame = {
      detected: true,
      engine: "virtual_pad",
      gesture: effectiveGesture,
      confidence: 0.96,
      handedness: "right",
      cursorX: smoothX,
      cursorY: smoothY,
      spreadFactor: spread,
      pinchDistance,
      landmarks: buildSyntheticHandLandmarks(effectiveGesture, smoothX, smoothY, spread),
    };
    dispatchWithCooldown(frame);
  };

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | null = null;
    let rafId = 0;
    let lastEmitAt = 0;
    let webcamReady = false;
    const tracker = new RealtimeWebcamHandTracker();

    setCamStatusNote("Connecting camera...");
    void tracker
      .init(configRef.current.vision.min_detection_confidence ?? 0.55)
      .then((mode) => {
        if (!cancelled && webcamReady) {
          setEngineBadge(mode === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");
        }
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
      .then(async (s) => {
        if (cancelled) {
          s.getTracks().forEach((tr) => tr.stop());
          return;
        }
        webcamReady = true;
        stream = s;
        setCamStatusNote("");
        setSourceMode("webcam");
        setEngineBadge(tracker.getEngineMode() === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");

        const videoEl = videoRef.current;
        if (videoEl) {
          videoEl.srcObject = s;
          try {
            await videoEl.play();
          } catch {
            // Safari/WebKit may require play once metadata loads
          }
        }

        const loop = () => {
          if (cancelled) return;
          const v = videoRef.current;
          const c = canvasRef.current;
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const frame = tracker.processVideoFrame(
              v,
              c,
              {
                minDetectionConfidence: configRef.current.vision.min_detection_confidence ?? 0.55,
                invertX: localInvertXRef.current,
                invertY: Boolean(configRef.current.vision.invert_y),
                oneEuroMinCutoff: configRef.current.vision.one_euro_min_cutoff ?? 1.6,
                oneEuroBeta: configRef.current.vision.one_euro_beta ?? 0.1,
              },
              accentColorRef.current
            );

            if (frame) {
              setEngineBadge(frame.engine === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");
              const now = performance.now();
              if (now - lastEmitAt >= 28) {
                lastEmitAt = now;
                if (frame.detected) {
                  const nextPos = { x: frame.cursorX, y: frame.cursorY };
                  posRef.current = nextPos;
                  setPos(nextPos);
                }
                dispatchWithCooldown(frame);
              }
            }
          }
          rafId = requestAnimationFrame(loop);
        };
        rafId = requestAnimationFrame(loop);
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "Camera unavailable";
          setCamStatusNote(/Permission|NotAllowed|denied/i.test(msg) ? "Camera blocked — Virtual Pad active" : "No webcam — Virtual Pad active");
          setSourceMode("virtual");
          setEngineBadge("VIRTUAL");
        }
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      tracker.dispose();
    };
  }, [camAttempt]);

  // Draw live virtual hand skeleton ONLY when webcam is off/unavailable
  useEffect(() => {
    if (sourceMode !== "virtual") return;
    const c = canvasRef.current;
    if (!c) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;

    ctx.clearRect(0, 0, c.width, c.height);
    ctx.fillStyle = "rgba(4, 15, 25, 0.94)";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = `${accentColor}24`;
    ctx.lineWidth = 1;
    for (let x = 0; x < c.width; x += 24) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, c.height);
      ctx.stroke();
    }
    for (let y = 0; y < c.height; y += 24) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(c.width, y);
      ctx.stroke();
    }
    const lm = buildSyntheticHandLandmarks(virtualGesture, pos.x, pos.y, 0.65);
    drawHandSkeletonOverlay(ctx, c.width, c.height, lm, accentColor, virtualGesture);
  }, [sourceMode, virtualGesture, pos, accentColor]);

  return (
    <div
      data-testid="inline-hand-camera-panel"
      className="absolute bottom-4 left-4 z-[610] w-[264px] rounded-xl border overflow-hidden shadow-2xl"
      style={{ backgroundColor: "rgba(3, 12, 22, 0.92)", borderColor: accentColor }}
    >
      <div
        className="flex items-center justify-between px-3 py-1.5 border-b text-[11px] font-mono"
        style={{ borderColor: `${accentColor}44` }}
      >
        <span className="flex items-center gap-1.5 font-semibold" style={{ color: accentColor }}>
          <Hand className="w-3.5 h-3.5" />
          HAND TRACKING
        </span>
        <button
          type="button"
          onClick={onClose}
          data-testid="close-inline-camera-btn"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-white/15 text-[10px] text-slate-300 hover:text-white"
        >
          <X className="w-3 h-3" />
          CLOSE
        </button>
      </div>

      <div className="relative p-2 space-y-2">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="absolute w-px h-px opacity-0 pointer-events-none"
        />
        <canvas
          ref={canvasRef}
          width={248}
          height={148}
          onPointerMove={(e) => {
            if (sourceMode !== "virtual") return;
            const rect = e.currentTarget.getBoundingClientRect();
            const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
            const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
            setPos({ x: nx, y: ny });
            emitVirtualFrame(virtualGesture, nx, ny, virtualGesture === "two_hand_spread" ? 0.72 : 0.45);
          }}
          onClick={(e) => {
            if (sourceMode !== "virtual") return;
            const rect = e.currentTarget.getBoundingClientRect();
            const nx = Math.max(0.02, Math.min(0.98, (e.clientX - rect.left) / rect.width));
            const ny = Math.max(0.02, Math.min(0.98, (e.clientY - rect.top) / rect.height));
            setPos({ x: nx, y: ny });
            emitVirtualFrame("pinch", nx, ny, 0.3);
          }}
          className="w-full rounded border border-white/10 cursor-crosshair"
        />

        {sourceMode === "virtual" && (
          <div className="flex flex-wrap gap-1">
            {(
              [
                { g: "index_point", label: "Cursor" },
                { g: "pinch", label: "Click/Pinch" },
                { g: "two_hand_spread", label: "Separate" },
                { g: "open_palm", label: "Reset" },
                { g: "fist", label: "Collapse" },
              ] as Array<{ g: GestureTriggerId; label: string }>
            ).map((b) => (
              <button
                key={b.g}
                type="button"
                onClick={() => {
                  setVirtualGesture(b.g);
                  emitVirtualFrame(b.g, pos.x, pos.y, b.g === "two_hand_spread" ? 0.8 : 0.35);
                }}
                className="px-2 py-0.5 rounded border text-[10px] font-mono"
                style={{
                  borderColor: virtualGesture === b.g ? accentColor : "rgba(255,255,255,0.14)",
                  backgroundColor: virtualGesture === b.g ? `${accentColor}22` : "transparent",
                  color: virtualGesture === b.g ? accentColor : "#CBD5E1",
                }}
              >
                {b.label}
              </button>
            ))}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[10px] font-mono text-slate-400">
          <span className="truncate">{camStatusNote || gestureLabel}</span>
          <div className="flex items-center gap-1.5 shrink-0">
            {sourceMode === "virtual" && (
              <button
                type="button"
                onClick={() => setCamAttempt((n) => n + 1)}
                className="px-1.5 py-0.5 rounded border border-white/20 text-[9px] text-slate-200 hover:text-white"
                title="Retry webcam permission"
              >
                Retry Cam
              </button>
            )}
            {sourceMode === "webcam" && (
              <button
                type="button"
                onClick={() => setLocalInvertX((v) => !v)}
                className="px-1.5 py-0.5 rounded border text-[9px]"
                style={{
                  borderColor: localInvertX ? accentColor : "rgba(255,255,255,0.18)",
                  color: localInvertX ? accentColor : "#94A3B8",
                }}
                title="Flip camera horizontal axis"
              >
                Flip X
              </button>
            )}
            <span style={{ color: accentColor }}>{engineBadge}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
