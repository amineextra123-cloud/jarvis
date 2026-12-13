import type { InferenceTier, RoutingMode, ToolDescriptor } from "../types/jarvis";

export interface RoutingInput {
  mode: RoutingMode;
  prompt: string;
  historyCount: number;
  hasAttachments: boolean;
  localAvailable: boolean;
  localSupportsVision: boolean;
  cloudAvailable: boolean; // true when API key is configured on server
  networkOnline?: boolean; // true when Wi-Fi / internet is connected
}

export interface RoutingExplanation {
  tier: InferenceTier;
  reason: string;
}

/**
 * Automatic Mode ("hybrid_auto") Routing Rule:
 * 1. Online (Wi-Fi connected) + API key configured -> use cloud API key (tier_2_cloud).
 * 2. No API key configured -> use selected local AI model (tier_1_local).
 * 3. API key configured + completely offline -> automatically fall back to offline local AI model (tier_1_local).
 */
export function selectInferenceTierWithReason(input: RoutingInput): RoutingExplanation {
  const isOnline = input.networkOnline !== false;

  if (input.mode === "offline_only") {
    return {
      tier: "tier_1_local",
      reason: "Offline Only mode active — strictly routed to local AI engine.",
    };
  }

  if (input.mode === "online_only") {
    if (!input.cloudAvailable || !isOnline) {
      return {
        tier: "tier_1_local",
        reason: !isOnline
          ? "Network offline — falling back to local offline AI model."
          : "No cloud API key detected — falling back to local AI model.",
      };
    }
    return {
      tier: "tier_2_cloud",
      reason: "Online Only mode active — routed via Google AI Studio API key.",
    };
  }

  // Automatic Mode ("hybrid_auto")
  if (!input.cloudAvailable) {
    return {
      tier: "tier_1_local",
      reason: "Automatic Mode: No API key configured — using selected local AI model.",
    };
  }

  if (!isOnline) {
    return {
      tier: "tier_1_local",
      reason: "Automatic Mode: Offline detected — running locally via offline AI model.",
    };
  }

  return {
    tier: "tier_2_cloud",
    reason: "Automatic Mode: Wi-Fi connected & API key active — using Google AI Studio cloud model.",
  };
}

export function selectInferenceTier(input: RoutingInput): InferenceTier {
  return selectInferenceTierWithReason(input).tier;
}

export function isHologramPrompt(prompt: string): { matched: boolean; subject: string } {
  const trimmed = prompt.trim();
  const re =
    /(?:give me|show me|render|build|generate|create|open|display|project|load|enter(?:\s+(?:to|into))?|switch\s+to)\s+(?:a|an|the)?\s*(?:3d\s+)?(?:detailed\s+)?hologram(?:\s+mode)?(?:\s+of|\s+for)?\s*(.*)/i;
  const match = re.exec(trimmed);
  if (match) {
    let subject = (match[1] || "")
      .replace(/[.?!]+$/, "")
      .replace(/^(?:mode|the|a|an)\s+/i, "")
      .trim();
    if (/^(?:mode|this|that|the|my|our)?\s*(?:project)?$/i.test(subject)) {
      subject = "";
    }
    return { matched: true, subject };
  }
  if (/\bhologram\b/i.test(trimmed)) {
    return { matched: true, subject: "" };
  }
  return { matched: false, subject: "" };
}

export function extractHermesToolCalls(text: string): Array<{ name: string; arguments: Record<string, unknown> }> {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const regex = /<tool_call>\s*(\{[\s\S]*?\})\s*<\/tool_call>/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]) as { name?: unknown; arguments?: unknown };
      if (typeof parsed.name === "string" && parsed.name.trim()) {
        let args: Record<string, unknown> = {};
        if (typeof parsed.arguments === "string") {
          args = JSON.parse(parsed.arguments) as Record<string, unknown>;
        } else if (parsed.arguments && typeof parsed.arguments === "object") {
          args = parsed.arguments as Record<string, unknown>;
        }
        calls.push({ name: parsed.name.trim(), arguments: args });
      }
    } catch {
      // Ignore malformed JSON blocks
    }
  }
  return calls;
}

export function sanitizeJsonSchemaForGemini(schema: Record<string, unknown> | undefined): Record<string, unknown> {
  const base: Record<string, unknown> = schema ? { ...schema } : { type: "object", properties: {} };
  delete base.$schema;
  delete base.additionalProperties;
  if (!base.type) {
    base.type = "object";
  }
  if (base.properties && typeof base.properties === "object") {
    const cleanProps: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(base.properties as Record<string, unknown>)) {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const sub = { ...(val as Record<string, unknown>) };
        delete sub.$schema;
        delete sub.additionalProperties;
        cleanProps[key] = sub;
      } else {
        cleanProps[key] = val;
      }
    }
    base.properties = cleanProps;
  }
  return base;
}

