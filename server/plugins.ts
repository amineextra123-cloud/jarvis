import fs from "node:fs";
import path from "node:path";
import type { InstalledPluginRecord } from "../src/types/jarvis.ts";
import type { McpManager } from "./mcp.ts";
import { PLUGINS_DIR, type JarvisStorage } from "./storage.ts";

export interface DroppedPluginFile {
  relPath: string;
  content: string;
}

const ALLOWED_MCP_COMMANDS = new Set(["node", "npx", "python3", "python", "uvx"]);

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 64);
  return cleaned || fallback;
}

function parseFrontmatter(md: string): { meta: Record<string, string>; body: string } {
  const m = md.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: md.trim() };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx > 0) {
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (k && v) meta[k] = v;
    }
  }
  return { meta, body: m[2].trim() };
}

function isAllowedHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    if (
      h === "localhost" ||
      h === "127.0.0.1" ||
      h === "169.254.169.254" ||
      h.startsWith("10.") ||
      h.startsWith("192.168.") ||
      h.endsWith(".internal")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractPluginMetadataFromFiles(files: DroppedPluginFile[]): {
  suggestedId: string;
  name: string;
  version: string;
  description: string;
  sourceType: InstalledPluginRecord["source_type"];
  skillsCount: number;
  commandsCount: number;
  promptInstructions: string;
  mcpConfigs: Array<{ name: string; transport: "stdio" | "http"; command: string; args: string[]; url: string }>;
} {
  let name = "";
  let version = "1.0.0";
  let description = "";
  let sourceType: InstalledPluginRecord["source_type"] = "script_tool";
  let skillsCount = 0;
  let commandsCount = 0;
  const instructionBlocks: string[] = [];
  const mcpConfigs: Array<{ name: string; transport: "stdio" | "http"; command: string; args: string[]; url: string }> =
    [];

  // Derive default folder/root name if uploaded as folder/file
  const firstParts = files[0]?.relPath.replace(/\\/g, "/").split("/").filter(Boolean) || [];
  const rootHint =
    firstParts.length > 1
      ? firstParts[0]
      : (firstParts[0] || "custom-plugin").replace(/\.[a-z0-9]+$/i, "");

  for (const f of files) {
    const norm = f.relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const base = path.basename(norm);
    const lowerBase = base.toLowerCase();
    const content = String(f.content || "");

    // 1. Claude Code plugin.json manifest
    if (norm.endsWith(".claude-plugin/plugin.json") || lowerBase === "plugin.json") {
      try {
        const parsed = JSON.parse(content) as Record<string, unknown>;
        if (typeof parsed.name === "string" && parsed.name.trim()) name = parsed.name.trim();
        if (typeof parsed.version === "string" && parsed.version.trim()) version = parsed.version.trim();
        if (typeof parsed.description === "string" && parsed.description.trim()) {
          description = parsed.description.trim();
        }
        sourceType = "claude_plugin";
      } catch {
        // Ignore malformed JSON snippet
      }
      continue;
    }

    // 2. .mcp.json or MCP server JSON manifests
    if (lowerBase === ".mcp.json" || lowerBase === "mcp.json" || lowerBase.endsWith(".json")) {
      try {
        const parsed = JSON.parse(content) as {
          mcpServers?: Record<string, { command?: string; args?: unknown; url?: string; transport?: string }>;
        };
        if (parsed && typeof parsed.mcpServers === "object" && parsed.mcpServers) {
          sourceType = sourceType === "claude_plugin" ? "claude_plugin" : "mcp_config";
          for (const [srvName, srv] of Object.entries(parsed.mcpServers)) {
            if (!srv || typeof srv !== "object") continue;
            if (typeof srv.url === "string" && isAllowedHttpUrl(srv.url)) {
              mcpConfigs.push({
                name: srvName,
                transport: "http",
                command: "",
                args: [],
                url: srv.url.trim(),
              });
            } else if (typeof srv.command === "string" && ALLOWED_MCP_COMMANDS.has(srv.command.trim())) {
              mcpConfigs.push({
                name: srvName,
                transport: "stdio",
                command: srv.command.trim(),
                args: Array.isArray(srv.args) ? srv.args.map(String) : [],
                url: "",
              });
            }
          }
          if (!name && lowerBase !== ".mcp.json") {
            name = base.replace(/\.json$/i, "");
          }
        }
      } catch {
        // Not MCP JSON
      }
      continue;
    }

    // 3. SKILL.md
    if (lowerBase === "skill.md" || lowerBase.endsWith(".skill.md")) {
      skillsCount++;
      if (sourceType === "script_tool") sourceType = "skill_md";
      const { meta, body } = parseFrontmatter(content);
      if (!name && meta.name) name = meta.name;
      if (!description && meta.description) description = meta.description;
      const skillTitle = meta.name || path.basename(path.dirname(norm)) || base;
      if (body) {
        instructionBlocks.push(`Skill [${skillTitle}]:\n${body.slice(0, 2200)}`);
      }
      continue;
    }

    // 4. commands/*.md or generic .md prompt instructions
    if (norm.includes("/commands/") && lowerBase.endsWith(".md")) {
      commandsCount++;
      if (sourceType === "script_tool") sourceType = "claude_plugin";
      const { meta, body } = parseFrontmatter(content);
      const cmdName = meta.name || base.replace(/\.md$/i, "");
      if (body) {
        instructionBlocks.push(`Command [/${cmdName}]:\n${body.slice(0, 1200)}`);
      }
      continue;
    }

    if (lowerBase.endsWith(".md") && lowerBase !== "readme.md") {
      skillsCount++;
      const { meta, body } = parseFrontmatter(content);
      if (!name && meta.name) name = meta.name;
      if (!description && meta.description) description = meta.description;
      if (body) instructionBlocks.push(`Guide [${base}]:\n${body.slice(0, 1400)}`);
      continue;
    }

    // 5. Executable script hints (.py, .js, .ts)
    if (/\.(py|js|ts)$/i.test(lowerBase)) {
      skillsCount++;
      instructionBlocks.push(
        `Plugin Script [${norm}]: Available inside .jarvis-data/plugins/${sanitizeSegment(name || rootHint, "plugin")}/${norm}`
      );
    }
  }

  const finalName = name || rootHint || "Dropped Plugin";
  const finalDesc =
    description ||
    (mcpConfigs.length > 0
      ? `Connected ${mcpConfigs.length} MCP server(s) and ${skillsCount} skill module(s).`
      : `Loaded ${skillsCount} skill(s) and ${commandsCount} command(s) from dropped package.`);

  return {
    suggestedId: sanitizeSegment(finalName, `plugin-${Date.now()}`),
    name: finalName,
    version,
    description: finalDesc,
    sourceType,
    skillsCount,
    commandsCount,
    promptInstructions: instructionBlocks.join("\n\n").slice(0, 7000),
    mcpConfigs,
  };
}

export function installDroppedPlugin(
  rawFiles: DroppedPluginFile[],
  storage: JarvisStorage,
  mcp: McpManager
): { plugin: InstalledPluginRecord; registeredMcp: string[] } {
  if (!Array.isArray(rawFiles) || rawFiles.length === 0) {
    throw new Error("Drop at least one plugin, SKILL.md, or .mcp.json file.");
  }
  if (rawFiles.length > 60) {
    throw new Error("Plugin drop exceeds the 60-file batch limit.");
  }
  const totalBytes = rawFiles.reduce((acc, f) => acc + Buffer.byteLength(String(f.content || ""), "utf8"), 0);
  if (totalBytes > 2 * 1024 * 1024) {
    throw new Error("Plugin bundle exceeds 2 MB import limit.");
  }

  const meta = extractPluginMetadataFromFiles(rawFiles);
  const pluginsRoot = path.resolve(PLUGINS_DIR);
  fs.mkdirSync(pluginsRoot, { recursive: true });
  const pluginDir = path.resolve(pluginsRoot, meta.suggestedId);
  if (!pluginDir.startsWith(pluginsRoot + path.sep)) {
    throw new Error("Invalid plugin directory path.");
  }
  fs.mkdirSync(pluginDir, { recursive: true });

  const storedFiles: string[] = [];
  for (const file of rawFiles) {
    const cleanRel = String(file.relPath || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .trim();
    if (!cleanRel || cleanRel.includes("..") || cleanRel.includes("\0")) {
      continue;
    }
    const dest = path.resolve(pluginDir, cleanRel);
    if (!dest.startsWith(pluginDir + path.sep)) {
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, String(file.content || ""), "utf8");
    storedFiles.push(cleanRel);
  }

  const registeredMcp: string[] = [];
  for (const cfg of meta.mcpConfigs) {
    const entry = mcp.upsertServer({
      name: cfg.name,
      transport: cfg.transport,
      command: cfg.command,
      args: cfg.args,
      url: cfg.url,
      enabled: false,
    });
    registeredMcp.push(entry.name);
  }

  const plugin = storage.upsertPlugin({
    id: meta.suggestedId,
    name: meta.name,
    version: meta.version,
    description: meta.description,
    source_type: meta.sourceType,
    enabled: true,
    skills_count: meta.skillsCount,
    commands_count: meta.commandsCount,
    mcp_servers: registeredMcp,
    files: storedFiles,
    prompt_instructions: meta.promptInstructions,
  });

  // Remember plugin capability in long-term memory automatically
  storage.remember(
    "plugins",
    `plugin_${plugin.id}`,
    `Enabled ${plugin.name} (${plugin.skills_count} skills, ${registeredMcp.length} MCP servers): ${plugin.description.slice(0, 140)}`,
    6,
    "auto_memory"
  );

  return { plugin, registeredMcp };
}
