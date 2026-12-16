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

  // 1. Suppress isolated single-frame teleport spikes on joints when the palm barely moved
  if (prev && prev.length >= 21 && palmMove < 0.22 * palmScale) {
    const maxJointJump = 0.65 * palmScale;
    for (let i = 1; i < 21; i++) {
      const dx = out[i].x - prev[i].x;
      const dy = out[i].y - prev[i].y;
      if (Math.hypot(dx, dy) > maxJointJump) {
        out[i] = {
          x: Math.max(0.01, Math.min(0.99, prev[i].x * 0.8 + out[i].x * 0.2)),
          y: Math.max(0.01, Math.min(0.99, prev[i].y * 0.8 + out[i].y * 0.2)),
          z: prev[i].z * 0.8 + out[i].z * 0.2,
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
    if (torsoMove < 0.12) {
      for (let i = 0; i < out.length; i++) {
        const jump = Math.hypot(out[i].x - prev[i].x, out[i].y - prev[i].y);
        if (jump > 0.34) {
          out[i] = {
            x: Math.max(0.01, Math.min(0.99, prev[i].x * 0.78 + out[i].x * 0.22)),
            y: Math.max(0.01, Math.min(0.99, prev[i].y * 0.78 + out[i].y * 0.22)),
            z: prev[i].z * 0.78 + out[i].z * 0.22,
          };
        }
      }
    }
  }
  return out;
}

export class LandmarkSmootherPool {
  private filters: Array<[OneEuroFilter, OneEuroFilter, OneEuroFilter]>;

  constructor(count: number, minCutoff = 2.2, beta = 0.16) {
    this.filters = Array.from({ length: count }, () => [
      new OneEuroFilter(minCutoff, beta),
      new OneEuroFilter(minCutoff, beta),
      new OneEuroFilter(minCutoff * 0.85, beta * 0.6),
    ]);
  }

  configure(minCutoff: number, beta: number) {
    const mc = Math.max(1.2, minCutoff);
    const b = Math.max(0.06, beta);
    for (const [fx, fy, fz] of this.filters) {
      fx.configure(mc, b);
      fy.configure(mc, b);
      fz.configure(mc * 0.85, b * 0.6);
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
  const floor = mode === "full_body" ? 38 : 28;
  const ceiling = 140;
  const safeInfer = Number.isFinite(inferenceMs) && inferenceMs > 0 ? inferenceMs : 0;
  return Math.min(ceiling, Math.max(floor, Math.round(safeInfer * 1.45)));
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

  const details = computeHandTrackingDetails(landmarks);

  if ((label || details) && landmarks[0]) {
    ctx.shadowBlur = 0;
    ctx.font = "600 10px JetBrains Mono, monospace";
    ctx.fillStyle = accentColor;
    const summary = details
      ? `${(label || "HAND").toUpperCase()} · ${details.fingerCount}/5 · ${details.wristRollDeg}°`
      : (label || "").toUpperCase();
    ctx.fillText(
      summary,
      Math.max(6, landmarks[0].x * width - 36),
      Math.min(height - 8, landmarks[0].y * height + 18)
    );
  }
  ctx.restore();
}

export function drawBodySkeletonOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  landmarks: HandLandmarkPoint[],
  accentColor = "#00E5FF",
  label?: string
) {
  if (landmarks.length < 25) return;
  ctx.save();
  ctx.strokeStyle = accentColor;
  ctx.lineWidth = 2.25;
  ctx.shadowColor = accentColor;
  ctx.shadowBlur = 8;

  for (const [a, b] of POSE_SKELETON_CONNECTIONS) {
    const pa = landmarks[a];
    const pb = landmarks[b];
    if (!pa || !pb) continue;
    ctx.beginPath();
    ctx.moveTo(pa.x * width, pa.y * height);
    ctx.lineTo(pb.x * width, pb.y * height);
    ctx.stroke();
  }

  // Head HUD ring around nose landmark
  if (landmarks[0]) {
    ctx.beginPath();
    ctx.arc(landmarks[0].x * width, landmarks[0].y * height, Math.max(8, height * 0.045), 0, Math.PI * 2);
    ctx.strokeStyle = `${accentColor}aa`;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }

  for (let i = 0; i < landmarks.length; i++) {
    if (
      i !== 0 &&
      i !== 11 &&
      i !== 12 &&
      i !== 13 &&
      i !== 14 &&
      i !== 15 &&
      i !== 16 &&
      i !== 23 &&
      i !== 24 &&
      i !== 25 &&
      i !== 26 &&
      i !== 27 &&
      i !== 28
    ) {
      continue;
    }
    const p = landmarks[i];
    const isWrist = i === 15 || i === 16;
    ctx.fillStyle = isWrist ? "#F59E0B" : "#E0F2FE";
    ctx.beginPath();
    ctx.arc(p.x * width, p.y * height, isWrist ? 5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  const poseDetails = computePoseTrackingDetails(landmarks);
  if ((label || poseDetails) && landmarks[23] && landmarks[24]) {
    const cx = ((landmarks[23].x + landmarks[24].x) * 0.5) * width;
    const cy = Math.min(height - 8, ((landmarks[23].y + landmarks[24].y) * 0.5) * height + 18);
    ctx.shadowBlur = 0;
    ctx.font = "600 10px JetBrains Mono, monospace";
    ctx.fillStyle = accentColor;
    const postureStr = poseDetails
      ? ` · ELB ${poseDetails.leftElbowDeg}°/${poseDetails.rightElbowDeg}° · LEAN ${poseDetails.torsoLeanDeg}°`
      : "";
    ctx.fillText(`BODY: ${(label || "READY").toUpperCase()}${postureStr}`, Math.max(6, cx - 72), cy);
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
  // Allow live webcam streams to infer smoothly even when video.currentTime stalls or steps slowly
  return nowMs - lastInferWallMs >= 34;
}

export class RealtimeWebcamHandTracker {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private visionModule: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private filesetResolver: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private handLandmarker: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private poseLandmarker: any = null;
  private trackingMode: VisionTrackingMode = "hands";
  private minConfidence = 0.55;
  private poseInitPromise: Promise<void> | null = null;
  private handInitPromise: Promise<void> | null = null;

  private engineMode: "mediapipe" | "optical_fallback" = "optical_fallback";
  private initStarted = false;
  private initInFlight = false;
  private lastInitAttemptAt = 0;
  private disposed = false;
  private lastVideoTime = -1;
  private lastInferWallMs = 0;
  private lastMpTimestamp = 0;
  private nextInferAt = 0;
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
  private filterX = new OneEuroFilter(1.8, 0.12);
  private filterY = new OneEuroFilter(1.8, 0.12);
  private filter2X = new OneEuroFilter(1.8, 0.12);
  private filter2Y = new OneEuroFilter(1.8, 0.12);
  private filterSpread = new OneEuroFilter(1.6, 0.08);
  private primaryHandPool = new LandmarkSmootherPool(21, 2.4, 0.18);
  private secondaryHandPool = new LandmarkSmootherPool(21, 2.4, 0.18);
  private posePool = new LandmarkSmootherPool(33, 2.0, 0.14);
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
    if (this.filesetResolver) return true;
    const { installMediaPipeLogFilter } = await import("./consoleFilter");
    installMediaPipeLogFilter();
    if (!this.visionModule) {
      this.visionModule = await import("@mediapipe/tasks-vision");
    }
    const wasmRoots = [
      "/wasm/mediapipe",
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/wasm",
    ];
    for (const wasmRoot of wasmRoots) {
      try {
        this.filesetResolver = await RealtimeWebcamHandTracker.withTimeout(
          this.visionModule.FilesetResolver.forVisionTasks(wasmRoot),
          12000,
          "WASM fileset"
        );
        if (this.filesetResolver) return true;
      } catch {
        this.filesetResolver = null;
      }
      if (this.disposed) return false;
    }
    return false;
  }

  private async ensureHandLandmarker(): Promise<void> {
    if (this.handLandmarker || this.disposed) return;
    if (this.handInitPromise) return this.handInitPromise;
    this.handInitPromise = (async () => {
      const ok = await this.ensureFileset();
      if (!ok || this.disposed) return;
      const conf = Math.max(0.32, Math.min(0.55, this.minConfidence * 0.68));
      const modelCandidates = [
        "/models/hand_landmarker.task",
        "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
      ];
      for (const modelUrl of modelCandidates) {
        for (const delegate of ["GPU", "CPU"] as const) {
          try {
            const timeoutMs = delegate === "GPU" ? 3500 : 12000;
            this.handLandmarker = await RealtimeWebcamHandTracker.withTimeout(
              this.visionModule.HandLandmarker.createFromOptions(this.filesetResolver, {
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
            return;
          } catch {
            this.handLandmarker = null;
          }
        }
      }
    })();
    try {
      await this.handInitPromise;
    } finally {
      this.handInitPromise = null;
    }
  }

  private async ensurePoseLandmarker(): Promise<void> {
    if (this.poseLandmarker || this.disposed) return;
    if (this.poseInitPromise) return this.poseInitPromise;
    this.poseInitPromise = (async () => {
      const ok = await this.ensureFileset();
      if (!ok || this.disposed) return;
      const conf = Math.max(0.30, Math.min(0.55, this.minConfidence * 0.68));
      const modelCandidates = [
        "/models/pose_landmarker_lite.task",
        "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
      ];
      for (const modelUrl of modelCandidates) {
        for (const delegate of ["GPU", "CPU"] as const) {
          try {
            const timeoutMs = delegate === "GPU" ? 3500 : 12000;
            this.poseLandmarker = await RealtimeWebcamHandTracker.withTimeout(
              this.visionModule.PoseLandmarker.createFromOptions(this.filesetResolver, {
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
            return;
          } catch {
            this.poseLandmarker = null;
          }
        }
      }
    })();
    try {
      await this.poseInitPromise;
    } finally {
      this.poseInitPromise = null;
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
      if (mode === "full_body") {
        await this.ensurePoseLandmarker();
      } else {
        await this.ensureHandLandmarker();
      }

      if (this.disposed) {
        this.dispose();
        return this.engineMode;
      }
      this.engineMode =
        (mode === "full_body" ? this.poseLandmarker : this.handLandmarker)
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
    if (mode === "full_body" && !this.poseLandmarker) {
      this.initInFlight = true;
      await this.ensurePoseLandmarker();
      this.initInFlight = false;
    } else if (mode === "hands" && !this.handLandmarker) {
      this.initInFlight = true;
      await this.ensureHandLandmarker();
      this.initInFlight = false;
    }
    this.engineMode =
      (mode === "full_body" ? this.poseLandmarker : this.handLandmarker)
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
    const mc = Math.max(1.5, minCutoff);
    const b = Math.max(0.08, beta);
    this.filterX.configure(mc, b);
    this.filterY.configure(mc, b);
    this.filter2X.configure(mc, b);
    this.filter2Y.configure(mc, b);
    this.filterSpread.configure(Math.max(1.3, minCutoff), Math.max(0.05, beta));
    this.primaryHandPool.configure(mc * 1.18, b * 1.35);
    this.secondaryHandPool.configure(mc * 1.18, b * 1.35);
    this.posePool.configure(mc * 1.05, b * 1.1);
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

    // Square 320x320 GPU-backed canvas ROI prevents MediaPipe NORM_RECT warnings and avoids software CPU readbacks
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 360;
    const detSize = 320;
    const scale = Math.min(detSize / vw, detSize / vh);
    const drawW = Math.max(1, Math.round(vw * scale));
    const drawH = Math.max(1, Math.round(vh * scale));
    const padX = Math.floor((detSize - drawW) / 2);
    const padY = Math.floor((detSize - drawH) / 2);

    if (!this.mirrorCanvas) {
      this.mirrorCanvas = document.createElement("canvas");
    }
    if (this.mirrorCanvas.width !== detSize || this.mirrorCanvas.height !== detSize) {
      this.mirrorCanvas.width = detSize;
      this.mirrorCanvas.height = detSize;
    }
    const mCtx = this.mirrorCanvas.getContext("2d");
    if (!mCtx) return null;

    const mirrorHorizontally = !opts.invertX;
    mCtx.save();
    mCtx.setTransform(1, 0, 0, 1, 0, 0);
    mCtx.fillStyle = "#000000";
    mCtx.fillRect(0, 0, detSize, detSize);
    mCtx.translate(mirrorHorizontally ? padX + drawW : padX, opts.invertY ? padY + drawH : padY);
    mCtx.scale(mirrorHorizontally ? -1 : 1, opts.invertY ? -1 : 1);
    mCtx.drawImage(video, 0, 0, drawW, drawH);
    mCtx.restore();

    const unmapPoint = (p: { x: number; y: number; z?: number }): HandLandmarkPoint => ({
      x: Math.max(0.01, Math.min(0.99, (p.x * detSize - padX) / drawW)),
      y: Math.max(0.01, Math.min(0.99, (p.y * detSize - padY) / drawH)),
      z: p.z ?? 0,
    });

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(this.mirrorCanvas, padX, padY, drawW, drawH, 0, 0, canvas.width, canvas.height);

    const nowMs = performance.now();
    const tSec = nowMs / 1000;
    const activeMode = this.trackingMode;

    // Auto-recover if MediaPipe hasn't initialized yet or previously timed out transiently
    const activeLandmarkerMissing =
      activeMode === "full_body" ? !this.poseLandmarker : !this.handLandmarker;
    if (activeLandmarkerMissing && !this.initInFlight && nowMs - this.lastInitAttemptAt >= 8000) {
      this.lastInitAttemptAt = nowMs;
      void this.setTrackingMode(activeMode);
    }

    if (activeMode === "full_body" && this.poseLandmarker) {
      const shouldInfer = shouldRunVideoInference(
        video.currentTime,
        this.lastVideoTime,
        nowMs,
        this.nextInferAt,
        this.lastInferWallMs
      );
      if (shouldInfer) {
        this.lastVideoTime = video.currentTime;
        this.lastInferWallMs = nowMs;
        const mpTs = Math.max(this.lastMpTimestamp + 1, Math.round(nowMs));
        this.lastMpTimestamp = mpTs;
        const tInferStart = performance.now();
        try {
          const res = this.poseLandmarker.detectForVideo(this.mirrorCanvas, mpTs);
          const inferDurationMs = performance.now() - tInferStart;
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

    if (activeMode === "hands" && this.handLandmarker) {
      const shouldInfer = shouldRunVideoInference(
        video.currentTime,
        this.lastVideoTime,
        nowMs,
        this.nextInferAt,
        this.lastInferWallMs
      );
      if (shouldInfer) {
        this.lastVideoTime = video.currentTime;
        this.lastInferWallMs = nowMs;
        const mpTs = Math.max(this.lastMpTimestamp + 1, Math.round(nowMs));
        this.lastMpTimestamp = mpTs;
        const tInferStart = performance.now();
        try {
          const res = this.handLandmarker.detectForVideo(this.mirrorCanvas, mpTs);
          const inferDurationMs = performance.now() - tInferStart;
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
      oCtx.drawImage(this.mirrorCanvas, padX, padY, drawW, drawH, 0, 0, optW, optH);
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
    try {
      this.handLandmarker?.close?.();
    } catch {
      // ignore
    }
    try {
      this.poseLandmarker?.close?.();
    } catch {
      // ignore
    }
    this.handLandmarker = null;
    this.poseLandmarker = null;
    this.filesetResolver = null;
  }
}
