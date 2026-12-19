import { useEffect, useRef, useState } from "react";
import { Activity, Hand, X } from "lucide-react";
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
import type { CustomGestureRule, GestureTriggerId, JarvisConfig } from "../types/jarvis";

interface InlineHandCameraPanelProps {
  config: JarvisConfig;
  accentColor: string;
  onHandFrame: (frame: HandTrackingFrame, matchedRule: CustomGestureRule | null) => void;
  onUpdateConfig?: (patch: Partial<JarvisConfig>) => Promise<void>;
  onClose: () => void;
  paused?: boolean;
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
  onUpdateConfig,
  onClose,
  paused = false,
}: InlineHandCameraPanelProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const statusTextRef = useRef<HTMLSpanElement>(null);
  const trackerRef = useRef<RealtimeWebcamHandTracker | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const lastLabelPushAtRef = useRef(0);
  const [sourceMode, setSourceMode] = useState<"webcam" | "virtual">("virtual");
  const [trackingMode, setTrackingMode] = useState<VisionTrackingMode>(
    config.vision.tracking_mode === "full_body" ? "full_body" : "hands"
  );
  const [engineBadge, setEngineBadge] = useState<"MEDIAPIPE" | "OPTICAL" | "VIRTUAL">("VIRTUAL");
  const [gestureLabel, setGestureLabel] = useState("Ready (Move in frame)");
  const [virtualGesture, setVirtualGesture] = useState<GestureTriggerId>("two_hand_spread");
  const [pos, setPos] = useState({ x: 0.5, y: 0.5 });
  const [localInvertX, setLocalInvertX] = useState(Boolean(config.vision.invert_x));
  const [camStatusNote, setCamStatusNote] = useState<string>("");
  const [camAttempt, setCamAttempt] = useState(0);
  const dpr = typeof window !== "undefined" ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1;
  const canvasW = Math.round(252 * dpr);
  const canvasH = Math.round(148 * dpr);

  const filterX = useRef(
    new OneEuroFilter(
      Math.max(2.4, config.vision.one_euro_min_cutoff ?? 3.0),
      Math.max(0.28, config.vision.one_euro_beta ?? 0.42)
    )
  );
  const filterY = useRef(
    new OneEuroFilter(
      Math.max(2.4, config.vision.one_euro_min_cutoff ?? 3.0),
      Math.max(0.28, config.vision.one_euro_beta ?? 0.42)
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
  const trackingModeRef = useRef<VisionTrackingMode>(trackingMode);
  trackingModeRef.current = trackingMode;
  const accentColorRef = useRef(accentColor);
  accentColorRef.current = accentColor;
  const engineBadgeRef = useRef(engineBadge);
  engineBadgeRef.current = engineBadge;
  const gestureLabelRef = useRef(gestureLabel);
  gestureLabelRef.current = gestureLabel;
  const lastCooldownRef = useRef<Record<string, number>>({});
  const virtualTemporalRef = useRef(new GestureTemporalEngine());
  const trackerCleanupRef = useRef<(() => void) | null>(null);

  const sourceModeRef = useRef(sourceMode);
  sourceModeRef.current = sourceMode;

  useEffect(() => {
    setLocalInvertX(Boolean(config.vision.invert_x));
  }, [config.vision.invert_x]);

  useEffect(() => {
    const nextMode: VisionTrackingMode =
      config.vision.tracking_mode === "full_body" ? "full_body" : "hands";
    setTrackingMode(nextMode);
    trackingModeRef.current = nextMode;
    if (trackerRef.current) {
      void trackerRef.current.setTrackingMode(nextMode).then((m) => {
        if (sourceModeRef.current === "webcam") {
          setEngineBadge(m === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");
        }
      });
    }
  }, [config.vision.tracking_mode]);

  useEffect(() => {
    const mc = Math.max(2.4, config.vision.one_euro_min_cutoff ?? 3.0);
    const beta = Math.max(0.28, config.vision.one_euro_beta ?? 0.42);
    filterX.current.configure(mc, beta);
    filterY.current.configure(mc, beta);
  }, [config.vision.one_euro_min_cutoff, config.vision.one_euro_beta]);

  const handleSwitchTrackingMode = (mode: VisionTrackingMode) => {
    setTrackingMode(mode);
    trackingModeRef.current = mode;
    if (trackerRef.current) {
      void trackerRef.current.setTrackingMode(mode).then((m) => {
        if (sourceMode === "webcam") {
          setEngineBadge(m === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");
        }
      });
    }
    if (onUpdateConfig) {
      void onUpdateConfig({
        vision: { ...configRef.current.vision, tracking_mode: mode },
      });
    }
  };

  const setSafeEngineBadge = (next: "MEDIAPIPE" | "OPTICAL" | "VIRTUAL") => {
    if (engineBadgeRef.current !== next) {
      engineBadgeRef.current = next;
      setEngineBadge(next);
    }
  };

  const setSafeGestureLabel = (next: string, forceState = false) => {
    if (gestureLabelRef.current === next) return;
    gestureLabelRef.current = next;
    // Update live telemetry directly via DOM node to avoid 30+ React re-renders/sec during tracking
    if (statusTextRef.current && sourceModeRef.current === "webcam") {
      statusTextRef.current.textContent = next;
    }
    const now = performance.now();
    if (forceState || sourceModeRef.current !== "webcam" || now - lastLabelPushAtRef.current >= 220) {
      lastLabelPushAtRef.current = now;
      setGestureLabel(next);
    }
  };

  const dispatchWithCooldown = (frame: HandTrackingFrame) => {
    if (!frame.detected) {
      setSafeGestureLabel(
        trackingModeRef.current === "full_body" ? "Show body in frame" : "Show hand in frame"
      );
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

    const detailSuffix =
      frame.details?.fingerCount !== undefined
        ? ` · ${frame.details.fingerCount}F ${frame.details.wristRollDeg ?? 0}°`
        : frame.details?.leftElbowDeg !== undefined
        ? ` · E${frame.details.leftElbowDeg}/${frame.details.rightElbowDeg}°`
        : "";
    setSafeGestureLabel(
      matched
        ? `${frame.gesture} -> ${matched.action}`
        : `${frame.gesture} (${Math.round(frame.spreadFactor * 100)}%${detailSuffix})`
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
    const mode = trackingModeRef.current;
    const frame: HandTrackingFrame = {
      detected: true,
      engine: "virtual_pad",
      trackingMode: mode,
      gesture: effectiveGesture,
      confidence: 0.96,
      handedness: mode === "full_body" ? "both" : "right",
      cursorX: smoothX,
      cursorY: smoothY,
      spreadFactor: spread,
      pinchDistance,
      landmarks:
        mode === "hands"
          ? buildSyntheticHandLandmarks(effectiveGesture, smoothX, smoothY, spread)
          : [],
      bodyLandmarks:
        mode === "full_body"
          ? buildSyntheticBodyLandmarks(effectiveGesture, smoothX, smoothY, spread)
          : undefined,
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
    trackerRef.current = tracker;

    setCamStatusNote("Connecting camera...");
    void tracker
      .init(configRef.current.vision.min_detection_confidence ?? 0.55, trackingModeRef.current)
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

        let timerId = 0;
        const onVisibilityChange = () => {
          if (!document.hidden) {
            tracker.resetForVisibilityResume();
            lastEmitAt = 0;
          }
        };
        document.addEventListener("visibilitychange", onVisibilityChange);

        const loop = () => {
          if (cancelled) return;
          if (document.hidden || pausedRef.current) {
            timerId = window.setTimeout(() => {
              if (!cancelled) rafId = requestAnimationFrame(loop);
            }, 140);
            return;
          }
          const v = videoRef.current;
          const c = canvasRef.current;
          const t0 = performance.now();
          if (v && c && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            const frame = tracker.processVideoFrame(
              v,
              c,
              {
                minDetectionConfidence: configRef.current.vision.min_detection_confidence ?? 0.5,
                invertX: localInvertXRef.current,
                invertY: Boolean(configRef.current.vision.invert_y),
                oneEuroMinCutoff: configRef.current.vision.one_euro_min_cutoff ?? 3.0,
                oneEuroBeta: configRef.current.vision.one_euro_beta ?? 0.42,
                trackingMode: trackingModeRef.current,
              },
              accentColorRef.current
            );

            if (frame) {
              setSafeEngineBadge(frame.engine === "mediapipe" ? "MEDIAPIPE" : "OPTICAL");
              const now = performance.now();
              if (now - lastEmitAt >= 18) {
                lastEmitAt = now;
                if (frame.detected) {
                  posRef.current = { x: frame.cursorX, y: frame.cursorY };
                }
                dispatchWithCooldown(frame);
              }
            }
          }
          const elapsed = performance.now() - t0;
          if (elapsed > 22) {
            // Yield cleanly to UI clicks (e.g. switching to Global Map) when WASM inference is heavy
            timerId = window.setTimeout(() => {
              if (!cancelled) rafId = requestAnimationFrame(loop);
            }, 16);
          } else {
            rafId = requestAnimationFrame(loop);
          }
        };
        rafId = requestAnimationFrame(loop);

        const prevCleanup = () => {
          document.removeEventListener("visibilitychange", onVisibilityChange);
          window.clearTimeout(timerId);
        };
        trackerCleanupRef.current = prevCleanup;
      })
      .catch((err) => {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "Camera unavailable";
          setCamStatusNote(/Permission|NotAllowed|denied/i.test(msg) ? "Cam blocked — Virtual Pad" : "No webcam — Virtual Pad");
          setSourceMode("virtual");
          setEngineBadge("VIRTUAL");
        }
      });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      trackerCleanupRef.current?.();
      trackerCleanupRef.current = null;
      stream?.getTracks().forEach((t) => t.stop());
      trackerRef.current = null;
      tracker.dispose();
    };
  }, [camAttempt]);

  // Draw live virtual skeleton ONLY when webcam is off/unavailable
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
    if (trackingMode === "full_body") {
      const bodyLm = buildSyntheticBodyLandmarks(virtualGesture, pos.x, pos.y, 0.65);
      drawBodySkeletonOverlay(ctx, c.width, c.height, bodyLm, accentColor, virtualGesture);
    } else {
      const lm = buildSyntheticHandLandmarks(virtualGesture, pos.x, pos.y, 0.65);
      drawHandSkeletonOverlay(ctx, c.width, c.height, lm, accentColor, virtualGesture);
    }
  }, [sourceMode, trackingMode, virtualGesture, pos, accentColor]);

  return (
    <div
      data-testid="inline-hand-camera-panel"
      className="absolute bottom-3 left-3 z-[610] w-[268px] rounded-xl border overflow-hidden shadow-2xl"
      style={{ backgroundColor: "rgba(3, 12, 22, 0.92)", borderColor: accentColor }}
    >
      <div
        className="flex items-center justify-between gap-2 px-3 py-1.5 border-b text-[11px] font-mono"
        style={{ borderColor: `${accentColor}44` }}
      >
        <span className="flex items-center gap-1.5 font-semibold truncate" style={{ color: accentColor }}>
          {trackingMode === "full_body" ? (
            <Activity className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Hand className="w-3.5 h-3.5 shrink-0" />
          )}
          {trackingMode === "full_body" ? "FULL BODY" : "HAND & DUAL-HAND"}
        </span>
        <button
          type="button"
          onClick={onClose}
          data-testid="close-inline-camera-btn"
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-white/15 text-[10px] text-slate-300 hover:text-white shrink-0"
        >
          <X className="w-3 h-3" />
          CLOSE
        </button>
      </div>

      {/* Mode Switcher: Hand & Dual-Hand vs Full Body */}
      <div className="px-2 pt-2 flex items-center gap-1">
        {(
          [
            { id: "hands", label: "Hand & Dual-Hand" },
            { id: "full_body", label: "Full Body" },
          ] as Array<{ id: VisionTrackingMode; label: string }>
        ).map((m) => (
          <button
            key={m.id}
            type="button"
            data-testid={`tracking-mode-${m.id}`}
            onClick={() => handleSwitchTrackingMode(m.id)}
            className="flex-1 py-1 rounded border text-[10px] font-mono font-semibold transition-colors"
            style={{
              borderColor: trackingMode === m.id ? accentColor : "rgba(255,255,255,0.14)",
              backgroundColor: trackingMode === m.id ? `${accentColor}22` : "rgba(255,255,255,0.03)",
              color: trackingMode === m.id ? accentColor : "#94A3B8",
            }}
          >
            {m.label}
          </button>
        ))}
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
          width={canvasW}
          height={canvasH}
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
                { g: "pinch", label: trackingMode === "full_body" ? "Select Arm" : "Click/Pinch" },
                { g: "two_hand_spread", label: "Separate" },
                { g: "open_palm", label: trackingMode === "full_body" ? "T-Pose" : "Reset" },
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
          <span ref={statusTextRef} className="truncate">{camStatusNote || gestureLabel}</span>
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
