import type { CustomGestureRule, GestureTriggerId } from "../types/jarvis";

export interface HandLandmarkPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  z: number;
}

export interface HandTrackingFrame {
  detected: boolean;
  engine: "mediapipe" | "optical_fallback" | "virtual_pad";
  handedness: "left" | "right" | "both";
  cursorX: number; // 0..1
  cursorY: number; // 0..1
  pinchDistance: number; // 0..1
  spreadFactor: number; // 0..1 (0 = fist, 1 = wide open spread)
  gesture: GestureTriggerId | "none";
  confidence: number;
  landmarks: HandLandmarkPoint[];
  secondHandLandmarks?: HandLandmarkPoint[];
}

/**
 * Adaptive 1€ (One-Euro) Low-Pass Filter for jitter-free hand tracking at high responsiveness.
 * Inspired by Casiez et al. / 3846masa/one-euro-filter.js.
 */
export class OneEuroFilter {
  private minCutoff: number;
  private beta: number;
  private dCutoff: number;
  private prevRaw: number | null = null;
  private prevFiltered: number | null = null;
  private prevDeriv = 0;
  private prevTimeSec: number | null = null;

  constructor(minCutoff = 1.2, beta = 0.04, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  configure(minCutoff: number, beta: number) {
    this.minCutoff = Math.max(0.1, minCutoff);
    this.beta = Math.max(0, beta);
  }

  reset() {
    this.prevRaw = null;
    this.prevFiltered = null;
    this.prevDeriv = 0;
    this.prevTimeSec = null;
  }

  private alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(0.01, cutoff));
    return 1 / (1 + tau / Math.max(1e-4, dt));
  }

  filter(value: number, timestampSec: number): number {
    if (this.prevRaw === null || this.prevFiltered === null || this.prevTimeSec === null) {
      this.prevRaw = value;
      this.prevFiltered = value;
      this.prevTimeSec = timestampSec;
      return value;
    }

    const dt = Math.max(1 / 240, timestampSec - this.prevTimeSec);
    this.prevTimeSec = timestampSec;

    const rawDeriv = (value - this.prevRaw) / dt;
    this.prevRaw = value;

    const aDeriv = this.alpha(this.dCutoff, dt);
    const edDeriv = aDeriv * rawDeriv + (1 - aDeriv) * this.prevDeriv;
    this.prevDeriv = edDeriv;

    const cutoff = this.minCutoff + this.beta * Math.abs(edDeriv);
    const a = this.alpha(cutoff, dt);
    const filtered = a * value + (1 - a) * this.prevFiltered;
    this.prevFiltered = filtered;
    return filtered;
  }
}

