export const OFFICIAL_MODEL_AVATAR_MAP: Array<{ pattern: RegExp; file: string; family: string }> = [
  { pattern: /\bqwen\b|qwen\d|qwen2\.5|qwq/i, file: "qwen.jpg", family: "Qwen" },
  { pattern: /deepseek/i, file: "deepseek.png", family: "DeepSeek" },
  { pattern: /gemma|google\/gemma|codegemma/i, file: "gemma.png", family: "Gemma" },
  { pattern: /llama|meta-llama|codellama|dolphin.*llama|tinyllama/i, file: "llama.png", family: "Llama" },
  { pattern: /mistral|mixtral|codestral|ministral|devstral|mathstral|pixtral/i, file: "mistral.png", family: "Mistral" },
  { pattern: /\bphi[-_.\s]?[1-9]|microsoft\/phi/i, file: "phi.png", family: "Phi" },
  { pattern: /smollm|smolvlm|huggingface|zephyr/i, file: "smollm.png", family: "SmolLM" },
  { pattern: /nvidia|nemotron/i, file: "nvidia.png", family: "NVIDIA" },
  { pattern: /cohere|aya-|c4ai|command-r/i, file: "cohere.png", family: "Cohere" },
  { pattern: /\byi[-_.\s]?\d|01-ai/i, file: "yi.png", family: "Yi" },
  { pattern: /allenai|olmo|tulu/i, file: "allenai.png", family: "AllenAI" },
  { pattern: /bigcode|starcoder/i, file: "bigcode.png", family: "BigCode" },
];

export function resolveOfficialModelAvatarFile(
  author?: string,
  modelId?: string,
  tags?: string[]
): { file: string; family: string } | null {
  const pickEarliest = (text: string): { file: string; family: string } | null => {
    let best: { file: string; family: string; idx: number } | null = null;
    for (const entry of OFFICIAL_MODEL_AVATAR_MAP) {
      const m = entry.pattern.exec(text);
      if (m && (best === null || m.index < best.idx)) {
        best = { file: entry.file, family: entry.family, idx: m.index };
      }
    }
    return best ? { file: best.file, family: best.family } : null;
  };

  const repoSlug = (modelId || "").split("/").pop() || modelId || "";
  const repoMatch = pickEarliest(repoSlug);
  if (repoMatch) return repoMatch;

  const fullHaystack = `${author || ""} ${modelId || ""} ${(tags || []).join(" ")}`.trim();
  return pickEarliest(fullHaystack);
}

export function resolveModelAvatarUrl(
  author?: string,
  modelId?: string,
  tags?: string[]
): string | undefined {
  const official = resolveOfficialModelAvatarFile(author, modelId, tags);
  if (official) {
    return `/assets/models/${official.file}`;
  }
  if (!author && !modelId) return undefined;
  return `/api/models/avatar?author=${encodeURIComponent(author || "")}&model=${encodeURIComponent(modelId || "")}`;
}

export function renderModelMonogramSvg(author?: string, title?: string): string {
  const label = (author || title || "AI").trim();
  const clean = label.replace(/[^a-zA-Z0-9]/g, "");
  const initials = (clean.slice(0, 2) || "AI").toUpperCase();
  let hash = 0;
  for (let i = 0; i < label.length; i++) {
    hash = (hash * 31 + label.charCodeAt(i)) >>> 0;
  }
  const palettes: Array<[string, string, string]> = [
    ["#0f172a", "#38bdf8", "#e0f2fe"],
    ["#18181b", "#a78bfa", "#f3e8ff"],
    ["#09090b", "#2dd4bf", "#ccfbf1"],
    ["#111827", "#fbbf24", "#fef3c7"],
    ["#171717", "#60a5fa", "#dbeafe"],
  ];
  const [bg, ring, fg] = palettes[hash % palettes.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="28" fill="${bg}"/>
  <rect x="6" y="6" width="116" height="116" rx="22" fill="none" stroke="${ring}" stroke-opacity="0.55" stroke-width="3"/>
  <circle cx="64" cy="64" r="42" fill="${ring}" fill-opacity="0.1"/>
  <text x="64" y="75" text-anchor="middle" fill="${fg}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="38" font-weight="700" letter-spacing="2">${initials}</text>
</svg>`;
}
