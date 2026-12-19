import type { CustomGestureRule, GestureTriggerId } from "../types/jarvis";

export type VisionTrackingMode = "hands" | "full_body";

export interface HandLandmarkPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  z: number;
}

export interface HandTrackingDetails {
  extendedFingers?: [boolean, boolean, boolean, boolean, boolean]; // thumb, index, middle, ring, pinky
  fingerCount?: number;
  wristRollDeg?: number;
  leftElbowDeg?: number;
  rightElbowDeg?: number;
  torsoLeanDeg?: number;
  stanceSpan?: number;
}

export interface HandTrackingFrame {
  detected: boolean;
  engine: "mediapipe" | "optical_fallback" | "virtual_pad";
  trackingMode?: VisionTrackingMode;
  handedness: "left" | "right" | "both";
  cursorX: number; // 0..1
  cursorY: number; // 0..1
  pinchDistance: number; // 0..1
  spreadFactor: number; // 0..1 (0 = fist, 1 = wide open spread)
  gesture: GestureTriggerId | "none";
  confidence: number;
  landmarks: HandLandmarkPoint[];
  secondHandLandmarks?: HandLandmarkPoint[];
  bodyLandmarks?: HandLandmarkPoint[];
  details?: HandTrackingDetails;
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

  constructor(minCutoff = 2.8, beta = 0.42, dCutoff = 1.2) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  configure(minCutoff: number, beta: number) {
    this.minCutoff = Math.max(0.2, minCutoff);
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

const FINGER_CHAINS: ReadonlyArray<readonly [number, number, number, number]> = [
  [1, 2, 3, 4],
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
];

/**
 * Enforces anatomical finger bone limits and suppresses single-frame MediaPipe teleport spikes
 * so fingers stay articulated and never snap/break across the hand.
 */
export function stabilizeHandLandmarks(
  raw: HandLandmarkPoint[],
  prev: HandLandmarkPoint[] | null
): HandLandmarkPoint[] {
  if (!raw || raw.length < 21) return raw;
  const out: HandLandmarkPoint[] = raw.map((p) => ({
    x: Math.max(0.01, Math.min(0.99, p.x)),
    y: Math.max(0.01, Math.min(0.99, p.y)),
    z: Number.isFinite(p.z) ? p.z : 0,
  }));

  const wrist = out[0];
  const indexMcp = out[5];
  const middleMcp = out[9];
  const pinkyMcp = out[17];
  const palmLen2D = Math.hypot(middleMcp.x - wrist.x, middleMcp.y - wrist.y);
  const palmLen3D = Math.hypot(
    middleMcp.x - wrist.x,
    middleMcp.y - wrist.y,
    (middleMcp.z - wrist.z) * 0.85
  );
  const palmWidth2D = Math.hypot(pinkyMcp.x - indexMcp.x, pinkyMcp.y - indexMcp.y);
  // Protect against 2D foreshortening when hand pitches toward camera by also factoring 3D depth & knuckle width
  const palmScale = Math.max(0.075, palmLen2D, palmLen3D * 0.88, palmWidth2D * 1.18);
  const palmMove =
    prev && prev.length >= 21 ? Math.hypot(middleMcp.x - prev[9].x, middleMcp.y - prev[9].y) : 0;

  // 1. Suppress only extreme isolated single-frame teleport spikes without dragging fast finger snaps
  if (prev && prev.length >= 21 && palmMove < 0.16 * palmScale) {
    const maxJointJump = 1.15 * palmScale;
    for (let i = 1; i < 21; i++) {
      const dx = out[i].x - prev[i].x;
      const dy = out[i].y - prev[i].y;
      if (Math.hypot(dx, dy) > maxJointJump) {
        out[i] = {
          x: Math.max(0.01, Math.min(0.99, prev[i].x * 0.35 + out[i].x * 0.65)),
          y: Math.max(0.01, Math.min(0.99, prev[i].y * 0.35 + out[i].y * 0.65)),
          z: prev[i].z * 0.35 + out[i].z * 0.65,
        };
      }
    }
  }

  // 2. Clamp abnormal finger phalanx stretches along each anatomical chain without collapsing tilted fingers
  for (let c = 0; c < FINGER_CHAINS.length; c++) {
    const chain = FINGER_CHAINS[c];
    const maxSegLen = (c === 0 ? 0.78 : 0.86) * palmScale;
    let parentIdx = 0;
    for (let s = 0; s < chain.length; s++) {
      const idx = chain[s];
      const limit = s === 0 ? 1.48 * palmScale : maxSegLen;
      const parent = out[parentIdx];
      const cur = out[idx];
      const dx = cur.x - parent.x;
      const dy = cur.y - parent.y;
      const segLen = Math.hypot(dx, dy);
      if (segLen > limit && segLen > 1e-5) {
        const ratio = limit / segLen;
        out[idx] = {
          x: Math.max(0.01, Math.min(0.99, parent.x + dx * ratio)),
          y: Math.max(0.01, Math.min(0.99, parent.y + dy * ratio)),
          z: cur.z,
        };
      }
      parentIdx = idx;
    }
  }

  return out;
}

export function stabilizePoseLandmarks(
  raw: HandLandmarkPoint[],
  prev: HandLandmarkPoint[] | null
): HandLandmarkPoint[] {
  if (!raw || raw.length < 25) return raw;
  const out: HandLandmarkPoint[] = raw.map((p) => ({
    x: Math.max(0.01, Math.min(0.99, p.x)),
    y: Math.max(0.01, Math.min(0.99, p.y)),
    z: Number.isFinite(p.z) ? p.z : 0,
  }));

  if (prev && prev.length === out.length) {
    const torsoMove = Math.hypot(
      (out[11].x + out[12].x) * 0.5 - (prev[11].x + prev[12].x) * 0.5,
      (out[11].y + out[12].y) * 0.5 - (prev[11].y + prev[12].y) * 0.5
    );
    const shoulderSpan = Math.max(0.06, Math.hypot(out[12].x - out[11].x, out[12].y - out[11].y));
    const maxLimbJump = Math.max(0.32, Math.min(0.65, shoulderSpan * 2.8));
    if (torsoMove < 0.14) {
      for (let i = 0; i < out.length; i++) {
        const jump = Math.hypot(out[i].x - prev[i].x, out[i].y - prev[i].y);
        if (jump > maxLimbJump) {
          out[i] = {
            x: Math.max(0.01, Math.min(0.99, prev[i].x * 0.32 + out[i].x * 0.68)),
            y: Math.max(0.01, Math.min(0.99, prev[i].y * 0.32 + out[i].y * 0.68)),
            z: prev[i].z * 0.32 + out[i].z * 0.68,
          };
        }
      }
    }
  }
  return out;
}

export class LandmarkSmootherPool {
  private filters: Array<[OneEuroFilter, OneEuroFilter, OneEuroFilter]>;

  constructor(count: number, minCutoff = 3.2, beta = 0.48) {
    this.filters = Array.from({ length: count }, () => [
      new OneEuroFilter(minCutoff, beta),
      new OneEuroFilter(minCutoff, beta),
      new OneEuroFilter(minCutoff * 0.9, beta * 0.7),
    ]);
  }

  configure(minCutoff: number, beta: number) {
    const mc = Math.max(1.8, minCutoff);
    const b = Math.max(0.18, beta);
    for (const [fx, fy, fz] of this.filters) {
      fx.configure(mc, b);
      fy.configure(mc, b);
      fz.configure(mc * 0.9, b * 0.7);
    }
  }

  reset() {
    for (const [fx, fy, fz] of this.filters) {
      fx.reset();
      fy.reset();
      fz.reset();
    }
  }

  smooth(points: HandLandmarkPoint[], timestampSec: number): HandLandmarkPoint[] {
    return points.map((pt, i) => {
      const triple = this.filters[i];
      if (!triple) return pt;
      return {
        x: Math.max(0.01, Math.min(0.99, triple[0].filter(pt.x, timestampSec))),
        y: Math.max(0.01, Math.min(0.99, triple[1].filter(pt.y, timestampSec))),
        z: triple[2].filter(pt.z ?? 0, timestampSec),
      };
    });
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

// Standard 33-landmark MediaPipe Pose skeleton connections
export const POSE_SKELETON_CONNECTIONS: Array<[number, number]> = [
  // Head & Neck approximation
  [0, 2], [0, 5], [2, 7], [5, 8], [9, 10],
  // Torso
  [11, 12], [11, 23], [12, 24], [23, 24],
  // Left Arm & Hand
  [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  // Right Arm & Hand
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  // Left Leg
  [23, 25], [25, 27], [27, 29], [27, 31], [29, 31],
  // Right Leg
  [24, 26], [26, 28], [28, 30], [28, 32], [30, 32],
];

export const PINCH_ON = 0.28;
export const PINCH_OFF = 0.42;
export const PINCH_LET_GO_MS = 70;
export const LOST_KEEP_MS = 400;
export const SECOND_HAND_KEEP_MS = 900;
export const AIM_DEFAULT = { x: 0.42, y: 0.62 };

export interface DualHandTrackState {
  primaryPalm: { x: number; y: number } | null;
  secondaryPalm: { x: number; y: number } | null;
  secondaryHand: HandLandmarkPoint[] | null;
  secondaryOffset: { dx: number; dy: number } | null;
  secondaryLastSeenAt: number;
  primaryHandedness: "left" | "right";
}

export function createInitialDualHandState(): DualHandTrackState {
  return {
    primaryPalm: null,
    secondaryPalm: null,
    secondaryHand: null,
    secondaryOffset: null,
    secondaryLastSeenAt: 0,
    primaryHandedness: "right",
  };
}

export function computeAdaptiveInferenceIntervalMs(
  inferenceMs: number,
  mode: VisionTrackingMode
): number {
  const floor = mode === "full_body" ? 24 : 16;
  const ceiling = 110;
  const safeInfer = Number.isFinite(inferenceMs) && inferenceMs > 0 ? inferenceMs : 0;
  return Math.min(ceiling, Math.max(floor, Math.round(safeInfer * 1.15)));
}

export function selectAdaptiveDetectionSize(
  currentSize: number,
  inferenceMs: number,
  mode: VisionTrackingMode
): number {
  const minSize = mode === "full_body" ? 256 : 320;
  const maxSize = mode === "full_body" ? 448 : 480;
  const safe = Number.isFinite(inferenceMs) && inferenceMs > 0 ? inferenceMs : 0;
  if (safe > 55 && currentSize > minSize) {
    return Math.max(minSize, currentSize - 64);
  }
  if (safe > 0 && safe < 24 && currentSize < maxSize) {
    return Math.min(maxSize, currentSize + 64);
  }
  return Math.max(minSize, Math.min(maxSize, currentSize));
}

export function assignDualHandTracks(
  detectedHands: HandLandmarkPoint[][],
  handednesses: Array<"left" | "right">,
  prevState: DualHandTrackState,
  nowMs: number
): {
  primary: HandLandmarkPoint[];
  secondary?: HandLandmarkPoint[];
  primaryHandedness: "left" | "right";
  nextState: DualHandTrackState;
} {
  if (!detectedHands.length || detectedHands[0].length < 21) {
    return {
      primary: [],
      primaryHandedness: prevState.primaryHandedness,
      nextState: prevState,
    };
  }

  if (detectedHands.length >= 2 && detectedHands[1].length >= 21) {
    const h0 = detectedHands[0];
    const h1 = detectedHands[1];
    const side0 = handednesses[0] || "right";
    const side1 = handednesses[1] || "left";
    const p0 = h0[9];
    const p1 = h1[9];

    let pickIdx0AsPrimary = true;
    if (prevState.primaryPalm && prevState.secondaryPalm) {
      const keepOrderCost =
        Math.hypot(p0.x - prevState.primaryPalm.x, p0.y - prevState.primaryPalm.y) +
        Math.hypot(p1.x - prevState.secondaryPalm.x, p1.y - prevState.secondaryPalm.y);
      const swapOrderCost =
        Math.hypot(p1.x - prevState.primaryPalm.x, p1.y - prevState.primaryPalm.y) +
        Math.hypot(p0.x - prevState.secondaryPalm.x, p0.y - prevState.secondaryPalm.y);
      pickIdx0AsPrimary = keepOrderCost <= swapOrderCost;
    } else if (prevState.primaryPalm) {
      const d0 = Math.hypot(p0.x - prevState.primaryPalm.x, p0.y - prevState.primaryPalm.y);
      const d1 = Math.hypot(p1.x - prevState.primaryPalm.x, p1.y - prevState.primaryPalm.y);
      pickIdx0AsPrimary = d0 <= d1;
    }

    const primary = pickIdx0AsPrimary ? h0 : h1;
    const secondary = pickIdx0AsPrimary ? h1 : h0;
    const primaryHandedness = pickIdx0AsPrimary ? side0 : side1;

    return {
      primary,
      secondary,
      primaryHandedness,
      nextState: {
        primaryPalm: { x: primary[9].x, y: primary[9].y },
        secondaryPalm: { x: secondary[9].x, y: secondary[9].y },
        secondaryHand: secondary,
        secondaryOffset: {
          dx: secondary[9].x - primary[9].x,
          dy: secondary[9].y - primary[9].y,
        },
        secondaryLastSeenAt: nowMs,
        primaryHandedness,
      },
    };
  }

  // Single detected hand: follow primary while preserving close-overlap secondary hand briefly
  const primary = detectedHands[0];
  const primaryHandedness = handednesses[0] || prevState.primaryHandedness;
  const ageMs = nowMs - prevState.secondaryLastSeenAt;
  const hadCloseOverlap =
    prevState.secondaryOffset !== null &&
    Math.hypot(prevState.secondaryOffset.dx, prevState.secondaryOffset.dy) < 0.34;
  const nearLastSecond =
    prevState.secondaryPalm !== null &&
    Math.hypot(primary[9].x - prevState.secondaryPalm.x, primary[9].y - prevState.secondaryPalm.y) < 0.34;

  let secondary: HandLandmarkPoint[] | undefined;
  let nextSecondHand: HandLandmarkPoint[] | null = null;
  let nextSecondPalm: { x: number; y: number } | null = null;
  let nextOffset: { dx: number; dy: number } | null = null;
  let nextSeenAt = prevState.secondaryLastSeenAt;

  if (
    prevState.secondaryHand &&
    prevState.secondaryHand.length >= 21 &&
    ageMs <= SECOND_HAND_KEEP_MS &&
    (hadCloseOverlap || nearLastSecond || ageMs <= 220)
  ) {
    const moveDx = prevState.primaryPalm ? primary[9].x - prevState.primaryPalm.x : 0;
    const moveDy = prevState.primaryPalm ? primary[9].y - prevState.primaryPalm.y : 0;
    const translated = prevState.secondaryHand.map((pt) => ({
      x: Math.max(0.01, Math.min(0.99, pt.x + moveDx)),
      y: Math.max(0.01, Math.min(0.99, pt.y + moveDy)),
      z: pt.z,
    }));
    secondary = translated;
    nextSecondHand = translated;
    nextSecondPalm = { x: translated[9].x, y: translated[9].y };
    nextOffset = {
      dx: translated[9].x - primary[9].x,
      dy: translated[9].y - primary[9].y,
    };
  }

  return {
    primary,
    secondary,
    primaryHandedness,
    nextState: {
      primaryPalm: { x: primary[9].x, y: primary[9].y },
      secondaryPalm: nextSecondPalm,
      secondaryHand: nextSecondHand,
      secondaryOffset: nextOffset,
      secondaryLastSeenAt: nextSeenAt,
      primaryHandedness,
    },
  };
}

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
    const twoSpread = Math.max(0, Math.min(1, (handsApart - 0.06) / 0.55));
    return {
      gesture: "two_hand_spread",
      pinchDistance: pinchDist,
      spreadFactor: twoSpread,
    };
  }

  // Bone-extension check: tip clearly farther from wrist than its PIP joint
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
 * Full-body MediaPipe Pose classifier (33 joints) mapping posture & arm motion
 * onto HUD/hologram controls seamlessly alongside hand tracking.
 */
export function classifyPoseLandmarksGesture(poseLandmarks: HandLandmarkPoint[]): {
  gesture: GestureTriggerId | "none";
  cursorX: number;
  cursorY: number;
  spreadFactor: number;
  pinchDistance: number;
} {
  if (poseLandmarks.length < 25) {
    return { gesture: "none", cursorX: 0.5, cursorY: 0.5, spreadFactor: 0.5, pinchDistance: 0.7 };
  }

  const nose = poseLandmarks[0];
  const lShoulder = poseLandmarks[11];
  const rShoulder = poseLandmarks[12];
  const lWrist = poseLandmarks[15];
  const rWrist = poseLandmarks[16];
  const lIndex = poseLandmarks[19] || lWrist;
  const rIndex = poseLandmarks[20] || rWrist;

  const shoulderSpan = Math.max(0.08, dist2D(lShoulder, rShoulder));
  const wristDist = dist2D(lWrist, rWrist);
  const spreadFactor = Math.max(0, Math.min(1, (wristDist / shoulderSpan - 0.55) / 2.2));

  // Track higher active arm wrist for responsive spatial pointer
  const activePoint = rWrist.y <= lWrist.y ? rIndex : lIndex;
  const cursorX = Math.max(0.02, Math.min(0.98, activePoint.x));
  const cursorY = Math.max(0.02, Math.min(0.98, activePoint.y));

  const bothArmsRaised = lWrist.y < lShoulder.y - 0.05 && rWrist.y < rShoulder.y - 0.05;
  const tPose =
    Math.abs(lWrist.y - lShoulder.y) <= 0.08 &&
    Math.abs(rWrist.y - rShoulder.y) <= 0.08 &&
    wristDist > shoulderSpan * 2.05;

  // Arms crossed / hands touching near chest -> collapse hologram
  if (wristDist < shoulderSpan * 0.45 && lWrist.y < (poseLandmarks[23]?.y ?? 0.85)) {
    return { gesture: "fist", cursorX, cursorY, spreadFactor: 0, pinchDistance: 0.85 };
  }
  // Wide horizontal T-pose -> reset hologram view
  if (tPose) {
    return { gesture: "open_palm", cursorX, cursorY, spreadFactor, pinchDistance: 0.72 };
  }
  // Both arms raised & spread wide above shoulders -> separate/explode 3D hologram
  if (bothArmsRaised && wristDist > shoulderSpan * 1.45) {
    return { gesture: "two_hand_spread", cursorX, cursorY, spreadFactor, pinchDistance: 0.68 };
  }
  // Single arm raised clearly above head -> pinch/select action
  const singleHigh =
    (rWrist.y < nose.y - 0.07 && lWrist.y > lShoulder.y) ||
    (lWrist.y < nose.y - 0.07 && rWrist.y > rShoulder.y);
  if (singleHigh) {
    return { gesture: "pinch", cursorX, cursorY, spreadFactor, pinchDistance: 0.18 };
  }

  return { gesture: "index_point", cursorX, cursorY, spreadFactor, pinchDistance: 0.62 };
}

function jointAngleDeg(a: HandLandmarkPoint, b: HandLandmarkPoint, c: HandLandmarkPoint): number {
  const abx = a.x - b.x;
  const aby = a.y - b.y;
  const cbx = c.x - b.x;
  const cby = c.y - b.y;
  const dot = abx * cbx + aby * cby;
  const mag = Math.hypot(abx, aby) * Math.hypot(cbx, cby);
  if (mag < 1e-5) return 180;
  const cos = Math.max(-1, Math.min(1, dot / mag));
  return Math.round((Math.acos(cos) * 180) / Math.PI);
}

export function computeHandTrackingDetails(landmarks: HandLandmarkPoint[]): HandTrackingDetails | undefined {
  if (landmarks.length < 21) return undefined;
  const wrist = landmarks[0];
  const middleMcp = landmarks[9];
  const palmScale = Math.max(0.05, dist2D(wrist, middleMcp));

  const thumbExt = dist2D(landmarks[4], landmarks[17]) > dist2D(landmarks[3], landmarks[17]) + 0.08 * palmScale;
  const indexExt = dist2D(landmarks[8], wrist) > dist2D(landmarks[6], wrist) + 0.14 * palmScale;
  const middleExt = dist2D(landmarks[12], wrist) > dist2D(landmarks[10], wrist) + 0.14 * palmScale;
  const ringExt = dist2D(landmarks[16], wrist) > dist2D(landmarks[14], wrist) + 0.12 * palmScale;
  const pinkyExt = dist2D(landmarks[20], wrist) > dist2D(landmarks[18], wrist) + 0.1 * palmScale;

  const extendedFingers: [boolean, boolean, boolean, boolean, boolean] = [
    thumbExt,
    indexExt,
    middleExt,
    ringExt,
    pinkyExt,
  ];
  const fingerCount = extendedFingers.filter(Boolean).length;
  const rollRad = Math.atan2(landmarks[17].y - landmarks[5].y, landmarks[17].x - landmarks[5].x);
  const wristRollDeg = Math.round((rollRad * 180) / Math.PI);

  return {
    extendedFingers,
    fingerCount,
    wristRollDeg,
  };
}

export function computePoseTrackingDetails(poseLandmarks: HandLandmarkPoint[]): HandTrackingDetails | undefined {
  if (poseLandmarks.length < 25) return undefined;
  const lShoulder = poseLandmarks[11];
  const rShoulder = poseLandmarks[12];
  const lElbow = poseLandmarks[13];
  const rElbow = poseLandmarks[14];
  const lWrist = poseLandmarks[15];
  const rWrist = poseLandmarks[16];
  const lHip = poseLandmarks[23];
  const rHip = poseLandmarks[24];

  const leftElbowDeg = jointAngleDeg(lShoulder, lElbow, lWrist);
  const rightElbowDeg = jointAngleDeg(rShoulder, rElbow, rWrist);

  const midShoulderX = (lShoulder.x + rShoulder.x) * 0.5;
  const midShoulderY = (lShoulder.y + rShoulder.y) * 0.5;
  const midHipX = (lHip.x + rHip.x) * 0.5;
  const midHipY = (lHip.y + rHip.y) * 0.5;
  const torsoLeanDeg = Math.round(
    (Math.atan2(midShoulderX - midHipX, Math.max(0.05, midHipY - midShoulderY)) * 180) / Math.PI
  );
  const shoulderSpan = Math.max(0.06, dist2D(lShoulder, rShoulder));
  const stanceSpan = Number((dist2D(lWrist, rWrist) / shoulderSpan).toFixed(2));

  return {
    leftElbowDeg,
    rightElbowDeg,
    torsoLeanDeg,
    stanceSpan,
  };
}

/**
 * Temporal gesture engine (ported from RustamovAkrom/JARVIS gesture_control.py):
 * - Detects deliberate 0.35s directional swipes (>= 0.22 normalized straight-line travel)
 * - Debounces pinch release using PINCH_LET_GO_MS (70ms) so micro-dropouts don't double-click
 * - Requires brief pose hold (~110ms) for static command poses before triggering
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

export function buildSyntheticBodyLandmarks(
  gesture: GestureTriggerId,
  cx = 0.5,
  cy = 0.45,
  spread = 0.65
): HandLandmarkPoint[] {
  const pts: HandLandmarkPoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const set = (idx: number, x: number, y: number) => {
    pts[idx] = { x: Math.max(0.04, Math.min(0.96, x)), y: Math.max(0.04, Math.min(0.96, y)), z: 0 };
  };

  const bodyX = 0.5 + (cx - 0.5) * 0.3;
  const shoulderW = 0.13;
  const hipW = 0.095;

  // Head
  set(0, bodyX, 0.19);
  set(2, bodyX - 0.02, 0.175);
  set(5, bodyX + 0.02, 0.175);
  set(7, bodyX - 0.04, 0.185);
  set(8, bodyX + 0.04, 0.185);
  set(9, bodyX - 0.015, 0.215);
  set(10, bodyX + 0.015, 0.215);

  // Shoulders & Hips
  set(11, bodyX - shoulderW, 0.33);
  set(12, bodyX + shoulderW, 0.33);
  set(23, bodyX - hipW, 0.58);
  set(24, bodyX + hipW, 0.58);

  // Legs & Feet
  set(25, bodyX - hipW * 1.05, 0.74);
  set(26, bodyX + hipW * 1.05, 0.74);
  set(27, bodyX - hipW * 1.1, 0.90);
  set(28, bodyX + hipW * 1.1, 0.90);
  set(29, bodyX - hipW * 1.15, 0.92);
  set(30, bodyX + hipW * 1.15, 0.92);
  set(31, bodyX - hipW * 0.9, 0.93);
  set(32, bodyX + hipW * 0.9, 0.93);

  // Arms positioned cleanly by virtual posture
  let lElbow = { x: bodyX - shoulderW - 0.08, y: 0.43 };
  let lWrist = { x: bodyX - shoulderW - 0.12, y: 0.50 };
  let rElbow = { x: bodyX + shoulderW + 0.08, y: 0.43 };
  let rWrist = { x: Math.max(0.05, Math.min(0.95, cx)), y: Math.max(0.05, Math.min(0.95, cy)) };

  if (gesture === "two_hand_spread") {
    const reach = 0.14 + spread * 0.18;
    lElbow = { x: bodyX - shoulderW - reach * 0.55, y: 0.27 };
    lWrist = { x: bodyX - shoulderW - reach, y: 0.21 };
    rElbow = { x: bodyX + shoulderW + reach * 0.55, y: 0.27 };
    rWrist = { x: bodyX + shoulderW + reach, y: 0.21 };
  } else if (gesture === "fist") {
    lElbow = { x: bodyX - shoulderW - 0.06, y: 0.44 };
    lWrist = { x: bodyX + 0.02, y: 0.42 };
    rElbow = { x: bodyX + shoulderW + 0.06, y: 0.44 };
    rWrist = { x: bodyX - 0.02, y: 0.42 };
  } else if (gesture === "open_palm") {
    lElbow = { x: bodyX - shoulderW - 0.14, y: 0.33 };
    lWrist = { x: bodyX - shoulderW - 0.26, y: 0.33 };
    rElbow = { x: bodyX + shoulderW + 0.14, y: 0.33 };
    rWrist = { x: bodyX + shoulderW + 0.26, y: 0.33 };
  } else if (gesture === "pinch") {
    lElbow = { x: bodyX - shoulderW - 0.04, y: 0.46 };
    lWrist = { x: bodyX - shoulderW - 0.05, y: 0.57 };
    rElbow = { x: bodyX + shoulderW + 0.08, y: 0.21 };
    rWrist = { x: bodyX + shoulderW + 0.06, y: 0.09 };
  } else {
    rElbow = { x: (bodyX + shoulderW + rWrist.x) * 0.5, y: (0.33 + rWrist.y) * 0.5 + 0.04 };
  }

  set(13, lElbow.x, lElbow.y);
  set(15, lWrist.x, lWrist.y);
  set(17, lWrist.x - 0.015, lWrist.y + 0.02);
  set(19, lWrist.x - 0.02, lWrist.y - 0.015);
  set(21, lWrist.x + 0.01, lWrist.y - 0.01);

  set(14, rElbow.x, rElbow.y);
  set(16, rWrist.x, rWrist.y);
  set(18, rWrist.x + 0.015, rWrist.y + 0.02);
  set(20, rWrist.x + 0.02, rWrist.y - 0.015);
  set(22, rWrist.x - 0.01, rWrist.y - 0.01);

  return pts;
}

const HAND_FINGER_COLORS: ReadonlyArray<string> = [
  "#F59E0B", // thumb
  "#38BDF8", // index
  "#22D3EE", // middle
  "#A78BFA", // ring
  "#FB7185", // pinky
];

export function drawHandSkeletonOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: HandLandmarkPoint[],
  accentColor = "#00E5FF",
  label?: string
) {
  if (!landmarks.length) return;
  const scale = Math.max(0.75, Math.min(2.2, Math.min(width, height) / 220));
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Crisp translucent palm arch & outer halo (avoids expensive per-segment shadowBlur)
  ctx.beginPath();
  for (const [a, b] of HAND_SKELETON_CONNECTIONS) {
    const pa = landmarks[a];
    const pb = landmarks[b];
    if (!pa || !pb) continue;
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
  }
  ctx.strokeStyle = `${accentColor}44`;
  ctx.lineWidth = 4.2 * scale;
  ctx.stroke();

  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 1.65 * scale;
  ctx.stroke();

  // Individual finger bone accents for high anatomical readability
  for (let f = 0; f < FINGER_CHAINS.length; f++) {
    const chain = FINGER_CHAINS[f];
    ctx.beginPath();
    ctx.moveTo(landmarks[0].x * width, landmarks[0].y * height);
    for (const idx of chain) {
      const pt = landmarks[idx];
      if (!pt) continue;
      ctx.lineTo(pt.x * width, pt.y * height);
    }
    ctx.strokeStyle = HAND_FINGER_COLORS[f];
    ctx.globalAlpha = 0.78;
    ctx.lineWidth = 1.35 * scale;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Pinch bridge indicator between thumb tip (4) and index tip (8)
  const thumb = landmarks[4];
  const index = landmarks[8];
  const wrist = landmarks[0];
  const middleMcp = landmarks[9];
  if (thumb && index && wrist && middleMcp) {
    const palmScale = Math.max(0.05, Math.hypot(middleMcp.x - wrist.x, middleMcp.y - wrist.y));
    const pinchRatio = Math.hypot(thumb.x - index.x, thumb.y - index.y) / palmScale;
    if (pinchRatio < 0.65) {
      const mx = (thumb.x + index.x) * 0.5 * width;
      const my = (thumb.y + index.y) * 0.5 * height;
      const activePinch = pinchRatio < PINCH_ON;
      ctx.beginPath();
      ctx.moveTo(thumb.x * width, thumb.y * height);
      ctx.lineTo(index.x * width, index.y * height);
      ctx.strokeStyle = activePinch ? "#FBBF24" : `${accentColor}aa`;
      ctx.lineWidth = (activePinch ? 2.1 : 1.1) * scale;
      ctx.setLineDash(activePinch ? [] : [3 * scale, 3 * scale]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(mx, my, (activePinch ? 6.5 : 4.0) * scale, 0, Math.PI * 2);
      ctx.strokeStyle = activePinch ? "#FBBF24" : accentColor;
      ctx.lineWidth = 1.3 * scale;
      ctx.stroke();
    }
  }

  // Depth-scaled anatomical joints (MCP, PIP, DIP, tips)
  for (let i = 0; i < landmarks.length; i++) {
    const p = landmarks[i];
    const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
    const isWrist = i === 0;
    const isKnuckle = i === 1 || i === 5 || i === 9 || i === 13 || i === 17;
    const zScale = Math.max(0.8, Math.min(1.3, 1 - (p.z ?? 0) * 1.4));
    const r = (isTip ? 3.6 : isWrist ? 3.4 : isKnuckle ? 2.7 : 2.1) * scale * zScale;

    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, r, 0, Math.PI * 2);
    if (isTip) {
      const fIdx = Math.floor((i - 1) / 4);
      ctx.fillStyle = HAND_FINGER_COLORS[fIdx] || "#F59E0B";
    } else if (isWrist) {
      ctx.fillStyle = accentColor;
    } else {
      ctx.fillStyle = "#F8FAFC";
    }
    ctx.fill();
    ctx.strokeStyle = "rgba(2, 6, 14, 0.85)";
    ctx.lineWidth = 0.85 * scale;
    ctx.stroke();
  }

  const details = computeHandTrackingDetails(landmarks);

  if ((label || details) && landmarks[0]) {
    const fontSize = Math.max(9, Math.round(9.5 * scale));
    ctx.font = `600 ${fontSize}px JetBrains Mono, monospace`;
    const summary = details
      ? `${(label || "HAND").toUpperCase()} · ${details.fingerCount}/5 · ${details.wristRollDeg}°`
      : (label || "").toUpperCase();
    const tx = Math.max(6, Math.min(width - 140 * scale, landmarks[0].x * width - 38 * scale));
    const ty = Math.min(height - 6, landmarks[0].y * height + 16 * scale);
    ctx.fillStyle = "rgba(2, 6, 14, 0.72)";
    const tw = ctx.measureText(summary).width;
    ctx.fillRect(tx - 3, ty - fontSize, tw + 6, fontSize + 4);
    ctx.fillStyle = accentColor;
    ctx.fillText(summary, tx, ty);
  }
  ctx.restore();
}

const BODY_CHAIN_COLORS = {
  leftArm: "#38BDF8",
  rightArm: "#F59E0B",
  leftLeg: "#A78BFA",
  rightLeg: "#FB7185",
  torso: "#22D3EE",
} as const;

export function drawBodySkeletonOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: HandLandmarkPoint[],
  accentColor = "#00E5FF",
  label?: string
) {
  if (landmarks.length < 25) return;
  const scale = Math.max(0.72, Math.min(2.2, Math.min(width, height) / 220));
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const px = (idx: number) => (landmarks[idx]?.x ?? 0) * width;
  const py = (idx: number) => (landmarks[idx]?.y ?? 0) * height;
  const has = (idx: number) => Boolean(landmarks[idx]);

  const drawChain = (pairs: Array<[number, number]>, color: string, widthMul = 1.8) => {
    ctx.beginPath();
    for (const [a, b] of pairs) {
      if (!has(a) || !has(b)) continue;
      ctx.moveTo(px(a), py(a));
      ctx.lineTo(px(b), py(b));
    }
    ctx.strokeStyle = `${color}3d`;
    ctx.lineWidth = (widthMul + 2.4) * scale;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = widthMul * scale;
    ctx.stroke();
  };

  // Translucent torso hull polygon (shoulders to hips) for volumetric clarity
  if (has(11) && has(12) && has(23) && has(24)) {
    ctx.beginPath();
    ctx.moveTo(px(11), py(11));
    ctx.lineTo(px(12), py(12));
    ctx.lineTo(px(24), py(24));
    ctx.lineTo(px(23), py(23));
    ctx.closePath();
    ctx.fillStyle = `${BODY_CHAIN_COLORS.torso}18`;
    ctx.fill();

    // Spine centerline (mid-shoulders to mid-hips) + neck bridge
    const shMx = (px(11) + px(12)) * 0.5;
    const shMy = (py(11) + py(12)) * 0.5;
    const hipMx = (px(23) + px(24)) * 0.5;
    const hipMy = (py(23) + py(24)) * 0.5;
    ctx.beginPath();
    ctx.moveTo(shMx, shMy);
    ctx.lineTo(hipMx, hipMy);
    if (has(0)) {
      ctx.moveTo(px(0), py(0));
      ctx.lineTo(shMx, shMy);
    }
    ctx.strokeStyle = `${accentColor}aa`;
    ctx.lineWidth = 1.2 * scale;
    ctx.setLineDash([3 * scale, 2.5 * scale]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Torso frame
  drawChain([[11, 12], [11, 23], [12, 24], [23, 24]], BODY_CHAIN_COLORS.torso, 1.7);
  // Left Arm + hand triangle
  drawChain([[11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19]], BODY_CHAIN_COLORS.leftArm, 1.85);
  // Right Arm + hand triangle
  drawChain([[12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20]], BODY_CHAIN_COLORS.rightArm, 1.85);
  // Left Leg + foot triangle
  drawChain([[23, 25], [25, 27], [27, 29], [27, 31], [29, 31]], BODY_CHAIN_COLORS.leftLeg, 1.85);
  // Right Leg + foot triangle
  drawChain([[24, 26], [26, 28], [28, 30], [28, 32], [30, 32]], BODY_CHAIN_COLORS.rightLeg, 1.85);

  // Subtle face constellation & head HUD ring scaled by shoulder width
  if (has(0)) {
    const headR =
      has(11) && has(12)
        ? Math.max(8 * scale, Math.min(28 * scale, Math.hypot(px(12) - px(11), py(12) - py(11)) * 0.3))
        : Math.max(8, height * 0.045);
    ctx.beginPath();
    ctx.arc(px(0), py(0), headR, 0, Math.PI * 2);
    ctx.strokeStyle = `${accentColor}aa`;
    ctx.lineWidth = 1.2 * scale;
    ctx.stroke();

    ctx.beginPath();
    for (const [a, b] of [[0, 2], [0, 5], [2, 7], [5, 8], [9, 10]] as Array<[number, number]>) {
      if (!has(a) || !has(b)) continue;
      ctx.moveTo(px(a), py(a));
      ctx.lineTo(px(b), py(b));
    }
    ctx.strokeStyle = `${accentColor}66`;
    ctx.lineWidth = 0.9 * scale;
    ctx.stroke();
  }

  // Depth-scaled joint nodes with crisp dark outlines
  const keyJoints: Array<{ idx: number; radius: number; color: string }> = [
    { idx: 0, radius: 2.2, color: accentColor },
    { idx: 11, radius: 3.3, color: BODY_CHAIN_COLORS.leftArm },
    { idx: 12, radius: 3.3, color: BODY_CHAIN_COLORS.rightArm },
    { idx: 13, radius: 2.9, color: BODY_CHAIN_COLORS.leftArm },
    { idx: 14, radius: 2.9, color: BODY_CHAIN_COLORS.rightArm },
    { idx: 15, radius: 3.6, color: BODY_CHAIN_COLORS.leftArm },
    { idx: 16, radius: 3.6, color: BODY_CHAIN_COLORS.rightArm },
    { idx: 23, radius: 3.1, color: BODY_CHAIN_COLORS.leftLeg },
    { idx: 24, radius: 3.1, color: BODY_CHAIN_COLORS.rightLeg },
    { idx: 25, radius: 2.8, color: BODY_CHAIN_COLORS.leftLeg },
    { idx: 26, radius: 2.8, color: BODY_CHAIN_COLORS.rightLeg },
    { idx: 27, radius: 3.2, color: BODY_CHAIN_COLORS.leftLeg },
    { idx: 28, radius: 3.2, color: BODY_CHAIN_COLORS.rightLeg },
  ];
  for (const j of keyJoints) {
    if (!has(j.idx)) continue;
    const zScale = Math.max(0.82, Math.min(1.25, 1 - (landmarks[j.idx].z ?? 0) * 0.9));
    ctx.beginPath();
    ctx.arc(px(j.idx), py(j.idx), j.radius * scale * zScale, 0, Math.PI * 2);
    ctx.fillStyle = j.color;
    ctx.fill();
    ctx.strokeStyle = "rgba(2, 6, 14, 0.88)";
    ctx.lineWidth = 0.9 * scale;
    ctx.stroke();
  }

  const poseDetails = computePoseTrackingDetails(landmarks);
  // Crisp micro elbow angle callouts near elbows
  if (poseDetails && width >= 220) {
    const badgeFont = Math.max(8, Math.round(7.5 * scale));
    ctx.font = `600 ${badgeFont}px JetBrains Mono, monospace`;
    const drawAngleTag = (idx: number, deg: number, color: string) => {
      if (!has(idx)) return;
      const txt = `${deg}°`;
      const x = px(idx) + 6 * scale;
      const y = py(idx) - 4 * scale;
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = "rgba(2, 6, 14, 0.72)";
      ctx.fillRect(x - 2, y - badgeFont, tw + 4, badgeFont + 3);
      ctx.fillStyle = color;
      ctx.fillText(txt, x, y);
    };
    drawAngleTag(13, poseDetails.leftElbowDeg ?? 180, BODY_CHAIN_COLORS.leftArm);
    drawAngleTag(14, poseDetails.rightElbowDeg ?? 180, BODY_CHAIN_COLORS.rightArm);
  }

  if ((label || poseDetails) && has(23) && has(24)) {
    const fontSize = Math.max(8, Math.round(8.5 * scale));
    const cx = (px(23) + px(24)) * 0.5;
    const cy = Math.min(height - 5 * scale, (py(23) + py(24)) * 0.5 + 15 * scale);
    ctx.font = `600 ${fontSize}px JetBrains Mono, monospace`;
    const shortLabel = (label || "READY").toUpperCase().replace(/^TWO_HAND_/, "2H_");
    const fullText = poseDetails
      ? `BODY · ${shortLabel} · E ${poseDetails.leftElbowDeg}°/${poseDetails.rightElbowDeg}° · L ${poseDetails.torsoLeanDeg}° · S ${poseDetails.stanceSpan}`
      : `BODY · ${shortLabel}`;
    const compactText = poseDetails
      ? `${shortLabel} · ${poseDetails.leftElbowDeg}°/${poseDetails.rightElbowDeg}° · L${poseDetails.torsoLeanDeg}°`
      : shortLabel;
    const maxW = width - 14 * scale;
    let text = fullText;
    let tw = ctx.measureText(text).width;
    if (tw > maxW) {
      text = compactText;
      tw = ctx.measureText(text).width;
    }
    if (tw > maxW) {
      text = shortLabel;
      tw = ctx.measureText(text).width;
    }
    const tx = Math.max(4 * scale, Math.min(width - tw - 6 * scale, cx - tw * 0.5));
    ctx.fillStyle = "rgba(2, 6, 14, 0.82)";
    ctx.fillRect(tx - 3 * scale, cy - fontSize, tw + 6 * scale, fontSize + 4 * scale);
    ctx.fillStyle = accentColor;
    ctx.fillText(text, tx, cy);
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
  trackingMode?: VisionTrackingMode;
}

/**
 * Shared real-time webcam tracker supporting both Dual-Hand Tracking & Full Body Motion Tracking.
 * - Uses square 384x384 letterboxed ROI input to eliminate MediaPipe NORM_RECT projection warnings
 * - Lowers close-hand confidence & keeps a 380ms dual-hand persistence buffer when two hands overlap
 * - Supports instant switching between `hands` (HandLandmarker) and `full_body` (PoseLandmarker)
 */
export function shouldRunVideoInference(
  videoCurrentTime: number,
  lastVideoTime: number,
  nowMs: number,
  nextInferAt: number,
  lastInferWallMs: number
): boolean {
  if (nowMs < nextInferAt) return false;
  if (videoCurrentTime !== lastVideoTime) return true;
  // Avoid hammering WASM inference on duplicate video frames; only fallback if video clock truly stalls
  return nowMs - lastInferWallMs >= 180;
}

// Module-level warm singleton cache so closing/reopening tracking or switching modes never reloads 15MB WASM
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedVisionModule: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedFilesetResolver: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedHandLandmarker: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let sharedPoseLandmarker: any = null;
let sharedHandInitPromise: Promise<void> | null = null;
let sharedPoseInitPromise: Promise<void> | null = null;
let preferredHandDelegate: "GPU" | "CPU" | null = null;
let preferredPoseDelegate: "GPU" | "CPU" | null = null;

export class RealtimeWebcamHandTracker {
  private trackingMode: VisionTrackingMode = "hands";
  private minConfidence = 0.5;
  private engineMode: "mediapipe" | "optical_fallback" = "optical_fallback";
  private initStarted = false;
  private initInFlight = false;
  private lastInitAttemptAt = 0;
  private disposed = false;
  private lastVideoTime = -1;
  private lastInferWallMs = 0;
  private lastMpTimestamp = 0;
  private nextInferAt = 0;
  private detSizeHands = 448;
  private detSizeBody = 384;
  private lastFilterMinCutoff = -1;
  private lastFilterBeta = -1;
  private prevCx = 0.5;
  private prevCy = 0.5;
  private prevLuma: Uint8Array | null = null;
  private lastSeenAt = 0;
  private lastSampleAt = 0;
  private dualTrackState: DualHandTrackState = createInitialDualHandState();
  private vxPerMs = 0;
  private vyPerMs = 0;
  private lastRealFrame: HandTrackingFrame | null = null;
  private aimOffsets = createDefaultAimOffsets();
  private temporalEngine = new GestureTemporalEngine();
  private mirrorCanvas: HTMLCanvasElement | null = null;
  private opticalCanvas: HTMLCanvasElement | null = null;
  private filterX = new OneEuroFilter(3.0, 0.42);
  private filterY = new OneEuroFilter(3.0, 0.42);
  private filter2X = new OneEuroFilter(3.0, 0.42);
  private filter2Y = new OneEuroFilter(3.0, 0.42);
  private filterSpread = new OneEuroFilter(2.4, 0.25);
  private primaryHandPool = new LandmarkSmootherPool(21, 3.4, 0.5);
  private secondaryHandPool = new LandmarkSmootherPool(21, 3.4, 0.5);
  private posePool = new LandmarkSmootherPool(33, 3.2, 0.45);
  private prevPrimaryLandmarks: HandLandmarkPoint[] | null = null;
  private prevSecondaryLandmarks: HandLandmarkPoint[] | null = null;
  private prevPoseLandmarks: HandLandmarkPoint[] | null = null;

  private static withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
    return Promise.race([
      p,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${label} timeout`)), ms)),
    ]);
  }

  private async ensureFileset(): Promise<boolean> {
    if (sharedFilesetResolver) return true;
    const { installMediaPipeLogFilter } = await import("./consoleFilter");
    installMediaPipeLogFilter();
    if (!sharedVisionModule) {
      sharedVisionModule = await import("@mediapipe/tasks-vision");
    }
    const wasmRoots = [
      "/wasm/mediapipe",
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm",
    ];
    for (const wasmRoot of wasmRoots) {
      try {
        sharedFilesetResolver = await RealtimeWebcamHandTracker.withTimeout(
          sharedVisionModule.FilesetResolver.forVisionTasks(wasmRoot),
          12000,
          "WASM fileset"
        );
        if (sharedFilesetResolver) return true;
      } catch {
        sharedFilesetResolver = null;
      }
      if (this.disposed) return false;
    }
    return false;
  }

  private async ensureHandLandmarker(): Promise<void> {
    if (sharedHandLandmarker || this.disposed) return;
    if (sharedHandInitPromise) return sharedHandInitPromise;
    sharedHandInitPromise = (async () => {
      const ok = await this.ensureFileset();
      if (!ok || !sharedVisionModule || !sharedFilesetResolver) return;
      const conf = Math.max(0.32, Math.min(0.5, this.minConfidence * 0.65));
      const modelCandidates = [
        "/models/hand_landmarker.task",
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      ];
      const delegates: ReadonlyArray<"GPU" | "CPU"> = preferredHandDelegate
        ? [preferredHandDelegate, preferredHandDelegate === "GPU" ? "CPU" : "GPU"]
        : ["GPU", "CPU"];
      for (const modelUrl of modelCandidates) {
        for (const delegate of delegates) {
          try {
            const timeoutMs = delegate === "GPU" ? 2800 : 12000;
            sharedHandLandmarker = await RealtimeWebcamHandTracker.withTimeout(
              sharedVisionModule.HandLandmarker.createFromOptions(sharedFilesetResolver, {
                baseOptions: { modelAssetPath: modelUrl, delegate },
                runningMode: "VIDEO",
                numHands: 2,
                minHandDetectionConfidence: conf,
                minHandPresenceConfidence: conf,
                minTrackingConfidence: conf,
              }),
              timeoutMs,
              `HandLandmarker(${delegate})`
            );
            preferredHandDelegate = delegate;
            return;
          } catch {
            sharedHandLandmarker = null;
          }
        }
      }
    })();
    try {
      await sharedHandInitPromise;
    } finally {
      sharedHandInitPromise = null;
    }
  }

  private async ensurePoseLandmarker(): Promise<void> {
    if (sharedPoseLandmarker || this.disposed) return;
    if (sharedPoseInitPromise) return sharedPoseInitPromise;
    sharedPoseInitPromise = (async () => {
      const ok = await this.ensureFileset();
      if (!ok || !sharedVisionModule || !sharedFilesetResolver) return;
      const conf = Math.max(0.3, Math.min(0.5, this.minConfidence * 0.65));
      const modelCandidates = [
        "/models/pose_landmarker_lite.task",
        "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
      ];
      const delegates: ReadonlyArray<"GPU" | "CPU"> = preferredPoseDelegate
        ? [preferredPoseDelegate, preferredPoseDelegate === "GPU" ? "CPU" : "GPU"]
        : ["GPU", "CPU"];
      for (const modelUrl of modelCandidates) {
        for (const delegate of delegates) {
          try {
            const timeoutMs = delegate === "GPU" ? 2800 : 12000;
            sharedPoseLandmarker = await RealtimeWebcamHandTracker.withTimeout(
              sharedVisionModule.PoseLandmarker.createFromOptions(sharedFilesetResolver, {
                baseOptions: { modelAssetPath: modelUrl, delegate },
                runningMode: "VIDEO",
                numPoses: 1,
                minPoseDetectionConfidence: conf,
                minPosePresenceConfidence: conf,
                minTrackingConfidence: conf,
              }),
              timeoutMs,
              `PoseLandmarker(${delegate})`
            );
            preferredPoseDelegate = delegate;
            return;
          } catch {
            sharedPoseLandmarker = null;
          }
        }
      }
    })();
    try {
      await sharedPoseInitPromise;
    } finally {
      sharedPoseInitPromise = null;
    }
  }

  async init(
    minConfidence = 0.55,
    mode: VisionTrackingMode = "hands"
  ): Promise<"mediapipe" | "optical_fallback"> {
    this.minConfidence = minConfidence;
    this.trackingMode = mode;
    if (this.initStarted) {
      await this.setTrackingMode(mode);
      return this.engineMode;
    }
    this.initStarted = true;
    this.initInFlight = true;

    try {
      if (mode === "full_body" ? sharedPoseLandmarker : sharedHandLandmarker) {
        this.engineMode = "mediapipe";
        return this.engineMode;
      }
      if (mode === "full_body") {
        await this.ensurePoseLandmarker();
      } else {
        await this.ensureHandLandmarker();
      }

      if (this.disposed) {
        return this.engineMode;
      }
      this.engineMode =
        (mode === "full_body" ? sharedPoseLandmarker : sharedHandLandmarker)
          ? "mediapipe"
          : "optical_fallback";
    } catch {
      this.engineMode = "optical_fallback";
    } finally {
      this.initInFlight = false;
    }
    return this.engineMode;
  }

  async setTrackingMode(mode: VisionTrackingMode): Promise<"mediapipe" | "optical_fallback"> {
    if (this.trackingMode !== mode) {
      this.trackingMode = mode;
      this.lastRealFrame = null;
      this.dualTrackState = createInitialDualHandState();
      this.nextInferAt = 0;
      this.temporalEngine.reset();
      this.primaryHandPool.reset();
      this.secondaryHandPool.reset();
      this.posePool.reset();
      this.prevPrimaryLandmarks = null;
      this.prevSecondaryLandmarks = null;
      this.prevPoseLandmarks = null;
    }
    if (this.disposed) return this.engineMode;
    if (mode === "full_body" && !sharedPoseLandmarker) {
      this.initInFlight = true;
      await this.ensurePoseLandmarker();
      this.initInFlight = false;
    } else if (mode === "hands" && !sharedHandLandmarker) {
      this.initInFlight = true;
      await this.ensureHandLandmarker();
      this.initInFlight = false;
    }
    this.engineMode =
      (mode === "full_body" ? sharedPoseLandmarker : sharedHandLandmarker)
        ? "mediapipe"
        : "optical_fallback";
    return this.engineMode;
  }

  getEngineMode(): "mediapipe" | "optical_fallback" {
    return this.engineMode;
  }

  getTrackingMode(): VisionTrackingMode {
    return this.trackingMode;
  }

  isInitializing(): boolean {
    return this.initInFlight;
  }

  resetForVisibilityResume() {
    this.nextInferAt = 0;
    this.lastSampleAt = 0;
    this.lastVideoTime = -1;
    this.filterX.reset();
    this.filterY.reset();
    this.filter2X.reset();
    this.filter2Y.reset();
    this.filterSpread.reset();
    this.primaryHandPool.reset();
    this.secondaryHandPool.reset();
    this.posePool.reset();
    this.prevPrimaryLandmarks = null;
    this.prevSecondaryLandmarks = null;
    this.prevPoseLandmarks = null;
    this.temporalEngine.reset();
  }

  configureFilters(minCutoff: number, beta: number) {
    if (this.lastFilterMinCutoff === minCutoff && this.lastFilterBeta === beta) return;
    this.lastFilterMinCutoff = minCutoff;
    this.lastFilterBeta = beta;
    const mc = Math.max(2.2, minCutoff);
    const b = Math.max(0.24, beta);
    this.filterX.configure(mc, b);
    this.filterY.configure(mc, b);
    this.filter2X.configure(mc, b);
    this.filter2Y.configure(mc, b);
    this.filterSpread.configure(Math.max(1.8, minCutoff), Math.max(0.16, beta * 0.7));
    this.primaryHandPool.configure(mc * 1.15, b * 1.25);
    this.secondaryHandPool.configure(mc * 1.15, b * 1.25);
    this.posePool.configure(mc, b);
  }

  processVideoFrame(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    opts: TrackerOptions,
    accentColor: string
  ): HandTrackingFrame | null {
    if (
      this.disposed ||
      (typeof document !== "undefined" && document.hidden) ||
      video.readyState < 2 ||
      video.videoWidth <= 0 ||
      video.videoHeight <= 0
    ) {
      return null;
    }

    if (opts.trackingMode && opts.trackingMode !== this.trackingMode) {
      void this.setTrackingMode(opts.trackingMode);
    }

    this.configureFilters(opts.oneEuroMinCutoff, opts.oneEuroBeta);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const mirrorHorizontally = !opts.invertX;
    // Draw crisp full-resolution video preview directly onto display canvas (never upscaling a low-res ROI)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.translate(mirrorHorizontally ? canvas.width : 0, opts.invertY ? canvas.height : 0);
    ctx.scale(mirrorHorizontally ? -1 : 1, opts.invertY ? -1 : 1);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    ctx.restore();

    const nowMs = performance.now();
    const tSec = nowMs / 1000;
    const activeMode = this.trackingMode;
    const activeLandmarker =
      activeMode === "full_body" ? sharedPoseLandmarker : sharedHandLandmarker;

    // Auto-recover if MediaPipe hasn't initialized yet or previously timed out transiently
    if (!activeLandmarker && !this.initInFlight && nowMs - this.lastInitAttemptAt >= 8000) {
      this.lastInitAttemptAt = nowMs;
      void this.setTrackingMode(activeMode);
    }

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 360;
    const detSize = activeMode === "full_body" ? this.detSizeBody : this.detSizeHands;
    const scale = Math.min(detSize / vw, detSize / vh);
    const drawW = Math.max(1, Math.round(vw * scale));
    const drawH = Math.max(1, Math.round(vh * scale));
    const padX = Math.floor((detSize - drawW) / 2);
    const padY = Math.floor((detSize - drawH) / 2);

    const prepareInferenceCanvas = (): HTMLCanvasElement | null => {
      if (!this.mirrorCanvas) {
        this.mirrorCanvas = document.createElement("canvas");
      }
      if (this.mirrorCanvas.width !== detSize || this.mirrorCanvas.height !== detSize) {
        this.mirrorCanvas.width = detSize;
        this.mirrorCanvas.height = detSize;
      }
      const mCtx = this.mirrorCanvas.getContext("2d");
      if (!mCtx) return null;
      mCtx.save();
      mCtx.setTransform(1, 0, 0, 1, 0, 0);
      mCtx.fillStyle = "#000000";
      mCtx.fillRect(0, 0, detSize, detSize);
      mCtx.translate(mirrorHorizontally ? padX + drawW : padX, opts.invertY ? padY + drawH : padY);
      mCtx.scale(mirrorHorizontally ? -1 : 1, opts.invertY ? -1 : 1);
      mCtx.drawImage(video, 0, 0, drawW, drawH);
      mCtx.restore();
      return this.mirrorCanvas;
    };

    const unmapPoint = (p: { x: number; y: number; z?: number }): HandLandmarkPoint => ({
      x: Math.max(0.01, Math.min(0.99, (p.x * detSize - padX) / drawW)),
      y: Math.max(0.01, Math.min(0.99, (p.y * detSize - padY) / drawH)),
      z: p.z ?? 0,
    });

    if (activeMode === "full_body" && sharedPoseLandmarker) {
      const shouldInfer = shouldRunVideoInference(
        video.currentTime,
        this.lastVideoTime,
        nowMs,
        this.nextInferAt,
        this.lastInferWallMs
      );
      if (shouldInfer) {
        const roi = prepareInferenceCanvas();
        if (roi) {
          this.lastVideoTime = video.currentTime;
          this.lastInferWallMs = nowMs;
          const mpTs = Math.max(this.lastMpTimestamp + 1, Math.round(nowMs));
          this.lastMpTimestamp = mpTs;
          const tInferStart = performance.now();
          try {
            const res = sharedPoseLandmarker.detectForVideo(roi, mpTs);
            const inferDurationMs = performance.now() - tInferStart;
            this.detSizeBody = selectAdaptiveDetectionSize(this.detSizeBody, inferDurationMs, "full_body");
            this.nextInferAt =
              nowMs + computeAdaptiveInferenceIntervalMs(inferDurationMs, "full_body");
            const rawPose = res?.landmarks?.[0];
            if (rawPose && rawPose.length >= 25) {
              const unmappedPose = rawPose.map(unmapPoint);
              const stabilizedPose = stabilizePoseLandmarks(unmappedPose, this.prevPoseLandmarks);
              const pose = this.posePool.smooth(stabilizedPose, tSec);
              this.prevPoseLandmarks = pose;
              const cls = classifyPoseLandmarksGesture(pose);
              const cx = Math.max(0.01, Math.min(0.99, this.filterX.filter(cls.cursorX, tSec)));
              const cy = Math.max(0.01, Math.min(0.99, this.filterY.filter(cls.cursorY, tSec)));
              const spread = Math.max(0, Math.min(1, this.filterSpread.filter(cls.spreadFactor, tSec)));
              const stableGesture = this.temporalEngine.update(cls.gesture, cls.pinchDistance, cx, cy, nowMs);

              const dtMs = this.lastSampleAt > 0 ? Math.max(8, nowMs - this.lastSampleAt) : 16;
              this.vxPerMs = (cx - this.prevCx) / dtMs;
              this.vyPerMs = (cy - this.prevCy) / dtMs;
              this.prevCx = cx;
              this.prevCy = cy;
              this.lastSeenAt = nowMs;
              this.lastSampleAt = nowMs;

              drawBodySkeletonOverlay(ctx, canvas.width, canvas.height, pose, accentColor, stableGesture);

              const frame: HandTrackingFrame = {
                detected: true,
                engine: "mediapipe",
                trackingMode: "full_body",
                handedness: "both",
                cursorX: cx,
                cursorY: cy,
                pinchDistance: cls.pinchDistance,
                spreadFactor: spread,
                gesture: stableGesture,
                confidence: 0.95,
                landmarks: [],
                bodyLandmarks: pose,
                details: computePoseTrackingDetails(pose),
              };
              this.lastRealFrame = frame;
              return frame;
            }
          } catch {
            // fall through to LOST_KEEP continuity
          }
        }
      } else if (this.lastRealFrame?.bodyLandmarks && nowMs - this.lastSeenAt <= LOST_KEEP_MS) {
        drawBodySkeletonOverlay(
          ctx,
          canvas.width,
          canvas.height,
          this.lastRealFrame.bodyLandmarks,
          accentColor,
          this.lastRealFrame.gesture === "none" ? undefined : this.lastRealFrame.gesture
        );
        return this.lastRealFrame;
      }

      const lostMs = nowMs - this.lastSeenAt;
      if (this.lastRealFrame?.bodyLandmarks && lostMs > 0 && lostMs <= LOST_KEEP_MS) {
        const decay = Math.max(0.25, 1 - lostMs / LOST_KEEP_MS);
        drawBodySkeletonOverlay(
          ctx,
          canvas.width,
          canvas.height,
          this.lastRealFrame.bodyLandmarks,
          accentColor,
          this.lastRealFrame.gesture === "none" ? undefined : this.lastRealFrame.gesture
        );
        return {
          ...this.lastRealFrame,
          confidence: Number((0.9 * decay).toFixed(2)),
        };
      }

      this.lastRealFrame = null;
      this.posePool.reset();
      this.prevPoseLandmarks = null;
      this.temporalEngine.reset();
      return {
        detected: false,
        engine: "mediapipe",
        trackingMode: "full_body",
        handedness: "both",
        cursorX: this.prevCx,
        cursorY: this.prevCy,
        pinchDistance: 1,
        spreadFactor: 0.5,
        gesture: "none",
        confidence: 0,
        landmarks: [],
        bodyLandmarks: [],
      };
    }

    if (activeMode === "hands" && sharedHandLandmarker) {
      const shouldInfer = shouldRunVideoInference(
        video.currentTime,
        this.lastVideoTime,
        nowMs,
        this.nextInferAt,
        this.lastInferWallMs
      );
      if (shouldInfer) {
        const roi = prepareInferenceCanvas();
        if (roi) {
          this.lastVideoTime = video.currentTime;
          this.lastInferWallMs = nowMs;
          const mpTs = Math.max(this.lastMpTimestamp + 1, Math.round(nowMs));
          this.lastMpTimestamp = mpTs;
          const tInferStart = performance.now();
          try {
            const res = sharedHandLandmarker.detectForVideo(roi, mpTs);
            const inferDurationMs = performance.now() - tInferStart;
            this.detSizeHands = selectAdaptiveDetectionSize(this.detSizeHands, inferDurationMs, "hands");
            this.nextInferAt = nowMs + computeAdaptiveInferenceIntervalMs(inferDurationMs, "hands");

          const rawList: Array<Array<{ x: number; y: number; z?: number }>> = res?.landmarks || [];
          const validHands = rawList.filter((h) => Array.isArray(h) && h.length >= 21);
          if (validHands.length > 0) {
            const mappedHands = validHands.map((h) => h.map(unmapPoint));
            const rawSides = validHands.map((_, idx) => {
              const name = String(res?.handednesses?.[idx]?.[0]?.categoryName || (idx === 0 ? "Right" : "Left")).toLowerCase();
              return (name.includes("left") ? "left" : "right") as "left" | "right";
            });

            const assigned = assignDualHandTracks(mappedHands, rawSides, this.dualTrackState, nowMs);
            this.dualTrackState = assigned.nextState;
            const stabilizedPrimary = stabilizeHandLandmarks(assigned.primary, this.prevPrimaryLandmarks);
            const mappedPrimary = this.primaryHandPool.smooth(stabilizedPrimary, tSec);
            this.prevPrimaryLandmarks = mappedPrimary;

            let mappedSecondary = assigned.secondary;
            if (mappedSecondary && mappedSecondary.length >= 21) {
              const stabilizedSec = stabilizeHandLandmarks(mappedSecondary, this.prevSecondaryLandmarks);
              mappedSecondary = this.secondaryHandPool.smooth(stabilizedSec, tSec);
              this.prevSecondaryLandmarks = mappedSecondary;
              const p2 = mappedSecondary[9];
              this.filter2X.filter(p2.x, tSec);
              this.filter2Y.filter(p2.y, tSec);
            } else {
              this.filter2X.reset();
              this.filter2Y.reset();
              this.secondaryHandPool.reset();
              this.prevSecondaryLandmarks = null;
            }

            const handSide = assigned.primaryHandedness;
            const handedness: "left" | "right" | "both" = mappedSecondary ? "both" : handSide;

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
              drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, mappedSecondary, "#F59E0B", "HAND 2");
            }

            const frame: HandTrackingFrame = {
              detected: true,
              engine: "mediapipe",
              trackingMode: "hands",
              handedness,
              cursorX: cx,
              cursorY: cy,
              pinchDistance: cls.pinchDistance,
              spreadFactor: spread,
              gesture: stableGesture,
              confidence: 0.96,
              landmarks: mappedPrimary,
              secondHandLandmarks: mappedSecondary,
              details: computeHandTrackingDetails(mappedPrimary),
            };
            this.lastRealFrame = frame;
            return frame;
            }
          } catch {
            // fall through to LOST_KEEP prediction
          }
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
        if (this.lastRealFrame.secondHandLandmarks) {
          drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, this.lastRealFrame.secondHandLandmarks, "#F59E0B", "HAND 2");
        }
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
        if (predictedFrame.secondHandLandmarks) {
          drawHandSkeletonOverlay(ctx, canvas.width, canvas.height, predictedFrame.secondHandLandmarks, "#F59E0B", "HAND 2");
        }
        return predictedFrame;
      }

      this.lastRealFrame = null;
      this.dualTrackState = createInitialDualHandState();
      this.primaryHandPool.reset();
      this.secondaryHandPool.reset();
      this.prevPrimaryLandmarks = null;
      this.prevSecondaryLandmarks = null;
      this.temporalEngine.reset();
      return {
        detected: false,
        engine: "mediapipe",
        trackingMode: "hands",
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

    // Immediate optical skin/motion tracker runs on tiny 160x90 scratch canvas ONLY while MediaPipe loads or fails
    try {
      const optW = 160;
      const optH = 90;
      if (!this.opticalCanvas) {
        this.opticalCanvas = document.createElement("canvas");
        this.opticalCanvas.width = optW;
        this.opticalCanvas.height = optH;
      }
      const oCtx = this.opticalCanvas.getContext("2d", { willReadFrequently: true });
      if (!oCtx) return null;
      oCtx.save();
      oCtx.setTransform(1, 0, 0, 1, 0, 0);
      oCtx.translate(mirrorHorizontally ? optW : 0, opts.invertY ? optH : 0);
      oCtx.scale(mirrorHorizontally ? -1 : 1, opts.invertY ? -1 : 1);
      oCtx.drawImage(video, 0, 0, optW, optH);
      oCtx.restore();
      const img = oCtx.getImageData(0, 0, optW, optH);
      const res = analyzeSkinMotionFrame(
        img.data,
        optW,
        optH,
        this.prevLuma,
        this.prevCx,
        this.prevCy,
        2
      );
      this.prevLuma = res.nextLuma;
      if (!res.detected) {
        return {
          detected: false,
          engine: "optical_fallback",
          trackingMode: activeMode,
          handedness: activeMode === "full_body" ? "both" : "right",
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
        trackingMode: activeMode,
        handedness: activeMode === "full_body" ? "both" : "right",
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
    this.opticalCanvas = null;
    this.lastRealFrame = null;
    this.dualTrackState = createInitialDualHandState();
    // Keep shared MediaPipe WASM models warm across panel closes & mode switches
    // so reopening Hand Tracking or Full Body Tracking is instantaneous.
  }
}

export function releaseSharedTrackers(): void {
  try {
    sharedHandLandmarker?.close?.();
  } catch {
    // ignore
  }
  try {
    sharedPoseLandmarker?.close?.();
  } catch {
    // ignore
  }
  sharedHandLandmarker = null;
  sharedPoseLandmarker = null;
  sharedFilesetResolver = null;
  preferredHandDelegate = null;
  preferredPoseDelegate = null;
}