export const HAND_SKELETON_CONNECTIONS: Array<[number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export const PINCH_ON = 0.28;
export const PINCH_OFF = 0.42;
export const PINCH_LET_GO_MS = 70;
export const LOST_KEEP_MS = 400;
export const AIM_DEFAULT = { x: 0.42, y: 0.62 };

export interface AimOffsetsMap {
  left: { x: number; y: number };
  right: { x: number; y: number };
}

export function createDefaultAimOffsets(): AimOffsetsMap {
  return {
    left: { ...AIM_DEFAULT },
    right: { ...AIM_DEFAULT },
  };
}

function dist2D(a: HandLandmarkPoint, b: HandLandmarkPoint): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function computeHandBasis(landmarks: HandLandmarkPoint[]) {
  const wrist = landmarks[0];
  const indexMcp = landmarks[5];
  const middleMcp = landmarks[9];
  const pinkyMcp = landmarks[17];

  const palmLength = Math.max(0.06, dist2D(wrist, middleMcp));
  const palmSpan = Math.max(0.045, dist2D(indexMcp, pinkyMcp));

  const upX = (middleMcp.x - wrist.x) / palmLength;
  const upY = (middleMcp.y - wrist.y) / palmLength;

  // Perpendicular across palm; orient consistently from indexMcp toward pinkyMcp
  let rightX = -upY;
  let rightY = upX;
  const spanDx = pinkyMcp.x - indexMcp.x;
  const spanDy = pinkyMcp.y - indexMcp.y;
  if (rightX * spanDx + rightY * spanDy < 0) {
    rightX = -rightX;
    rightY = -rightY;
  }

  return { wrist, indexMcp, middleMcp, pinkyMcp, palmLength, palmSpan, upX, upY, rightX, rightY };
}

/**
 * Bone-frame aim point (ported from RustamovAkrom/JARVIS _hands.py aim_point).
 * Anchors the spatial cursor to the rigid palm metacarpal bone frame so curling
 * fingers during pinch/click NEVER yanks the cursor off target.
 */
export function computeHandAimPoint(
  landmarks: HandLandmarkPoint[],
  side: "left" | "right" = "right",
  aimOffsets?: AimOffsetsMap
): { x: number; y: number } {
  if (landmarks.length < 21) return { x: 0.5, y: 0.5 };
  const basis = computeHandBasis(landmarks);
  const off = aimOffsets?.[side] || AIM_DEFAULT;
  const x =
    basis.wrist.x +
    basis.rightX * ((off.x - 0.5) * basis.palmSpan) +
    basis.upX * (off.y * basis.palmLength);
  const y =
    basis.wrist.y +
    basis.rightY * ((off.x - 0.5) * basis.palmSpan) +
    basis.upY * (off.y * basis.palmLength);
  return {
    x: Math.max(0.01, Math.min(0.99, x)),
    y: Math.max(0.01, Math.min(0.99, y)),
  };
}

/**
 * Online bone-frame offset calibration (ported from _hands.py learn_aim).
 * Gently adapts per-hand offset when pointing steadily without drifting off the palm.
 */
export function learnAimOffset(
  landmarks: HandLandmarkPoint[],
  side: "left" | "right",
  aimOffsets: AimOffsetsMap,
  targetPoint?: HandLandmarkPoint,
  alpha = 0.06
): { x: number; y: number } {
  if (landmarks.length < 21) return aimOffsets[side];
  const basis = computeHandBasis(landmarks);
  const tgt = targetPoint || landmarks[8];
  const dx = tgt.x - basis.wrist.x;
  const dy = tgt.y - basis.wrist.y;
  const projRight = (dx * basis.rightX + dy * basis.rightY) / basis.palmSpan + 0.5;
  const projUp = (dx * basis.upX + dy * basis.upY) / basis.palmLength;

  const clampedX = Math.max(0.18, Math.min(0.82, projRight));
  const clampedY = Math.max(0.42, Math.min(1.02, projUp));
  const cur = aimOffsets[side] || AIM_DEFAULT;
  const next = {
    x: cur.x * (1 - alpha) + clampedX * alpha,
    y: cur.y * (1 - alpha) + clampedY * alpha,
  };
  aimOffsets[side] = next;
  return next;
}

export interface ClassifyOptions {
  wasPinching?: boolean;
  speedNorm?: number;
}

export function classifyLandmarksGesture(
  landmarks: HandLandmarkPoint[],
  secondHand?: HandLandmarkPoint[],
  velocityX = 0,
  velocityY = 0,
  opts: ClassifyOptions = {}
): { gesture: GestureTriggerId | "none"; pinchDistance: number; spreadFactor: number } {
  if (landmarks.length < 21) {
    return { gesture: "none", pinchDistance: 1, spreadFactor: 0.5 };
  }

  const wrist = landmarks[0];
  const thumbTip = landmarks[4];
  const indexMcp = landmarks[5];
  const indexPip = landmarks[6];
  const indexTip = landmarks[8];
  const middleMcp = landmarks[9];
  const middlePip = landmarks[10];
  const middleTip = landmarks[12];
  const ringPip = landmarks[14];
  const ringTip = landmarks[16];
  const pinkyPip = landmarks[18];
  const pinkyTip = landmarks[20];

  const palmScale = Math.max(0.06, dist2D(wrist, middleMcp));
  const pinchDist = dist2D(thumbTip, indexTip) / palmScale;
  const twoFingerPinch = dist2D(thumbTip, middleTip) / palmScale;

  const avgTipWrist =
    (dist2D(indexTip, wrist) +
      dist2D(middleTip, wrist) +
      dist2D(ringTip, wrist) +
      dist2D(pinkyTip, wrist)) /
    (4 * palmScale);

  const spreadFactor = Math.max(0, Math.min(1, (avgTipWrist - 0.85) / 1.15));

  if (secondHand && secondHand.length >= 21) {
    const handsApart = dist2D(landmarks[9], secondHand[9]);
    const twoSpread = Math.max(0, Math.min(1, (handsApart - 0.14) / 0.55));
    return {
      gesture: "two_hand_spread",
      pinchDistance: pinchDist,
      spreadFactor: twoSpread,
    };
  }

  // Bone-extension check: tip clearly farther from wrist than its PIP joint (+0.18 * palmScale)
  const isFingerExtended = (pip: HandLandmarkPoint, tip: HandLandmarkPoint, minRatio: number) =>
    dist2D(tip, wrist) > dist2D(pip, wrist) + 0.16 * palmScale &&
    dist2D(tip, wrist) / palmScale > minRatio;

  const indexExt = isFingerExtended(indexPip, indexTip, 1.38);
  const middleExt = isFingerExtended(middlePip, middleTip, 1.38);
  const ringExt = isFingerExtended(ringPip, ringTip, 1.32);
  const pinkyExt = isFingerExtended(pinkyPip, pinkyTip, 1.24);

  // Hysteresis pinch + ghost-pinch velocity suppression (fast sweeping hand must NOT trigger false click)
  const speed = opts.speedNorm ?? Math.hypot(velocityX, velocityY);
  const pinchThreshold = opts.wasPinching ? PINCH_OFF : PINCH_ON;
  const fastSweep = !opts.wasPinching && speed > 0.045;

  if (!fastSweep && pinchDist < pinchThreshold) {
    return { gesture: "pinch", pinchDistance: pinchDist, spreadFactor };
  }
  if (!fastSweep && twoFingerPinch < (opts.wasPinching ? PINCH_OFF + 0.03 : PINCH_ON + 0.05) && !indexExt) {
    return { gesture: "two_finger_pinch", pinchDistance: twoFingerPinch, spreadFactor };
  }

  const thumbUp =
    thumbTip.y < indexMcp.y - 0.05 &&
    dist2D(thumbTip, wrist) > palmScale * 1.15 &&
    !middleExt &&
    !ringExt &&
    !pinkyExt;

  if (thumbUp) {
    return { gesture: "thumbs_up", pinchDistance: pinchDist, spreadFactor };
  }
  if (!indexExt && !middleExt && !ringExt && !pinkyExt) {
    return { gesture: "fist", pinchDistance: pinchDist, spreadFactor: 0 };
  }
  if (indexExt && !middleExt && !ringExt && !pinkyExt) {
    return { gesture: "index_point", pinchDistance: pinchDist, spreadFactor };
  }
  if (indexExt && middleExt && !ringExt && !pinkyExt) {
    return { gesture: "victory_peace", pinchDistance: pinchDist, spreadFactor };
  }
  if (spreadFactor > 0.78 && indexExt && middleExt && ringExt && pinkyExt) {
    return { gesture: "two_hand_spread", pinchDistance: pinchDist, spreadFactor };
  }
  if (indexExt && middleExt && ringExt && pinkyExt) {
    return { gesture: "open_palm", pinchDistance: pinchDist, spreadFactor };
  }

  return { gesture: "index_point", pinchDistance: pinchDist, spreadFactor };
}

/**
 * Temporal gesture engine (ported from RustamovAkrom/JARVIS gesture_control.py):
 * - Detects deliberate 0.35s directional swipes (>= 0.22 normalized straight-line travel)
 * - Debounces pinch release using PINCH_LET_GO_MS (70ms) so micro-dropouts don't double-click
 * - Requires brief pose hold (~120ms) for static command poses before triggering
 */
export class GestureTemporalEngine {
  private trail: Array<{ x: number; y: number; t: number }> = [];
  private pinchDown = false;
  private pinchReleaseAt = 0;
  private holdPose: GestureTriggerId | "none" = "none";
  private holdStartedAt = 0;
  private lastSwipeAt = 0;

  static readonly SWIPE_WINDOW_MS = 350;
  static readonly SWIPE_MIN_TRAVEL = 0.22;
  static readonly SWIPE_MIN_STRAIGHTNESS = 0.65;
  static readonly SWIPE_COOLDOWN_MS = 550;
  static readonly STATIC_HOLD_MS = 110;

  reset() {
    this.trail = [];
    this.pinchDown = false;
    this.pinchReleaseAt = 0;
    this.holdPose = "none";
    this.holdStartedAt = 0;
  }

  isPinching(): boolean {
    return this.pinchDown;
  }

  update(
    rawGesture: GestureTriggerId | "none",
    pinchDistance: number,
    cx: number,
    cy: number,
    nowMs = performance.now()
  ): GestureTriggerId | "none" {
    // 1. Update pinch hysteresis + release debounce
    if (rawGesture === "pinch" || (this.pinchDown && pinchDistance < PINCH_OFF)) {
      this.pinchDown = true;
      this.pinchReleaseAt = 0;
    } else if (this.pinchDown) {
      if (this.pinchReleaseAt === 0) {
        this.pinchReleaseAt = nowMs;
      }
      if (nowMs - this.pinchReleaseAt < PINCH_LET_GO_MS) {
        return "pinch";
      }
      this.pinchDown = false;
      this.pinchReleaseAt = 0;
    }

    // 2. Track 0.35s trail for crisp swipes (only while hand is open/pointing, not mid-pinch)
    this.trail.push({ x: cx, y: cy, t: nowMs });
    while (this.trail.length > 0 && nowMs - this.trail[0].t > GestureTemporalEngine.SWIPE_WINDOW_MS) {
      this.trail.shift();
    }

    if (
      !this.pinchDown &&
      this.trail.length >= 4 &&
      nowMs - this.lastSwipeAt >= GestureTemporalEngine.SWIPE_COOLDOWN_MS
    ) {
      const start = this.trail[0];
      const dx = cx - start.x;
      const dy = cy - start.y;
      const netDist = Math.hypot(dx, dy);
      if (netDist >= GestureTemporalEngine.SWIPE_MIN_TRAVEL) {
        let pathLen = 0;
        for (let i = 1; i < this.trail.length; i++) {
          pathLen += Math.hypot(this.trail[i].x - this.trail[i - 1].x, this.trail[i].y - this.trail[i - 1].y);
        }
        const straightness = pathLen > 0 ? netDist / pathLen : 0;
        if (straightness >= GestureTemporalEngine.SWIPE_MIN_STRAIGHTNESS) {
          this.lastSwipeAt = nowMs;
          this.trail = [{ x: cx, y: cy, t: nowMs }];
          if (Math.abs(dx) >= Math.abs(dy)) {
            return dx > 0 ? "swipe_right" : "swipe_left";
          }
          return dy > 0 ? "swipe_down" : "swipe_up";
        }
      }
    }

    // 3. Continuous cursor / spread / pinch poses pass immediately; discrete poses stabilize briefly
    if (
      rawGesture === "index_point" ||
      rawGesture === "pinch" ||
      rawGesture === "two_finger_pinch" ||
      rawGesture === "two_hand_spread" ||
      rawGesture === "none"
    ) {
      this.holdPose = rawGesture;
      this.holdStartedAt = nowMs;
      return rawGesture;
    }

    if (rawGesture !== this.holdPose) {
      this.holdPose = rawGesture;
      this.holdStartedAt = nowMs;
      return "index_point";
    }

    if (nowMs - this.holdStartedAt >= GestureTemporalEngine.STATIC_HOLD_MS) {
      return rawGesture;
    }
    return "index_point";
  }
}

export function buildSyntheticHandLandmarks(
  gesture: GestureTriggerId,
  cx = 0.5,
  cy = 0.55,
  spread = 0.65
): HandLandmarkPoint[] {
  const s = 0.14 + spread * 0.08;
  const wrist: HandLandmarkPoint = { x: cx, y: cy + s * 0.8, z: 0 };

  const fingerOpen = (idx: number): number => {
    if (gesture === "fist") return 0.25;
    if (gesture === "index_point") return idx === 1 ? 1 : 0.28;
    if (gesture === "victory_peace") return idx === 1 || idx === 2 ? 1 : 0.28;
    if (gesture === "thumbs_up") return idx === 0 ? 1.15 : 0.24;
    if (gesture === "pinch") return idx <= 1 ? 0.52 : 0.9;
    return 0.85 + spread * 0.35;
  };

  const pts: HandLandmarkPoint[] = [wrist];
  const baseAngles = [-0.85, -0.35, 0, 0.32, 0.68];

  for (let f = 0; f < 5; f++) {
    const ext = fingerOpen(f);
    const angle = baseAngles[f];
    for (let j = 1; j <= 4; j++) {
      const len = (j / 4) * s * (f === 0 ? 0.8 : 1.15) * (j === 1 ? 0.75 : ext);
      let x = cx + Math.sin(angle) * len * (1 + spread * 0.35);
      let y = wrist.y - Math.cos(angle) * len;
      if (gesture === "pinch" && (f === 0 || f === 1) && j >= 3) {
        x = cx - 0.015;
        y = cy - 0.03;
      }
      pts.push({ x: Math.max(0.05, Math.min(0.95, x)), y: Math.max(0.05, Math.min(0.95, y)), z: 0 });
    }
  }
  return pts;
}

export function drawHandSkeletonOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: HandLandmarkPoint[],
  accentColor = "#00E5FF",
  label?: string
) {
  if (!landmarks.length) return;
  ctx.save();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2;
  ctx.shadowColor = accentColor;
  ctx.shadowBlur = 8;

  for (const [a, b] of HAND_SKELETON_CONNECTIONS) {
    const pa = landmarks[a];
    const pb = landmarks[b];
    if (!pa || !pb) continue;
    ctx.beginPath();
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
    ctx.stroke();
  }

  for (let i = 0; i < landmarks.length; i++) {
    const p = landmarks[i];
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    ctx.fillStyle = isTip ? "#F59E0B" : "#E0F2FE";
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, isTip ? 4.5 : 3, 0, Math.PI * 2);
    ctx.fill();
  }

  if (label && landmarks[0]) {
    ctx.shadowBlur = 0;
    ctx.font = "600 11px JetBrains Mono, monospace";
    ctx.fillStyle = accentColor;
    ctx.fillText(label.toUpperCase(), landmarks[0].x * width - 28, Math.min(height - 10, landmarks[0].y * height + 18));
  }
  ctx.restore();
}

