import { useEffect, useState } from "react";
import {
  Blocks,
  CheckCircle2,
  FolderUp,
  Plus,
  Power,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import type { InstalledPluginRecord, McpRpcLog, McpServerConfig, ToolDescriptor } from "../types/jarvis";

interface PluginsViewProps {
  accentColor: string;
}

interface DroppedFilePayload {
  relPath: string;
  content: string;
}

const CLOUD_CODE_PLUGIN_CATALOG = [
  {
    id: "cloud_code_filesystem",
    name: "Cloud Code · Filesystem & Project Reader",
    pkg: "@modelcontextprotocol/server-filesystem",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    desc: "Deep AST & workspace file read/search tools compatible with Cloud Code plugins.",
  },
  {
    id: "cloud_code_github",
    name: "Cloud Code · GitHub Repository & PR Agent",
    pkg: "@modelcontextprotocol/server-github",
    args: ["-y", "@modelcontextprotocol/server-github"],
    desc: "Inspect GitHub branches, pull requests, issues, and commit diffs.",
  },
  {
    id: "cloud_code_playwright",
    name: "Cloud Code · Playwright Browser Agent",
    pkg: "@playwright/mcp",
    args: ["-y", "@playwright/mcp@latest"],
    desc: "Real browser inspection, page summarization, DOM verification & screenshots.",
  },
  {
    id: "cloud_code_context7",
    name: "Cloud Code · Context7 Live Docs",
    pkg: "@upstash/context7-mcp",
    args: ["-y", "@upstash/context7-mcp"],
    desc: "Fetch up-to-date framework & library documentation directly into context.",
  },
  {
    id: "cloud_code_memory",
    name: "Cloud Code · Knowledge Graph Memory",
    pkg: "@modelcontextprotocol/server-memory",
    args: ["-y", "@modelcontextprotocol/server-memory"],
    desc: "Persistent entity-relation knowledge graph across Cloud Code & JARVIS sessions.",
  },
  {
    id: "cloud_code_sequential",
    name: "Cloud Code · Sequential Reasoning",
    pkg: "@modelcontextprotocol/server-sequential-thinking",
    args: ["-y", "@modelcontextprotocol/server-sequential-thinking"],
    desc: "Structured multi-step verification & architectural planning tool.",
  },
  {
    id: "cloud_code_postgres",
    name: "Cloud Code · PostgreSQL Explorer",
    pkg: "@modelcontextprotocol/server-postgres",
    args: ["-y", "@modelcontextprotocol/server-postgres"],
    desc: "Read-only schema inspection & structured query tools.",
  },
  {
    id: "cloud_code_blender",
    name: "Blender MCP · Live 3D Scene Co-Pilot",
    pkg: "blender-mcp",
    args: ["-y", "blender-mcp"],
    desc: "Direct Python bpy & GLTF scene bridge inside JARVIS 3D Studio.",
  },
];

async function readDroppedEntry(entry: FileSystemEntry, prefix = ""): Promise<DroppedFilePayload[]> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (file.size > 512 * 1024) {
      return [];
    }
    const content = await file.text();
    return [{ relPath, content }];
  }
  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const reader = dirEntry.createReader();
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      const all: FileSystemEntry[] = [];
      const readBatch = () => {
        reader.readEntries((batch) => {
          if (batch.length === 0) resolve(all);
          else {
            all.push(...batch);
            readBatch();
          }
        }, reject);
      };
      readBatch();
    });
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(entries.map((child) => readDroppedEntry(child, nextPrefix)));
    return nested.flat();
  }
  return [];
}