export function mcpToolToUnifiedDescriptor(
  serverName: string,
  tool: { name: string; description?: string; inputSchema?: Record<string, unknown> }
): ToolDescriptor {
  return {
    name: `mcp_${serverName.replace(/[^a-zA-Z0-9_]/g, "_")}_${tool.name}`,
    description: `[MCP:${serverName}] ${tool.description || tool.name}`,
    category: "mcp_plugin",
    risk_tier: "T2",
    parameters: tool.inputSchema || { type: "object", properties: {} },
    source: `mcp:${serverName}`,
    enabled: true,
  };
}

export interface GeminiContentTurn {
  role: "user" | "model";
  parts: Array<Record<string, unknown>>;
}

/**
 * Sanitizes persisted chat history into valid Gemini `contents`:
 * - Keeps only non-empty user/assistant messages (up to `maxTurns`).
 * - Truncates older bulky responses (>2400 chars) while keeping the latest 4 messages full.
 * - Drops leading model turns so conversation always starts with a `user` message.
 * - Merges consecutive same-role messages so Gemini always receives strict alternating turns.
 */
export function buildGeminiConversationContents(
  history: Array<{ role: string; content: string }>,
  maxTurns = 14
): GeminiContentTurn[] {
  const recent = history
    .filter((h) => (h.role === "user" || h.role === "assistant") && String(h.content || "").trim().length > 0)
    .slice(-Math.max(2, maxTurns));

  const merged: Array<{ role: "user" | "model"; text: string }> = [];
  const keepFullFrom = Math.max(0, recent.length - 4);

  for (let i = 0; i < recent.length; i++) {
    const item = recent[i];
    const role: "user" | "model" = item.role === "assistant" ? "model" : "user";
    let text = String(item.content || "").trim();
    if (i < keepFullFrom && text.length > 2400) {
      text = `${text.slice(0, 2400)}\n...[truncated]`;
    }
    if (merged.length === 0 && role === "model") {
      continue;
    }
    const last = merged[merged.length - 1];
    if (last && last.role === role) {
      last.text = `${last.text}\n\n${text}`;
    } else {
      merged.push({ role, text });
    }
  }

  return merged.map((m) => ({
    role: m.role,
    parts: [{ text: m.text }],
  }));
}

export interface ParsedGithubRepoRef {
  owner: string;
  repo: string;
  fullName: string;
  ref?: string;
  path?: string;
}

/**
 * Parses a GitHub repository reference from `owner/repo` or `https://github.com/owner/repo(/blob|tree/ref/path)`.
 */
export function parseGithubRepoRef(raw: string): ParsedGithubRepoRef | null {
  const input = String(raw || "").trim().replace(/^git\+/, "").replace(/\.git$/i, "");
  if (!input) return null;

  if (/^https?:\/\//i.test(input) || input.toLowerCase().startsWith("github.com/")) {
    try {
      const urlStr = /^https?:\/\//i.test(input) ? input : `https://${input}`;
      const u = new URL(urlStr);
      if (!/^(?:www\.)?github\.com$/i.test(u.hostname)) return null;
      const segs = u.pathname.split("/").filter(Boolean);
      if (segs.length < 2) return null;
      const owner = segs[0];
      const repo = segs[1].replace(/\.git$/i, "");
      if (!/^[a-zA-Z0-9_.-]+$/.test(owner) || !/^[a-zA-Z0-9_.-]+$/.test(repo)) return null;
      let ref: string | undefined;
      let filePath: string | undefined;
      if ((segs[2] === "blob" || segs[2] === "tree") && segs.length >= 4) {
        ref = segs[3];
        if (segs.length > 4) {
          filePath = segs.slice(4).join("/");
        }
      }
      return { owner, repo, fullName: `${owner}/${repo}`, ref, path: filePath };
    } catch {
      return null;
    }
  }

  const shortMatch = input.match(/^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)(?:\/(.+))?$/);
  if (!shortMatch) return null;
  return {
    owner: shortMatch[1],
    repo: shortMatch[2],
    fullName: `${shortMatch[1]}/${shortMatch[2]}`,
    path: shortMatch[3] || undefined,
  };
}