export function findMatchingCustomRule(
  rules: CustomGestureRule[],
  frame: HandTrackingFrame
): CustomGestureRule | null {
  if (!frame.detected || frame.gesture === "none") return null;
  return (
    rules.find(
      (r) =>
        r.enabled &&
        r.gesture === frame.gesture &&
        (r.handedness === "any" || frame.handedness === "both" || r.handedness === frame.handedness)
    ) || null
  );
}

export interface SkinMotionResult {
  detected: boolean;
  cx: number;
  cy: number;
  spreadFactor: number;
  gesture: GestureTriggerId | "none";
  nextLuma: Uint8Array;
}

/**
 * Pure YCbCr skin-chrominance + foreground motion fallback detector.
 * Keeps tracking steady even when the user holds their hand still (unlike raw frame-diff alone).
 */
export function analyzeSkinMotionFrame(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  prevLuma: Uint8Array | null,
  prevCx = 0.5,
  prevCy = 0.5,
  step = 4
): SkinMotionResult {
  const sampleW = Math.max(1, Math.floor(width / step));
  const sampleH = Math.max(1, Math.floor(height / step));
  const totalSamples = sampleW * sampleH;
  const nextLuma = new Uint8Array(totalSamples);

  let motionSumX = 0;
  let motionSumY = 0;
  let motionHits = 0;

  let skinSumX = 0;
  let skinSumY = 0;
  let skinHits = 0;
  let minSx = 1;
  let maxSx = 0;
  let minSy = 1;
  let maxSy = 0;

  let idx = 0;
  for (let py = 0; py < height && idx < totalSamples; py += step) {
    const ny = py / height;
    const rowOffset = py * width * 4;
    for (let px = 0; px < width && idx < totalSamples; px += step) {
      const p = rowOffset + px * 4;
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];

      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
      const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
      nextLuma[idx] = y;

      const nx = px / width;
      const hasMotion = prevLuma !== null && Math.abs(y - prevLuma[idx]) > 18;
      const inUpperFaceZone = nx >= 0.28 && nx <= 0.72 && ny >= 0.05 && ny <= 0.54;
      // Exclude stationary central face/head region so a user's face never hijacks hand tracking
      const isSkin =
        y > 42 &&
        cb >= 76 &&
        cb <= 130 &&
        cr >= 132 &&
        cr <= 176 &&
        r > g &&
        r > b &&
        (!inUpperFaceZone || hasMotion);

      if (hasMotion) {
        motionSumX += nx;
        motionSumY += ny;
        motionHits++;
      }

      if (isSkin) {
        // Higher weight for actively moving hand regions outside the face
        const w = hasMotion ? 2.4 : inUpperFaceZone ? 0.0 : 1.0;
        if (w > 0) {
          skinSumX += nx * w;
          skinSumY += ny * w;
          skinHits += w;
          if (nx < minSx) minSx = nx;
          if (nx > maxSx) maxSx = nx;
          if (ny < minSy) minSy = ny;
          if (ny > maxSy) maxSy = ny;
        }
      }
      idx++;
    }
  }

  // Require coherent skin cluster outside stationary head region or real motion
  if (skinHits >= 20) {
    const cx = Math.max(0.03, Math.min(0.97, skinSumX / skinHits));
    const cy = Math.max(0.03, Math.min(0.97, skinSumY / skinHits));
    const boxArea = Math.max(0.005, (maxSx - minSx) * (maxSy - minSy));
    const fillDensity = Math.min(1, skinHits / Math.max(12, totalSamples * boxArea * 1.1));
    const vx = cx - prevCx;
    const vy = cy - prevCy;

    let gesture: GestureTriggerId = "open_palm";
    if (Math.abs(vx) > 0.065) {
      gesture = vx > 0 ? "swipe_right" : "swipe_left";
    } else if (Math.abs(vy) > 0.065) {
      gesture = vy > 0 ? "swipe_down" : "swipe_up";
    } else if (boxArea > 0.16 && fillDensity < 0.52) {
      gesture = "two_hand_spread";
    } else if (boxArea < 0.045 && fillDensity > 0.65) {
      gesture = "fist";
    } else if ((maxSy - minSy) > (maxSx - minSx) * 1.35) {
      gesture = "index_point";
    }

    const spreadFactor = Math.max(0, Math.min(1, (boxArea - 0.02) / 0.18));
    return { detected: true, cx, cy, spreadFactor, gesture, nextLuma };
  }

  if (motionHits >= 16) {
    const cx = Math.max(0.03, Math.min(0.97, motionSumX / motionHits));
    const cy = Math.max(0.03, Math.min(0.97, motionSumY / motionHits));
    const vx = cx - prevCx;
    const spreadFactor = Math.max(0.15, Math.min(1, motionHits / Math.max(40, totalSamples * 0.25)));
    const gesture: GestureTriggerId =
      Math.abs(vx) > 0.07
        ? vx > 0
          ? "swipe_right"
          : "swipe_left"
        : spreadFactor > 0.7
        ? "two_hand_spread"
        : "index_point";
    return { detected: true, cx, cy, spreadFactor, gesture, nextLuma };
  }

  return {
    detected: false,
    cx: prevCx,
    cy: prevCy,
    spreadFactor: 0.45,
    gesture: "none",
    nextLuma,
  };
}

