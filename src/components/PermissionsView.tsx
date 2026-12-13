import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";
import type { JarvisConfig, PermissionPolicy, ToolDescriptor } from "../types/jarvis";

interface PermissionsViewProps {
  config: JarvisConfig;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  onTriggerKillSwitch: () => Promise<void>;
}

const CATEGORY_LABELS: Record<string, string> = {
  telemetry: "Hardware & Power Telemetry",
  network_radar: "Network & LAN Device Radar",
  apps_shortcuts: "Applications & Shortcuts",
  shell: "Terminal & Shell Orchestrator",
  input_automation: "Mouse, Keyboard & Input",
  screen_capture: "Screen Capture & OCR",
  clipboard: "Clipboard History Manager",
  camera_vision: "Camera & Hand Tracking",
  filesystem_read: "File System Read",
  filesystem_write: "File System Write",
  maps_geo: "Maps & Geocoding",
  media_audio: "Media, Volume & Brightness",
  mcp_plugin: "External MCP Plugins",
};

export function PermissionsView({
  config,
  onUpdateConfig,
  onTriggerKillSwitch,
}: PermissionsViewProps) {
  const [tools, setTools] = useState<Array<ToolDescriptor & { effective_policy?: PermissionPolicy }>>([]);

  useEffect(() => {
    void fetch("/api/tools")
      .then((r) => r.json())
      .then((d) => setTools(d.tools || []))
      .catch(() => {});
  }, [config]);

  const setCategoryPolicy = async (category: string, policy: PermissionPolicy) => {
    await onUpdateConfig({
      security: {
        ...config.security,
        category_policies: {
          ...config.security.category_policies,
          [category]: policy,
        },
      },
    });
  };

  return (
    <div className="p-5 space-y-5 overflow-y-auto h-full max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-slate-100">Permissions & Security Matrix</h1>
          <p className="text-sm text-slate-400">
            Enforce Risk Tier (T0–T3) confirmation gates across OS, network, shell, and plugin capabilities.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void onTriggerKillSwitch()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
        >
          <ShieldAlert className="w-4 h-4" />
          Test Emergency Kill Switch ({config.security.kill_switch_shortcut})
        </button>
      </div>

      {/* Category Policy Matrix */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0F1624] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-slate-100">
          Capability Category Policies
        </div>
        <div className="divide-y divide-slate-800/80">
          {Object.entries(config.security.category_policies).map(([cat, current]) => (
            <div
              key={cat}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/30"
            >
              <div>
                <div className="text-sm font-medium text-slate-100">
                  {CATEGORY_LABELS[cat] || cat}
                </div>
                <div className="text-xs font-mono text-slate-500">{cat}</div>
              </div>

              <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-900 border border-slate-800">
                {(
                  [
                    { id: "always_allow", label: "Always Allow" },
                    { id: "ask", label: "Ask" },
                    { id: "deny", label: "Deny" },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void setCategoryPolicy(cat, opt.id)}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      current === opt.id
                        ? opt.id === "deny"
                          ? "bg-red-600/80 text-white"
                          : opt.id === "ask"
                          ? "bg-amber-500/25 text-amber-200"
                          : "bg-emerald-600/30 text-emerald-200"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Registered Tools & Risk Tiers */}
      <div className="rounded-xl border border-slate-800/80 bg-[#0F1624] overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-800 text-sm font-semibold text-slate-100">
          Registered Tool Inventory ({tools.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="px-4 py-2.5 font-medium">Tool Name</th>
                <th className="px-4 py-2.5 font-medium">Category</th>
                <th className="px-4 py-2.5 font-medium">Risk Tier</th>
                <th className="px-4 py-2.5 font-medium">Effective Policy</th>
                <th className="px-4 py-2.5 font-medium">Description</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {tools.map((t) => (
                <tr key={t.name} className="hover:bg-slate-800/25">
                  <td className="px-4 py-2.5 font-mono text-slate-100">{t.name}</td>
                  <td className="px-4 py-2.5 text-slate-400">{t.category}</td>
                  <td className="px-4 py-2.5 font-mono text-slate-200">{t.risk_tier}</td>
                  <td className="px-4 py-2.5 text-slate-300">{t.effective_policy || "ask"}</td>
                  <td className="px-4 py-2.5 text-slate-400 max-w-md truncate">{t.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
