import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import type { McpRpcLog, McpServerConfig, ToolDescriptor } from "../src/types/jarvis.ts";
import { mcpToolToUnifiedDescriptor } from "../src/lib/routerLogic.ts";
import { MCP_CONFIG_PATH } from "./storage.ts";

const ALLOWED_STDIO_BINS = new Set(["node", "npx", "python3", "python", "uvx"]);

function isSafeRemoteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (host === "169.254.169.254" || host.endsWith(".internal")) return false;
    return true;
  } catch {
    return false;
  }
}

interface ActiveStdioSession {
  proc: ChildProcessWithoutNullStreams;
  buffer: string;
  nextId: number;
  pending: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
}

export class McpManager {
  private servers: McpServerConfig[] = [];
  private discoveredTools: Map<string, ToolDescriptor[]> = new Map();
  private stdioSessions: Map<string, ActiveStdioSession> = new Map();
  private logs: McpRpcLog[] = [];

  constructor() {
    this.loadFromDisk();
  }

  private addLog(serverName: string, direction: McpRpcLog["direction"], method: string, payload: unknown) {
    this.logs.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      server_name: serverName,
      direction,
      method,
      payload,
    });
    if (this.logs.length > 100) this.logs.length = 100;
  }

  loadFromDisk() {
    if (!fs.existsSync(MCP_CONFIG_PATH)) {
      this.servers = [];
      return;
    }
    try {
      const raw = JSON.parse(fs.readFileSync(MCP_CONFIG_PATH, "utf8")) as {
        mcpServers?: Record<string, Partial<McpServerConfig>>;
      };
      const map = raw.mcpServers || {};
      this.servers = Object.entries(map).map(([name, cfg]) => ({
        id: name,
        name,
        transport: cfg.transport === "http" ? "http" : "stdio",
        command: cfg.command || "",
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : [],
        url: cfg.url || "",
        enabled: Boolean(cfg.enabled),
        status: "disconnected",
        tools_count: (this.discoveredTools.get(name) || []).length,
      }));
    } catch {
      this.servers = [];
    }
  }

  private saveToDisk() {
    const mcpServers: Record<string, unknown> = {};
    for (const s of this.servers) {
      mcpServers[s.name] =
        s.transport === "http"
          ? { transport: "http", url: s.url || "", enabled: s.enabled }
          : { transport: "stdio", command: s.command || "", args: s.args || [], enabled: s.enabled };
    }
    fs.writeFileSync(MCP_CONFIG_PATH, JSON.stringify({ mcpServers }, null, 2), "utf8");
  }

  listServers(): McpServerConfig[] {
    return this.servers.map((s) => ({
      ...s,
      tools_count: (this.discoveredTools.get(s.name) || []).length,
    }));
  }

  listTools(): ToolDescriptor[] {
    const out: ToolDescriptor[] = [];
    for (const server of this.servers) {
      if (!server.enabled) continue;
      for (const tool of this.discoveredTools.get(server.name) || []) {
        out.push(tool);
      }
    }
    return out;
  }

  getLogs(): McpRpcLog[] {
    return [...this.logs];
  }

  upsertServer(input: Omit<McpServerConfig, "id">): McpServerConfig {
    const cleanName = input.name.trim().replace(/[^a-zA-Z0-9_-]/g, "_");
    const existingIdx = this.servers.findIndex((s) => s.name === cleanName);
    const entry: McpServerConfig = {
      id: cleanName,
      name: cleanName,
      transport: input.transport,
      command: input.command || "",
      args: input.args || [],
      url: input.url || "",
      enabled: input.enabled,
      status: "disconnected",
      tools_count: 0,
    };
    if (existingIdx >= 0) {
      this.servers[existingIdx] = entry;
    } else {
      this.servers.push(entry);
    }
    this.saveToDisk();
    return entry;
  }

  removeServer(name: string) {
    this.disconnectServer(name);
    this.servers = this.servers.filter((s) => s.name !== name);
    this.discoveredTools.delete(name);
    this.saveToDisk();
  }

  disconnectServer(name: string) {
    const sess = this.stdioSessions.get(name);
    if (sess) {
      try {
        sess.proc.kill();
      } catch {
        // Ignore
      }
      this.stdioSessions.delete(name);
    }
    const srv = this.servers.find((s) => s.name === name);
    if (srv) srv.status = "disconnected";
  }

  async toggleAndProbeServer(name: string, enabled: boolean): Promise<McpServerConfig> {
    const srv = this.servers.find((s) => s.name === name);
    if (!srv) throw new Error(`MCP server '${name}' not found.`);
    srv.enabled = enabled;
    this.saveToDisk();
    if (!enabled) {
      this.disconnectServer(name);
      return srv;
    }
    return this.connectAndDiscover(name);
  }

  async connectAndDiscover(name: string): Promise<McpServerConfig> {
    const srv = this.servers.find((s) => s.name === name);
    if (!srv) throw new Error(`MCP server '${name}' not found.`);

    try {
      let toolsRaw: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> = [];

      if (srv.transport === "http") {
        if (!srv.url || !isSafeRemoteUrl(srv.url)) {
          throw new Error("Invalid or restricted MCP HTTP endpoint URL.");
        }
        await this.httpRpc(srv.name, srv.url, "initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "jarvis", version: "1.0.0" },
        });
        const res = (await this.httpRpc(srv.name, srv.url, "tools/list", {})) as {
          tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
        };
        toolsRaw = res.tools || [];
      } else {
        if (!srv.command || !ALLOWED_STDIO_BINS.has(srv.command)) {
          throw new Error(`Command '${srv.command}' is not in the allowed MCP stdio runtime list.`);
        }
        const sess = await this.ensureStdioSession(srv);
        await this.stdioRpc(srv.name, sess, "initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "jarvis", version: "1.0.0" },
        });
        const res = (await this.stdioRpc(srv.name, sess, "tools/list", {})) as {
          tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
        };
        toolsRaw = res.tools || [];
      }

      const unified = toolsRaw.map((t) => mcpToolToUnifiedDescriptor(srv.name, t));
      this.discoveredTools.set(srv.name, unified);
      srv.status = "connected";
      srv.tools_count = unified.length;
      srv.last_error = undefined;
      return srv;
    } catch (err) {
      srv.status = "error";
      srv.last_error = String(err);
      this.addLog(srv.name, "error", "connect", { error: String(err) });
      return srv;
    }
  }

  async callTool(fullToolName: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    for (const [serverName, tools] of this.discoveredTools.entries()) {
      const match = tools.find((t) => t.name === fullToolName);
      if (!match) continue;
      const srv = this.servers.find((s) => s.name === serverName);
      if (!srv || !srv.enabled) throw new Error(`MCP server '${serverName}' is disabled.`);

      const prefix = `mcp_${serverName.replace(/[^a-zA-Z0-9_]/g, "_")}_`;
      const rawToolName = fullToolName.slice(prefix.length);

      if (srv.transport === "http" && srv.url) {
        const res = (await this.httpRpc(srv.name, srv.url, "tools/call", {
          name: rawToolName,
          arguments: args,
        })) as Record<string, unknown>;
        return res;
      }

      const sess = await this.ensureStdioSession(srv);
      return (await this.stdioRpc(srv.name, sess, "tools/call", {
        name: rawToolName,
        arguments: args,
      })) as Record<string, unknown>;
    }
    throw new Error(`MCP tool '${fullToolName}' is not registered.`);
  }

  private async httpRpc(serverName: string, url: string, method: string, params: Record<string, unknown>) {
    const id = Date.now();
    const reqBody = { jsonrpc: "2.0", id, method, params };
    this.addLog(serverName, "request", method, reqBody);
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(reqBody),
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from MCP server`);
    }
    const json = (await resp.json()) as { result?: unknown; error?: { message?: string } };
    this.addLog(serverName, "response", method, json);
    if (json.error) throw new Error(json.error.message || "MCP RPC error");
    return json.result ?? {};
  }

  private async ensureStdioSession(srv: McpServerConfig): Promise<ActiveStdioSession> {
    const existing = this.stdioSessions.get(srv.name);
    if (existing && !existing.proc.killed) return existing;

    const proc = spawn(srv.command || "node", srv.args || [], { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    const sess: ActiveStdioSession = { proc, buffer: "", nextId: 1, pending: new Map() };

    proc.stdout.on("data", (chunk: Buffer) => {
      sess.buffer += chunk.toString("utf8");
      const lines = sess.buffer.split("\n");
      sess.buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
          if (typeof msg.id === "number" && sess.pending.has(msg.id)) {
            const p = sess.pending.get(msg.id)!;
            sess.pending.delete(msg.id);
            this.addLog(srv.name, "response", `rpc#${msg.id}`, msg);
            if (msg.error) p.reject(new Error(msg.error.message || "MCP stdio error"));
            else p.resolve(msg.result ?? {});
          }
        } catch {
          // Ignore non-JSON stdout chatter
        }
      }
    });

    proc.on("exit", () => {
      for (const p of sess.pending.values()) {
        p.reject(new Error("MCP stdio process exited"));
      }
      sess.pending.clear();
      this.stdioSessions.delete(srv.name);
    });

    this.stdioSessions.set(srv.name, sess);
    return sess;
  }

  private async stdioRpc(
    serverName: string,
    sess: ActiveStdioSession,
    method: string,
    params: Record<string, unknown>
  ): Promise<unknown> {
    const id = sess.nextId++;
    const payload = { jsonrpc: "2.0", id, method, params };
    this.addLog(serverName, "request", method, payload);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sess.pending.delete(id);
        reject(new Error(`MCP stdio timeout calling ${method}`));
      }, 10_000);

      sess.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      sess.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }
}