export interface TrackerOptions {
  minDetectionConfidence: number;
  invertX: boolean;
  invertY: boolean;
  oneEuroMinCutoff: number;
  oneEuroBeta: number;
}

/**
 * Shared real-time webcam hand tracker.
 * Loads local MediaPipe HandLandmarker (`/models/hand_landmarker.task`) first for sub-50ms startup
 * with GPU -> CPU fallback, runs detection directly on a synchronized mirrored canvas so left/right
 * movement 100% matches the webcam preview, and NEVER draws fake ball/stick hands on camera feeds.
 */
export class RealtimeWebcamHandTracker {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handLandmarker: any = null;
  private engineMode: "mediapipe" | "optical_fallback" = "optical_fallback";
  private initStarted = false;
  private initInFlight = false;
  private disposed = false;
  private lastVideoTime = -1;
  private lastMpTimestamp = 0;
  private prevCx = 0.5;
  private prevCy = 0.5;
  private prevLuma: Uint8Array | null = null;
  private lastSeenAt = 0;
  private lastSampleAt = 0;
  private vxPerMs = 0;
  private vyPerMs = 0;
  private lastRealFrame: HandTrackingFrame | null = null;
  private aimOffsets = createDefaultAimOffsets();
  private temporalEngine = new GestureTemporalEngine();
  private mirrorCanvas: HTMLCanvasElement | null = null;
  private filterX = new OneEuroFilter(1.8, 0.12);
  private filterY = new OneEuroFilter(1.8, 0.12);
  private filterSpread = new OneEuroFilter(1.6, 0.08);