export function PluginsView({ accentColor }: PluginsViewProps) {
  const [servers, setServers] = useState<McpServerConfig[]>([]);
  const [plugins, setPlugins] = useState<InstalledPluginRecord[]>([]);
  const [tools, setTools] = useState<ToolDescriptor[]>([]);
  const [logs, setLogs] = useState<McpRpcLog[]>([]);
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<"stdio" | "http">("stdio");
  const [command, setCommand] = useState("npx");
  const [argsText, setArgsText] = useState("-y @modelcontextprotocol/server-memory");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  // Drag & Drop plugin importer state
  const [isDragging, setIsDragging] = useState(false);
  const [dropNotice, setDropNotice] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadMcp = async () => {
    const [mcpR, plgR] = await Promise.all([fetch("/api/mcp/servers"), fetch("/api/plugins")]);
    const data = await mcpR.json();
    const plgData = await plgR.json();
    setServers(data.servers || []);
    setTools(data.tools || []);
    setLogs(data.logs || []);
    setPlugins(plgData.plugins || []);
  };

  useEffect(() => {
    void loadMcp();
  }, []);

  const uploadDroppedPayloads = async (files: DroppedFilePayload[]) => {
    if (files.length === 0) {
      setDropNotice({ type: "err", text: "No readable text/JSON/Markdown plugin files found in drop." });
      return;
    }
    setBusy(true);
    setDropNotice(null);
    try {
      const resp = await fetch("/api/plugins/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setDropNotice({ type: "err", text: data.error || "Failed to import plugin." });
        return;
      }
      if (data.plugins) setPlugins(data.plugins);
      if (data.servers) setServers(data.servers);
      const mcpCount = Array.isArray(data.registeredMcp) ? data.registeredMcp.length : 0;
      setDropNotice({
        type: "ok",
        text: `Installed "${data.plugin?.name}" (${data.plugin?.skills_count || 0} skills, ${data.plugin?.commands_count || 0} commands${mcpCount > 0 ? `, ${mcpCount} MCP linked` : ""}) — live in JARVIS context.`,
      });
    } catch (err) {
      setDropNotice({ type: "err", text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);

    const items = Array.from(e.dataTransfer.items || []);
    const entryPayloads: DroppedFilePayload[] = [];
    let usedEntries = false;

    for (const item of items) {
      const maybeEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.();
      if (maybeEntry) {
        usedEntries = true;
        const read = await readDroppedEntry(maybeEntry);
        entryPayloads.push(...read);
      }
    }

    if (usedEntries && entryPayloads.length > 0) {
      await uploadDroppedPayloads(entryPayloads);
      return;
    }

    const plainFiles = Array.from(e.dataTransfer.files || []);
    const payloads = await Promise.all(
      plainFiles
        .filter((f) => f.size <= 512 * 1024)
        .map(async (f) => ({
          relPath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          content: await f.text(),
        }))
    );
    await uploadDroppedPayloads(payloads);
  };

  const handleFileBrowse = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = Array.from(e.target.files || []);
    if (fileList.length === 0) return;
    const payloads = await Promise.all(
      fileList
        .filter((f) => f.size <= 512 * 1024)
        .map(async (f) => ({
          relPath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
          content: await f.text(),
        }))
    );
    await uploadDroppedPayloads(payloads);
    e.target.value = "";
  };

  const togglePlugin = async (id: string, enabled: boolean) => {
    const resp = await fetch(`/api/plugins/${encodeURIComponent(id)}/toggle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    const data = await resp.json();
    setPlugins(data.plugins || []);
  };

  const deletePlugin = async (id: string) => {
    const resp = await fetch(`/api/plugins/${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await resp.json();
    setPlugins(data.plugins || []);
  };

  const installCloudPlugin = async (plugin: (typeof CLOUD_CODE_PLUGIN_CATALOG)[number]) => {
    setBusy(true);
    try {
      const resp = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: plugin.id,
          transport: "stdio",
          command: "npx",
          args: plugin.args,
          enabled: false,
        }),
      });
      const data = await resp.json();
      setServers(data.servers || []);
      setTools(data.tools || []);
      setLogs(data.logs || []);
    } finally {
      setBusy(false);
    }
  };

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const resp = await fetch("/api/mcp/servers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          transport,
          command: transport === "stdio" ? command.trim() : "",
          args: transport === "stdio" ? argsText.trim().split(/\s+/).filter(Boolean) : [],
          url: transport === "http" ? url.trim() : "",
          enabled: false,
        }),
      });
      const data = await resp.json();
      setServers(data.servers || []);
      setTools(data.tools || []);
      setLogs(data.logs || []);
      setName("");
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (srvName: string, nextEnabled: boolean) => {
    setBusy(true);
    try {
      const resp = await fetch(`/api/mcp/servers/${encodeURIComponent(srvName)}/toggle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
      const data = await resp.json();
      setServers(data.servers || []);
      setTools(data.tools || []);
      setLogs(data.logs || []);
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (srvName: string) => {
    const resp = await fetch(`/api/mcp/servers/${encodeURIComponent(srvName)}`, {
      method: "DELETE",
    });
    const data = await resp.json();
    setServers(data.servers || []);
    setTools(data.tools || []);
    setLogs(data.logs || []);
  };

  return (
    <div data-testid="plugins-view" className="space-y-5">
      <div>
        <h2 className="text-xl font-semibold text-slate-100">Cloud Code Plugins, Skills & MCP Dropzone</h2>
        <p className="text-xs text-slate-400">
          Drag and drop any Cloud Code plugin folder, <code className="text-slate-300">SKILL.md</code>, <code className="text-slate-300">.claude-plugin/plugin.json</code>, or <code className="text-slate-300">.mcp.json</code> to auto-connect skills and MCP servers.
        </p>
      </div>

      {/* Drag & Drop Plugin Importer */}
      <div
        data-testid="plugin-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => void handleDrop(e)}
        className="rounded-xl border-2 border-dashed p-5 transition-all text-center space-y-3"
        style={{
          borderColor: isDragging ? accentColor : "rgba(255,255,255,0.18)",
          backgroundColor: isDragging ? `${accentColor}1a` : "rgba(0,0,0,0.32)",
        }}
      >
        <div className="flex flex-col items-center justify-center gap-2">
          <div
            className="w-10 h-10 rounded-xl border flex items-center justify-center"
            style={{ borderColor: `${accentColor}55`, backgroundColor: `${accentColor}15`, color: accentColor }}
          >
            <Upload className="w-5 h-5" />
          </div>
          <div className="text-sm font-semibold text-slate-100">
            Drop Cloud Code Plugin Folder, SKILL.md, or .mcp.json Here
          </div>
          <p className="text-xs text-slate-400 max-w-xl">
            JARVIS recognizes <span className="font-mono text-slate-300">.claude-plugin/plugin.json</span>,{" "}
            <span className="font-mono text-slate-300">commands/*.md</span>,{" "}
            <span className="font-mono text-slate-300">SKILL.md</span>, and{" "}
            <span className="font-mono text-slate-300">.mcp.json</span> automatically, wiring skills straight into JARVIS&apos;s prompt and registering MCP tools.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            <label
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-black/50 text-xs font-medium text-slate-200 hover:bg-white/5 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" style={{ color: accentColor }} />
              Select Plugin Files
              <input
                type="file"
                multiple
                accept=".json,.md,.ts,.js,.py"
                onChange={(e) => void handleFileBrowse(e)}
                className="hidden"
              />
            </label>
            <label
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/15 bg-black/50 text-xs font-medium text-slate-200 hover:bg-white/5 cursor-pointer"
            >
              <FolderUp className="w-3.5 h-3.5" style={{ color: accentColor }} />
              Select Plugin Folder
              <input
                type="file"
                {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
                multiple
                onChange={(e) => void handleFileBrowse(e)}
                className="hidden"
              />
            </label>
          </div>
        </div>

        {dropNotice && (
          <div
            data-testid="plugin-import-notice"
            className="rounded-lg border px-3 py-2 text-xs text-left flex items-center gap-2"
            style={{
              borderColor: dropNotice.type === "ok" ? "#10B981" : "#F43F5E",
              backgroundColor: dropNotice.type === "ok" ? "rgba(16,185,129,0.12)" : "rgba(244,63,94,0.12)",
              color: dropNotice.type === "ok" ? "#6EE7B7" : "#FDA4AF",
            }}
          >
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{dropNotice.text}</span>
          </div>
        )}
      </div>

      {/* Installed Custom / Dropped Plugins & Skills */}
      {plugins.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-black/35 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-slate-100">
              Installed Skill Packs & Dropped Plugins ({plugins.length})
            </div>
            <span className="text-[11px] font-mono text-slate-400">
              Active skills inject directly into JARVIS reasoning
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {plugins.map((pl) => (
              <div
                key={pl.id}
                data-testid={`installed-plugin-${pl.id}`}
                className="rounded-lg border border-white/10 bg-black/50 p-3 space-y-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-100 truncate">
                      {pl.name} <span className="text-[10px] font-mono text-slate-400">v{pl.version}</span>
                    </div>
                    <div className="text-[10px] font-mono text-slate-400 mt-0.5">
                      {pl.source_type} · {pl.skills_count} skills · {pl.commands_count} cmds · {pl.files.length} files
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void togglePlugin(pl.id, !pl.enabled)}
                      className={`px-2 py-1 rounded text-[10px] font-semibold border ${
                        pl.enabled
                          ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300"
                          : "border-white/15 bg-black/40 text-slate-400"
                      }`}
                    >
                      {pl.enabled ? "Active" : "Disabled"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void deletePlugin(pl.id)}
                      aria-label={`Delete plugin ${pl.name}`}
                      className="p-1 text-slate-400 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-300 line-clamp-2">{pl.description}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Cloud Code Plugin Catalog */}
      <div className="rounded-xl border border-white/10 bg-black/35 p-4 space-y-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
          <Blocks className="w-4 h-4" style={{ color: accentColor }} />
          Cloud Code & MCP 1-Click Plugin Registry
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {CLOUD_CODE_PLUGIN_CATALOG.map((p) => {
            const installed = servers.some((s) => s.name === p.id);
            return (
              <div
                key={p.id}
                className="rounded-lg border border-white/10 bg-black/45 p-3 flex flex-col justify-between gap-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-slate-100">{p.name}</div>
                  <div className="text-[10px] font-mono text-slate-400 mt-0.5 truncate">{p.pkg}</div>
                  <p className="text-[11px] text-slate-400 mt-1">{p.desc}</p>
                </div>
                <button
                  type="button"
                  disabled={busy || installed}
                  onClick={() => void installCloudPlugin(p)}
                  className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded text-[11px] font-semibold"
                  style={{
                    backgroundColor: installed ? "rgba(16,185,129,0.18)" : accentColor,
                    color: installed ? "#34D399" : "#020617",
                  }}
                >
                  <Sparkles className="w-3 h-3" />
                  {installed ? "Added to Registry" : "Add Cloud Code Plugin"}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Custom MCP Server Form */}
      <form
        onSubmit={handleAdd}
        className="rounded-xl border border-slate-800/80 bg-[#0F1624] p-4 grid grid-cols-1 md:grid-cols-12 gap-3 items-end"
      >
        <div className="md:col-span-3 space-y-1">
          <label htmlFor="mcp-name" className="text-xs text-slate-300">
            Custom Plugin / Server Name
          </label>
          <input
            id="mcp-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. memory_server"
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100"
          />
        </div>

        <div className="md:col-span-2 space-y-1">
          <label htmlFor="mcp-transport" className="text-xs text-slate-300">
            Transport
          </label>
          <select
            id="mcp-transport"
            value={transport}
            onChange={(e) => setTransport(e.target.value as "stdio" | "http")}
            className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100"
          >
            <option value="stdio">stdio</option>
            <option value="http">HTTP / SSE</option>
          </select>
        </div>

        {transport === "stdio" ? (
          <>
            <div className="md:col-span-2 space-y-1">
              <label htmlFor="mcp-cmd" className="text-xs text-slate-300">
                Command
              </label>
              <input
                id="mcp-cmd"
                type="text"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono"
              />
            </div>
            <div className="md:col-span-3 space-y-1">
              <label htmlFor="mcp-args" className="text-xs text-slate-300">
                Arguments
              </label>
              <input
                id="mcp-args"
                type="text"
                value={argsText}
                onChange={(e) => setArgsText(e.target.value)}
                className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono"
              />
            </div>
          </>
        ) : (
          <div className="md:col-span-5 space-y-1">
            <label htmlFor="mcp-url" className="text-xs text-slate-300">
              Endpoint URL
            </label>
            <input
              id="mcp-url"
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/mcp"
              className="w-full bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 font-mono"
            />
          </div>
        )}

        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold text-slate-950 whitespace-nowrap"
            style={{ backgroundColor: accentColor }}
          >
            <Plus className="w-3.5 h-3.5" />
            Add Plugin
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0F1624] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">Configured MCP Servers</h3>
          {servers.length === 0 ? (
            <p className="text-xs text-slate-400">No MCP servers configured yet.</p>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {servers.map((srv) => (
                <div key={srv.name} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100">{srv.name}</div>
                    <div className="text-[11px] text-slate-400 font-mono truncate">
                      {srv.transport} ·{" "}
                      {srv.transport === "http"
                        ? srv.url
                        : `${srv.command} ${(srv.args || []).join(" ")}`}
                    </div>
                    <div className="text-[10px] text-slate-500 mt-0.5">
                      Status: {srv.status || "disconnected"} · {srv.tools_count || 0} tools
                      {srv.last_error ? ` · ${srv.last_error}` : ""}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleToggle(srv.name, !srv.enabled)}
                      disabled={busy}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium ${
                        srv.enabled
                          ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
                          : "bg-slate-800 text-slate-300 hover:bg-slate-700"
                      }`}
                    >
                      <Power className="w-3 h-3" />
                      {srv.enabled ? "Enabled" : "Enable"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(srv.name)}
                      aria-label={`Remove ${srv.name}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-slate-800/70"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tools.length > 0 && (
            <div className="pt-3 border-t border-slate-800">
              <div className="text-xs font-medium text-slate-300 mb-2">Discovered MCP Tools</div>
              <div className="space-y-1.5">
                {tools.map((t) => (
                  <div key={t.name} className="text-xs text-slate-300 font-mono">
                    {t.name} — <span className="text-slate-400 font-sans">{t.description}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-6 rounded-xl border border-slate-800/80 bg-[#0F1624] p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-100">JSON-RPC Protocol Log</h3>
          {logs.length === 0 ? (
            <p className="text-xs text-slate-400">
              Enable or connect a plugin server to inspect live JSON-RPC messages.
            </p>
          ) : (
            <div className="space-y-2 max-h-[380px] overflow-y-auto">
              {logs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-lg border border-slate-800 bg-[#090D16] p-2.5 text-xs font-mono"
                >
                  <div className="flex justify-between text-slate-400 mb-1">
                    <span>
                      {log.server_name} · {log.direction} · {log.method}
                    </span>
                    <span className="tabular-nums">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  <pre className="text-slate-300 overflow-x-auto text-[11px]">
                    {JSON.stringify(log.payload, null, 2)}
                  </pre>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
