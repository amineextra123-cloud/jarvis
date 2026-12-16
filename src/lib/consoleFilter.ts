export type ConsoleRouteLevel = "info" | "warn" | "error";

const BENIGN_MEDIAPIPE_INFO_PATTERNS: RegExp[] = [
  /INFO:\s*Created TensorFlow Lite XNNPACK delegate/i,
  /^I\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+.*(?:gl_context|tflite|xnnpack|mediapipe)/i,
  /^Graph (?:successfully started running|finished closing successfully)\.?$/i,
  /^Successfully destroyed WebGL context/i,
  /Feedback manager requires a model/i,
];

const BENIGN_MEDIAPIPE_WARN_PATTERNS: RegExp[] = [
  /^W\d{4}\s+\d{2}:\d{2}:\d{2}\.\d+.*(?:gl_context|OpenGL error checking is disabled|landmark_projection_calculator|NORM_RECT|tflite|xnnpack|mediapipe)/i,
  /Using NORM_RECT without IMAGE_DIMENSIONS/i,
];

function serializeConsoleArg(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  try {
    return String(arg);
  } catch {
    return "";
  }
}

export function classifyMediaPipeStderr(args: unknown[]): ConsoleRouteLevel {
  const joined = args.map(serializeConsoleArg).join(" ").trim();
  if (!joined) return "error";
  for (const re of BENIGN_MEDIAPIPE_INFO_PATTERNS) {
    if (re.test(joined)) return "info";
  }
  for (const re of BENIGN_MEDIAPIPE_WARN_PATTERNS) {
    if (re.test(joined)) return "warn";
  }
  return "error";
}

let mediaPipeFilterInstalled = false;

export function installMediaPipeLogFilter(): void {
  if (mediaPipeFilterInstalled || typeof console === "undefined") return;
  mediaPipeFilterInstalled = true;

  const originalError = console.error.bind(console);
  const originalWarn = console.warn.bind(console);
  const originalInfo = (console.info || console.log).bind(console);

  console.error = (...args: unknown[]) => {
    const level = classifyMediaPipeStderr(args);
    if (level === "info") {
      originalInfo(...args);
      return;
    }
    if (level === "warn") {
      originalWarn(...args);
      return;
    }
    originalError(...args);
  };
}