  async init(minConfidence = 0.55): Promise<"mediapipe" | "optical_fallback"> {
    if (this.initStarted) return this.engineMode;
    this.initStarted = true;
    this.initInFlight = true;

    const withTimeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      Promise.race([
        p,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timeout`)), ms)),
      ]);

    try {
      const vision = await import("@mediapipe/tasks-vision");
      const wasmRoots = [
        "/wasm/mediapipe",
        "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm",
      ];
      const modelCandidates = [
        "/models/hand_landmarker.task",
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      ];
      const conf = Math.max(0.32, Math.min(0.6, minConfidence * 0.72));

      for (const wasmRoot of wasmRoots) {
        let fileset: Awaited<ReturnType<typeof vision.FilesetResolver.forVisionTasks>> | null = null;
        try {
          fileset = await withTimeout(vision.FilesetResolver.forVisionTasks(wasmRoot), 5000, "WASM fileset");
        } catch {
          fileset = null;
        }
        if (!fileset || this.disposed) continue;

        for (const modelUrl of modelCandidates) {
          for (const delegate of ["GPU", "CPU"] as const) {
            try {
              this.handLandmarker = await withTimeout(
                vision.HandLandmarker.createFromOptions(fileset, {
                  baseOptions: { modelAssetPath: modelUrl, delegate },
                  runningMode: "VIDEO",
                  numHands: 2,
                  minHandDetectionConfidence: conf,
                  minHandPresenceConfidence: conf,
                  minTrackingConfidence: conf,
                }),
                6000,
                `HandLandmarker(${delegate})`
              );
              break;
            } catch {
              this.handLandmarker = null;
            }
          }
          if (this.handLandmarker) break;
        }
        if (this.handLandmarker) break;
      }

      if (this.disposed) {
        this.handLandmarker?.close?.();
        this.handLandmarker = null;
        return this.engineMode;
      }
      this.engineMode = this.handLandmarker ? "mediapipe" : "optical_fallback";
    } catch {
      this.engineMode = "optical_fallback";
    } finally {
      this.initInFlight = false;
    }
    return this.engineMode;
  }

  getEngineMode(): "mediapipe" | "optical_fallback" {
    return this.engineMode;
  }

  isInitializing(): boolean {
    return this.initInFlight;
  }

  configureFilters(minCutoff: number, beta: number) {
    this.filterX.configure(Math.max(1.5, minCutoff), Math.max(0.08, beta));
    this.filterY.configure(Math.max(1.5, minCutoff), Math.max(0.08, beta));
    this.filterSpread.configure(Math.max(1.3, minCutoff), Math.max(0.05, beta));
  }

  processVideoFrame(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    opts: TrackerOptions,
    accentColor: string
  ): HandTrackingFrame | null {
    if (this.disposed || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
      return null;
    }

    this.configureFilters(opts.oneEuroMinCutoff, opts.oneEuroBeta);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;

    // Prepare clean offscreen detection canvas matching the exact orientation drawn to display canvas.
    // Normal selfie mirror = mirror horizontally (!opts.invertX), so left/right on screen === left/right in MediaPipe!
    const detW = Math.min(480, video.videoWidth || 480);
    const detH = Math.min(270, video.videoHeight || 270);
    if (!this.mirrorCanvas) {
      this.mirrorCanvas = document.createElement("canvas");
    }
    if (this.mirrorCanvas.width !== detW || this.mirrorCanvas.height !== detH) {
      this.mirrorCanvas.width = detW;
      this.mirrorCanvas.height = detH;
    }
    const mCtx = this.mirrorCanvas.getContext("2d", { willReadFrequently: true });
    if (!mCtx) return null;

    const mirrorHorizontally = !opts.invertX;
    mCtx.save();
    mCtx.setTransform(1, 0, 0, 1, 0, 0);
    if (mirrorHorizontally) {
      mCtx.translate(detW, 0);
      mCtx.scale(-1, 1);
    }
    if (opts.invertY) {
      mCtx.translate(0, detH);
      mCtx.scale(1, -1);
    }
    mCtx.drawImage(video, 0, 0, detW, detH);
    mCtx.restore();

    // Blit identical oriented frame onto visible overlay canvas
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.mirrorCanvas, 0, 0, canvas.width, canvas.height);

    const nowMs = performance.now();
    const tSec = nowMs / 1000;

    if (this.handLandmarker) {
      const shouldInfer =
        video.currentTime !== this.lastVideoTime || nowMs - this.lastSampleAt >= 36;
      if (shouldInfer) {
        this.lastVideoTime = video.currentTime;
        const mpTs = Math.max(this.lastMpTimestamp + 1, Math.round(nowMs));
        this.lastMpTimestamp = mpTs;
        try {
          const res = this.handLandmarker.detectForVideo(this.mirrorCanvas, mpTs);
          const primary = res?.landmarks?.[0];
          const secondary = res?.landmarks?.[1];
          if (primary && primary.length >= 21) {
            const mappedPrimary: HandLandmarkPoint[] = primary.map(
              (p: { x: number; y: number; z: number }) => ({
                x: Math.max(0.01, Math.min(0.99, p.x)),
                y: Math.max(0.01, Math.min(0.99, p.y)),
                z: p.z,
              })
            );
            const mappedSecondary: HandLandmarkPoint[] | undefined = secondary?.map(
              (p: { x: number; y: number; z: number }) => ({
                x: Math.max(0.01, Math.min(0.99, p.x)),
                y: Math.max(0.01, Math.min(0.99, p.y)),
                z: p.z,
              })
            );

            const rawHandName = String(res?.handednesses?.[0]?.[0]?.categoryName || "Right").toLowerCase();
            const handSide: "left" | "right" = rawHandName.includes("left") ? "left" : "right";
            const handedness: "left" | "right" | "both" = secondary ? "both" : handSide;

            // Rigid bone-frame aim point (invariant to finger curling during pinch/click)
            const rawAim = computeHandAimPoint(mappedPrimary, handSide, this.aimOffsets);
            const cx = Math.max(0.01, Math.min(0.99, this.filterX.filter(rawAim.x, tSec)));
            const cy = Math.max(0.01, Math.min(0.99, this.filterY.filter(rawAim.y, tSec)));
            const dtMs = this.lastSampleAt > 0 ? Math.max(8, nowMs - this.lastSampleAt) : 16;
            const vx = cx - this.prevCx;
            const vy = cy - this.prevCy;
            this.vxPerMs = vx / dtMs;
            this.vyPerMs = vy / dtMs;
            this.prevCx = cx;
            this.prevCy = cy;
            this.lastSeenAt = nowMs;
            this.lastSampleAt = nowMs;

            const cls = classifyLandmarksGesture(mappedPrimary, mappedSecondary, vx, vy, {
              wasPinching: this.temporalEngine.isPinching(),
              speedNorm: Math.hypot(vx, vy),
            });
            const stableGesture = this.temporalEngine.update(cls.gesture, cls.pinchDistance, cx, cy, nowMs);
            if (stableGesture === "index_point" && Math.hypot(vx, vy) < 0.012) {
              learnAimOffset(mappedPrimary, handSide, this.aimOffsets, mappedPrimary[8], 0.04);
            }

            const spread = Math.max(0, Math.min(1, this.filterSpread.filter(cls.spreadFactor, tSec)));

            drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, mappedPrimary, accentColor, stableGesture);
            if (mappedSecondary) {
              drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, mappedSecondary, "#F59E0B");
            }

            const frame: HandTrackingFrame = {
              detected: true,
              engine: "mediapipe",
              handedness,
              cursorX: cx,
              cursorY: cy,
              pinchDistance: cls.pinchDistance,
              spreadFactor: spread,
              gesture: stableGesture,
              confidence: 0.96,
              landmarks: mappedPrimary,
              secondHandLandmarks: mappedSecondary,
            };
            this.lastRealFrame = frame;
            return frame;
          }
        } catch {
          // fall through to LOST_KEEP prediction
        }
      } else if (this.lastRealFrame && nowMs - this.lastSeenAt <= LOST_KEEP_MS) {
        drawHandSkeletonOverlay(
          ctx,
          canvas.width,
          canvas.height,
          this.lastRealFrame.landmarks,
          accentColor,
          this.lastRealFrame.gesture === "none" ? undefined : this.lastRealFrame.gesture
        );
        return this.lastRealFrame;
      }

      // 400ms velocity-predicted continuity window across transient dropped frames (LOST_KEEP_MS)
      const lostMs = nowMs - this.lastSeenAt;
      if (this.lastRealFrame && lostMs > 0 && lostMs <= LOST_KEEP_MS) {
        const predDt = Math.min(120, Math.max(8, nowMs - this.lastSampleAt));
        this.lastSampleAt = nowMs;
        const decay = Math.max(0.25, 1 - lostMs / LOST_KEEP_MS);
        const predX = Math.max(0.01, Math.min(0.99, this.prevCx + this.vxPerMs * predDt * 0.55 * decay));
        const predY = Math.max(0.01, Math.min(0.99, this.prevCy + this.vyPerMs * predDt * 0.55 * decay));
        this.prevCx = predX;
        this.prevCy = predY;
        const predictedFrame: HandTrackingFrame = {
          ...this.lastRealFrame,
          cursorX: predX,
          cursorY: predY,
          confidence: Number((0.92 * decay).toFixed(2)),
        };
        drawHandSkeletonOverlay(
          ctx,
          canvas.width,
          canvas.height,
          predictedFrame.landmarks,
          accentColor,
          predictedFrame.gesture === "none" ? undefined : predictedFrame.gesture
        );
        return predictedFrame;
      }

      this.lastRealFrame = null;
      this.temporalEngine.reset();
      return {
        detected: false,
        engine: "mediapipe",
        handedness: "right",
        cursorX: this.prevCx,
        cursorY: this.prevCy,
        pinchDistance: 1,
        spreadFactor: 0.5,
        gesture: "none",
        confidence: 0,
        landmarks: [],
      };
    }

    // Immediate optical skin/motion tracker runs while MediaPipe initializes OR when MediaPipe cannot load
    try {
      const img = mCtx.getImageData(0, 0, detW, detH);
      const res = analyzeSkinMotionFrame(
        img.data,
        detW,
        detH,
        this.prevLuma,
        this.prevCx,
        this.prevCy,
        4
      );
      this.prevLuma = res.nextLuma;
      if (!res.detected) {
        return {
          detected: false,
          engine: "optical_fallback",
          handedness: "right",
          cursorX: this.prevCx,
          cursorY: this.prevCy,
          pinchDistance: 1,
          spreadFactor: 0.5,
          gesture: "none",
          confidence: 0,
          landmarks: [],
        };
      }

      const cx = Math.max(0.02, Math.min(0.98, this.filterX.filter(res.cx, tSec)));
      const cy = Math.max(0.02, Math.min(0.98, this.filterY.filter(res.cy, tSec)));
      const spread = Math.max(0, Math.min(1, this.filterSpread.filter(res.spreadFactor, tSec)));
      this.prevCx = cx;
      this.prevCy = cy;

      // Draw a minimal HUD crosshair reticle (NEVER a fake stick/ball skeleton)
      const px = cx * canvas.width;
      const py = cy * canvas.height;
      ctx.save();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.arc(px, py, 12, 0, Math.PI * 2);
      ctx.moveTo(px - 18, py);
      ctx.lineTo(px - 7, py);
      ctx.moveTo(px + 7, py);
      ctx.lineTo(px + 18, py);
      ctx.moveTo(px, py - 18);
      ctx.lineTo(px, py - 7);
      ctx.moveTo(px, py + 7);
      ctx.lineTo(px, py + 18);
      ctx.stroke();
      ctx.restore();

      return {
        detected: true,
        engine: "optical_fallback",
        handedness: "right",
        cursorX: cx,
        cursorY: cy,
        pinchDistance: res.gesture === "pinch" ? 0.25 : 0.6,
        spreadFactor: spread,
        gesture: res.gesture,
        confidence: 0.72,
        landmarks: [],
      };
    } catch {
      return null;
    }
  }

  dispose() {
    this.disposed = true;
    this.mirrorCanvas = null;
    this.lastRealFrame = null;
    try {
      this.handLandmarker?.close?.();
    } catch {
      // ignore
    }
    this.handLandmarker = null;
  }
}
