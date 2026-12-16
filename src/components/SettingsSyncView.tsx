import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  KeyRound,
  Link2,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Send,
  Trash2,
  Unplug,
} from "lucide-react";
import {
  deleteDriveSyncFile,
  downloadConversationsFromDrive,
  fetchDriveAbout,
  getDriveAuthState,
  listDriveSyncFiles,
  signInWithGoogleDrive,
  signOutGoogleDrive,
  uploadConversationsToDrive,
  type DriveAboutInfo,
  type DriveAuthState,
  type DriveFileEntry,
} from "../lib/googleDriveSync";
import type {
  JarvisConfig,
  MemoryItem,
  SocialMessageRecord,
  SocialPlatformId,
  SocialResponderConfig,
  SystemTelemetry,
} from "../types/jarvis";

interface SettingsSyncViewProps {
  config: JarvisConfig;
  onUpdateConfig: (patch: Record<string, unknown>) => Promise<void>;
  telemetry: SystemTelemetry | null;
  onConversationsSynced?: () => Promise<void>;
  accentColor: string;
}

const ACCENT_PRESETS = ["#00E5FF", "#0EA5E9", "#38BDF8", "#10B981", "#F59E0B"];

export function SettingsSyncView({
  config,
  onUpdateConfig,
  telemetry,
  onConversationsSynced,
  accentColor,
}: SettingsSyncViewProps) {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [memSearch, setMemSearch] = useState("");
  const [newCategory, setNewCategory] = useState("preferences");
  const [newKey, setNewKey] = useState("");
  const [newVal, setNewVal] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [syncError, setSyncError] = useState("");
  const [syncBusy, setSyncBusy] = useState(false);

  const [driveAuth, setDriveAuth] = useState<DriveAuthState>(() => getDriveAuthState());
  const [driveAbout, setDriveAbout] = useState<DriveAboutInfo | null>(null);
  const [driveFiles, setDriveFiles] = useState<DriveFileEntry[]>([]);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { type: "overwrite"; existingFile: DriveFileEntry }
    | { type: "delete"; targetFile: DriveFileEntry }
    | null
  >(null);

  // Connected Social Accounts & Auto-Responder state
  const [socialConfig, setSocialConfig] = useState<SocialResponderConfig | null>(
    config.social_responder || null
  );
  const [socialMessages, setSocialMessages] = useState<SocialMessageRecord[]>([]);
  const [testPlatform, setTestPlatform] = useState<SocialPlatformId>("whatsapp");
  const [testSender, setTestSender] = useState("Alex");
  const [testText, setTestText] = useState("Hey, are you free for the sprint call in 10 minutes?");
  const [sendingSocialTest, setSendingSocialTest] = useState(false);
  const [copiedWebhook, setCopiedWebhook] = useState<string | null>(null);
  const [connectModalPlatform, setConnectModalPlatform] = useState<SocialPlatformId | null>(null);
  const [connectHandle, setConnectHandle] = useState("");
  const [connectAuthMethod, setConnectAuthMethod] = useState<"cloud_api" | "bot_token" | "webhook" | "bridge">("cloud_api");
  const [connectToken, setConnectToken] = useState("");
  const [connectingPlatform, setConnectingPlatform] = useState(false);

  const loadMemories = async (q = memSearch) => {
    const resp = await fetch(`/api/memories?q=${encodeURIComponent(q)}`);
    const data = await resp.json();
    setMemories(data.memories || []);
  };

  const loadSocialState = async () => {
    try {
      const resp = await fetch("/api/social/messages");
      if (resp.ok) {
        const data = (await resp.json()) as {
          config?: SocialResponderConfig;
          messages?: SocialMessageRecord[];
        };
        if (data.config) setSocialConfig(data.config);
        if (Array.isArray(data.messages)) setSocialMessages(data.messages);
      }
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    void loadMemories("");
    void loadSocialState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (config.social_responder) {
      setSocialConfig(config.social_responder);
    }
  }, [config.social_responder]);

  const updateSocialConfig = async (patch: Partial<SocialResponderConfig>) => {
    const resp = await fetch("/api/social/config", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { config?: SocialResponderConfig };
      if (data.config) {
        setSocialConfig(data.config);
        void onUpdateConfig({ social_responder: data.config });
      }
    }
  };

  const handleOpenConnectPlatform = (plat: SocialPlatformId) => {
    const ch = socialConfig?.channels?.[plat];
    setConnectModalPlatform(plat);
    setConnectHandle(ch?.account_handle || "");
    setConnectAuthMethod(
      ch?.auth_method || (plat === "discord" || plat === "telegram" ? "bot_token" : plat === "sms" ? "bridge" : "cloud_api")
    );
    setConnectToken("");
  };

  const handleSubmitConnectPlatform = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!connectModalPlatform) return;
    if (!connectHandle.trim() || (connectAuthMethod !== "bridge" && !connectToken.trim())) {
      setSyncError("Enter your account handle/phone and credential token before connecting.");
      return;
    }
    setConnectingPlatform(true);
    setSyncError("");
    try {
      const resp = await fetch("/api/social/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: connectModalPlatform,
          account_handle: connectHandle.trim(),
          auth_method: connectAuthMethod,
          token: connectToken.trim(),
        }),
      });
      const data = (await resp.json()) as { config?: SocialResponderConfig; error?: string };
      if (!resp.ok) {
        setSyncError(data.error || "Failed to connect account.");
        return;
      }
      if (data.config) {
        setSocialConfig(data.config);
        void onUpdateConfig({ social_responder: data.config });
      }
      setSyncMessage(`Connected ${connectModalPlatform.toUpperCase()} (${connectHandle.trim()}).`);
      setConnectModalPlatform(null);
      setConnectToken("");
    } finally {
      setConnectingPlatform(false);
    }
  };

  const handleDisconnectPlatform = async (plat: SocialPlatformId) => {
    const resp = await fetch("/api/social/disconnect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: plat }),
    });
    if (resp.ok) {
      const data = (await resp.json()) as { config?: SocialResponderConfig };
      if (data.config) {
        setSocialConfig(data.config);
        void onUpdateConfig({ social_responder: data.config });
      }
      setSyncMessage(`Disconnected ${plat.toUpperCase()}.`);
    }
  };

  const handleSimulateSocialIncoming = async () => {
    if (!testText.trim()) return;
    setSendingSocialTest(true);
    try {
      const resp = await fetch("/api/social/incoming", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform: testPlatform,
          sender: testSender.trim() || "Contact",
          incoming_text: testText.trim(),
        }),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { messages?: SocialMessageRecord[] };
        if (Array.isArray(data.messages)) setSocialMessages(data.messages);
        setTestText("");
      }
    } finally {
      setSendingSocialTest(false);
    }
  };

  const refreshDriveWorkspace = async () => {
    setSyncError("");
    const [about, files] = await Promise.all([
      fetchDriveAbout(),
      listDriveSyncFiles(config.cloud_sync.drive_folder_name),
    ]);
    setDriveAbout(about);
    setDriveFiles(files);
  };

  const handleGoogleSignIn = async () => {
    setSyncError("");
    setSyncBusy(true);
    try {
      const next = await signInWithGoogleDrive();
      setDriveAuth(next);
      await refreshDriveWorkspace();
      setSyncMessage(`Signed in as ${next.email || "Google user"}. Google Drive sync ready.`);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOutGoogleDrive();
    setDriveAuth(getDriveAuthState());
    setDriveAbout(null);
    setDriveFiles([]);
    setSyncMessage("Signed out of Google Drive.");
  };

  const executeUploadToDrive = async (existingFileId?: string) => {
    setSyncBusy(true);
    setSyncError("");
    try {
      const resp = await fetch("/api/sync/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ encrypt: config.cloud_sync.encrypt_before_upload }),
      });
      const bundle = (await resp.json()) as Record<string, unknown>;
      const saved = await uploadConversationsToDrive(
        config.cloud_sync.drive_folder_name,
        bundle,
        existingFileId
      );
      await onUpdateConfig({
        cloud_sync: {
          ...config.cloud_sync,
          enabled: true,
          last_sync_iso: new Date().toISOString(),
        },
      });
      await refreshDriveWorkspace();
      setSyncMessage(`Conversations synced to Google Drive (${saved.name}).`);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
      setPendingConfirm(null);
    }
  };

  const handlePushToDrive = async () => {
    const existing = driveFiles.find((f) => f.name === "jarvis-conversations-sync.json");
    if (existing) {
      setPendingConfirm({ type: "overwrite", existingFile: existing });
      return;
    }
    await executeUploadToDrive();
  };

  const handlePullFromDrive = async (fileId: string) => {
    setSyncBusy(true);
    setSyncError("");
    try {
      const remoteBundle = await downloadConversationsFromDrive(fileId);
      const importResp = await fetch("/api/sync/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(remoteBundle),
      });
      const stats = (await importResp.json()) as {
        conversations_merged: number;
        messages_merged: number;
        memories_merged: number;
      };
      await onConversationsSynced?.();
      setSyncMessage(
        `Synced from Google Drive: ${stats.conversations_merged} conversations, ${stats.messages_merged} messages merged.`
      );
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
    }
  };

  const executeDeleteDriveFile = async (file: DriveFileEntry) => {
    setSyncBusy(true);
    setSyncError("");
    try {
      await deleteDriveSyncFile(file.id);
      await refreshDriveWorkspace();
      setSyncMessage(`Deleted ${file.name} from Google Drive.`);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncBusy(false);
      setPendingConfirm(null);
    }
  };

  const handleAddMemory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKey.trim() || !newVal.trim()) return;
    await fetch("/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        category: newCategory.trim() || "general",
        key: newKey.trim(),
        value: newVal.trim(),
        importance: 7,
      }),
    });
    setNewKey("");
    setNewVal("");
    void loadMemories();
  };

  const handleDeleteMemory = async (id: string) => {
    await fetch(`/api/memories/${encodeURIComponent(id)}`, { method: "DELETE" });
    void loadMemories();
  };

  const handleExportVault = async () => {
    setSyncMessage("Preparing vault snapshot...");
    const resp = await fetch("/api/sync/export", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ encrypt: config.cloud_sync.encrypt_before_upload }),
    });
    const data = await resp.json();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `jarvis-conversations-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setSyncMessage("Local snapshot downloaded.");
  };

  return (
    <div className="p-5 space-y-5 overflow-y-auto h-full max-w-6xl mx-auto">
      <div className="border-b border-cyan-500/20 pb-4">
        <h1 className="text-xl font-semibold text-cyan-50 tracking-wide">
          Connected Apps, Social Auto-Responder &amp; Cloud Sync
        </h1>
        <p className="text-xs text-slate-400 mt-1">
          Connect messaging accounts for WhatsApp, Discord &amp; social platforms, sync conversations to Google Drive, and manage live memory.
        </p>
      </div>

      {/* Account Connect Dialog for Social Messaging Platforms */}
      {connectModalPlatform && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Connect ${connectModalPlatform}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        >
          <form
            onSubmit={handleSubmitConnectPlatform}
            className="max-w-md w-full rounded-xl border border-cyan-500/40 bg-[#07111F] p-5 space-y-3.5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-cyan-50 flex items-center gap-2 uppercase">
                <Link2 className="w-4 h-4 text-cyan-400" />
                Connect {connectModalPlatform}
              </h2>
              <button
                type="button"
                onClick={() => setConnectModalPlatform(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Cancel
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Provide your account handle or phone number and official API / bot / webhook token so JARVIS can authenticate real auto-replies.
            </p>
            <div className="space-y-1">
              <label className="text-xs text-slate-300">Auth Method</label>
              <select
                value={connectAuthMethod}
                onChange={(e) =>
                  setConnectAuthMethod(
                    e.target.value as "cloud_api" | "bot_token" | "webhook" | "bridge"
                  )
                }
                className="w-full bg-[#040810] border border-cyan-500/25 rounded-lg px-3 py-1.5 text-xs text-slate-100"
              >
                <option value="cloud_api">Cloud API / Business Access Token</option>
                <option value="bot_token">Bot Token (Discord / Telegram / Slack)</option>
                <option value="webhook">Incoming Webhook + Secret</option>
                <option value="bridge">Desktop / Android Notification Bridge</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-slate-300">Account Handle / Phone Number</label>
              <input
                type="text"
                required
                value={connectHandle}
                onChange={(e) => setConnectHandle(e.target.value)}
                placeholder={
                  connectModalPlatform === "whatsapp" || connectModalPlatform === "sms"
                    ? "+1 555 019 4820"
                    : "@your_account"
                }
                className="w-full bg-[#040810] border border-cyan-500/25 rounded-lg px-3 py-1.5 text-xs text-slate-100 font-mono"
              />
            </div>
            {connectAuthMethod !== "bridge" && (
              <div className="space-y-1">
                <label className="text-xs text-slate-300">API / Bot Token or Webhook Secret</label>
                <input
                  type="password"
                  required
                  value={connectToken}
                  onChange={(e) => setConnectToken(e.target.value)}
                  placeholder="Stored securely in server .jarvis-data"
                  className="w-full bg-[#040810] border border-cyan-500/25 rounded-lg px-3 py-1.5 text-xs text-slate-100 font-mono"
                />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setConnectModalPlatform(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={connectingPlatform}
                className="px-4 py-1.5 rounded-lg text-xs font-semibold text-slate-950"
                style={{ backgroundColor: accentColor }}
              >
                {connectingPlatform ? "Connecting..." : "Save & Connect"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Explicit Confirmation Modal before modifying/deleting Google Drive files */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
        >
          <div className="max-w-md w-full rounded-xl border border-cyan-500/40 bg-[#07111F] p-5 space-y-4">
            <h2 className="text-base font-semibold text-cyan-50">
              {pendingConfirm.type === "overwrite"
                ? "Confirm Google Drive Sync Update"
                : "Confirm Google Drive File Deletion"}
            </h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              {pendingConfirm.type === "overwrite"
                ? `This will update "${pendingConfirm.existingFile.name}" in your Google Drive folder (${config.cloud_sync.drive_folder_name}) with your latest local conversations and memories.`
                : `This will permanently delete "${pendingConfirm.targetFile.name}" from your Google Drive.`}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={syncBusy}
                onClick={() => {
                  if (pendingConfirm.type === "overwrite") {
                    void executeUploadToDrive(pendingConfirm.existingFile.id);
                  } else {
                    void executeDeleteDriveFile(pendingConfirm.targetFile);
                  }
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold ${
                  pendingConfirm.type === "delete"
                    ? "bg-red-600 text-white"
                    : "bg-cyan-400 text-slate-950"
                }`}
              >
                {pendingConfirm.type === "overwrite" ? "Update Drive Backup" : "Delete from Drive"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Connected Social Accounts & AI Auto-Responder (WhatsApp, Discord, All Platforms) */}
      <section
        data-setting-id="os-social-responder"
        data-testid="social-auto-responder-card"
        className="rounded-xl border border-cyan-500/25 bg-[#060E1B] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold text-cyan-50">
              <MessageSquare className="w-4 h-4" style={{ color: accentColor }} />
              Connected Social Accounts &amp; Auto-Responder (WhatsApp, Discord, All Platforms)
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Connect each messaging account with real credentials or bridge auth, then configure live memory auto-replies.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11px]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={Boolean(socialConfig?.global_enabled)}
                onChange={(e) => void updateSocialConfig({ global_enabled: e.target.checked })}
                style={{ accentColor }}
              />
              Master Auto-Reply
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={socialConfig?.use_ai_smart_reply !== false}
                onChange={(e) => void updateSocialConfig({ use_ai_smart_reply: e.target.checked })}
                style={{ accentColor }}
              />
              AI Smart Reply
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-200">
              <input
                type="checkbox"
                checked={socialConfig?.use_live_memory !== false}
                onChange={(e) => void updateSocialConfig({ use_live_memory: e.target.checked })}
                style={{ accentColor }}
              />
              Use Live Memory
            </label>
          </div>
        </div>

        {socialConfig?.channels && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {(
              [
                { id: "whatsapp", label: "WhatsApp" },
                { id: "discord", label: "Discord" },
                { id: "telegram", label: "Telegram" },
                { id: "instagram", label: "Instagram" },
                { id: "messenger", label: "Messenger" },
                { id: "slack", label: "Slack" },
                { id: "x", label: "X / Twitter" },
                { id: "sms", label: "Phone SMS" },
              ] as Array<{ id: SocialPlatformId; label: string }>
            ).map((plat) => {
              const ch = socialConfig.channels[plat.id];
              if (!ch) return null;
              const isConnected = Boolean(ch.connected);
              const webhookPath = `/api/social/webhook/${plat.id}`;
              return (
                <div
                  key={plat.id}
                  data-testid={`social-channel-${plat.id}`}
                  className="rounded-lg border p-2.5 space-y-2"
                  style={{
                    borderColor: isConnected
                      ? `${accentColor}80`
                      : ch.enabled && ch.auto_reply
                      ? "rgba(255,255,255,0.18)"
                      : "rgba(255,255,255,0.08)",
                    backgroundColor: isConnected ? "rgba(6, 78, 59, 0.14)" : "rgba(4, 8, 16, 0.72)",
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-100">{plat.label}</span>
                    <input
                      type="checkbox"
                      aria-label={`Enable ${plat.label} auto reply`}
                      checked={Boolean(ch.enabled && ch.auto_reply)}
                      onChange={(e) =>
                        void updateSocialConfig({
                          channels: {
                            ...socialConfig.channels,
                            [plat.id]: {
                              ...ch,
                              enabled: e.target.checked,
                              auto_reply: e.target.checked,
                            },
                          },
                        })
                      }
                      style={{ accentColor }}
                    />
                  </div>

                  <div className="flex items-center justify-between gap-1 text-[10px] font-mono">
                    {isConnected ? (
                      <span className="inline-flex items-center gap-1 text-emerald-300 truncate">
                        <CheckCircle2 className="w-3 h-3 shrink-0" />
                        Connected · {ch.account_handle || ch.connected_handle}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <KeyRound className="w-3 h-3 shrink-0" />
                        Not Connected
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`connect-social-${plat.id}`}
                      onClick={() => handleOpenConnectPlatform(plat.id)}
                      className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded border text-[10px] font-mono hover:bg-white/10"
                      style={{
                        borderColor: isConnected ? "rgba(255,255,255,0.18)" : accentColor,
                        color: isConnected ? "#E2E8F0" : accentColor,
                      }}
                    >
                      <Link2 className="w-3 h-3" />
                      {isConnected ? "Reconfigure" : "Connect Account"}
                    </button>
                    {isConnected && (
                      <button
                        type="button"
                        onClick={() => void handleDisconnectPlatform(plat.id)}
                        aria-label={`Disconnect ${plat.label}`}
                        className="px-2 py-1 rounded border border-rose-500/35 text-[10px] font-mono text-rose-300 hover:bg-rose-950/40"
                      >
                        <Unplug className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <input
                    type="text"
                    value={ch.rule}
                    aria-label={`${plat.label} reply rule`}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSocialConfig({
                        ...socialConfig,
                        channels: {
                          ...socialConfig.channels,
                          [plat.id]: { ...ch, rule: val },
                        },
                      });
                    }}
                    onBlur={(e) =>
                      void updateSocialConfig({
                        channels: {
                          ...socialConfig.channels,
                          [plat.id]: { ...ch, rule: e.target.value },
                        },
                      })
                    }
                    className="w-full bg-black/50 border border-white/10 rounded px-2 py-1 text-[10px] text-slate-300"
                  />

                  <div className="flex items-center justify-between text-[9px] font-mono text-slate-400">
                    <span>{ch.auth_method || ch.tone_override || "webhook"}</span>
                    <button
                      type="button"
                      onClick={() => {
                        const fullUrl = `${window.location.origin}${webhookPath}`;
                        void navigator.clipboard?.writeText(fullUrl);
                        setCopiedWebhook(plat.id);
                        setTimeout(() => setCopiedWebhook(null), 1500);
                      }}
                      className="hover:underline"
                      style={{ color: accentColor }}
                    >
                      {copiedWebhook === plat.id ? "Copied Webhook" : "Copy Webhook"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Incoming Social Message Tester & Live Transcript */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center pt-1">
          <select
            aria-label="Test social platform"
            value={testPlatform}
            onChange={(e) => setTestPlatform(e.target.value as SocialPlatformId)}
            className="md:col-span-2 bg-[#040810] border border-cyan-500/25 rounded px-2 py-1.5 text-xs text-slate-100"
          >
            <option value="whatsapp">WhatsApp</option>
            <option value="discord">Discord</option>
            <option value="telegram">Telegram</option>
            <option value="instagram">Instagram</option>
            <option value="messenger">Messenger</option>
            <option value="slack">Slack</option>
            <option value="x">X / Twitter</option>
            <option value="sms">Phone SMS</option>
          </select>
          <input
            type="text"
            value={testSender}
            onChange={(e) => setTestSender(e.target.value)}
            placeholder="Sender name"
            className="md:col-span-2 bg-[#040810] border border-cyan-500/25 rounded px-2.5 py-1.5 text-xs text-slate-100"
          />
          <input
            type="text"
            value={testText}
            onChange={(e) => setTestText(e.target.value)}
            placeholder="Simulate incoming message..."
            className="md:col-span-6 bg-[#040810] border border-cyan-500/25 rounded px-2.5 py-1.5 text-xs text-slate-100"
          />
          <button
            type="button"
            data-testid="test-social-reply-btn"
            disabled={sendingSocialTest}
            onClick={() => void handleSimulateSocialIncoming()}
            className="md:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded text-xs font-semibold text-slate-950"
            style={{ backgroundColor: accentColor }}
          >
            <Send className="w-3 h-3" />
            {sendingSocialTest ? "Replying..." : "Test Reply"}
          </button>
        </div>

        {socialMessages.length > 0 && (
          <div className="space-y-1.5 border-t border-cyan-500/15 pt-2">
            <div className="flex items-center justify-between text-[10px] font-mono text-slate-400">
              <span>RECENT SOCIAL AUTO-REPLIES ({socialMessages.length})</span>
              <button
                type="button"
                onClick={async () => {
                  await fetch("/api/social/messages", { method: "DELETE" });
                  setSocialMessages([]);
                }}
                className="inline-flex items-center gap-1 text-rose-300 hover:underline"
              >
                <Trash2 className="w-3 h-3" /> Clear Log
              </button>
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1 text-[10px] font-mono">
              {socialMessages.slice(0, 8).map((msg) => (
                <div key={msg.id} className="rounded border border-white/10 bg-[#040810] p-2 space-y-0.5">
                  <div className="flex items-center justify-between gap-2 text-slate-300">
                    <span>
                      <span className="uppercase font-bold" style={{ color: accentColor }}>
                        [{msg.platform}]
                      </span>{" "}
                      {msg.sender}: {msg.incoming_text}
                    </span>
                    <span className="text-[9px] text-slate-500 shrink-0">{msg.status}</span>
                  </div>
                  {msg.reply_text && (
                    <div className="text-emerald-300">Auto-Replied: {msg.reply_text}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 space-y-4">
          {/* Google Drive Cloud Sync */}
          <section className="rounded-xl border border-cyan-500/25 bg-[#060E1B] p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-cyan-50 flex items-center gap-2">
                <Cloud className="w-4 h-4 text-cyan-400" />
                Google Cloud Sync (Google Drive)
              </h2>
              {driveAuth.signedIn && (
                <button
                  type="button"
                  onClick={() => void handleGoogleSignOut()}
                  className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-200"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign out
                </button>
              )}
            </div>

            {!driveAuth.signedIn || !driveAuth.hasToken ? (
              <div className="space-y-3 rounded-lg border border-cyan-500/20 bg-[#040914] p-3.5">
                <p className="text-xs text-slate-300 leading-relaxed">
                  Sign in with your Google account to sync all JARVIS conversations and memories into a dedicated{" "}
                  <span className="font-mono text-cyan-300">{config.cloud_sync.drive_folder_name}</span>{" "}
                  folder on Google Drive.
                </p>
                {/* Official Google Sign-In Button Styling */}
                <button
                  type="button"
                  disabled={syncBusy}
                  onClick={() => void handleGoogleSignIn()}
                  className="inline-flex items-center gap-3 px-4 py-2 rounded border border-[#747775] bg-white hover:bg-[#f8f9fa] text-[#1f1f1f] text-xs font-medium shadow-sm transition-colors"
                >
                  <svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true">
                    <path
                      fill="#EA4335"
                      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                    />
                    <path
                      fill="#4285F4"
                      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                    />
                    <path
                      fill="#34A853"
                      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                    />
                  </svg>
                  <span>Sign in with Google</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3 rounded-lg border border-cyan-500/20 bg-[#040914] p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-cyan-100 font-medium">
                    {driveAbout?.user?.emailAddress || driveAuth.email}
                  </span>
                  <span className="font-mono text-slate-400 tabular-nums">
                    {driveAbout?.storageQuota?.usage
                      ? `${(Number(driveAbout.storageQuota.usage) / 1024 / 1024).toFixed(1)} MB used`
                      : "Drive Connected"}
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={syncBusy}
                    onClick={() => void handlePushToDrive()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-950"
                    style={{ backgroundColor: accentColor }}
                  >
                    <CloudUpload className="w-3.5 h-3.5" />
                    Sync Conversations to Drive
                  </button>
                  {driveFiles[0] && (
                    <>
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() => void handlePullFromDrive(driveFiles[0].id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-cyan-500/35 text-xs text-cyan-100 hover:bg-cyan-500/10"
                      >
                        <CloudDownload className="w-3.5 h-3.5" />
                        Pull & Merge
                      </button>
                      <button
                        type="button"
                        disabled={syncBusy}
                        onClick={() =>
                          setPendingConfirm({ type: "delete", targetFile: driveFiles[0] })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-red-500/35 text-xs text-red-300 hover:bg-red-950/40"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>

                {driveFiles.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-400">
                    Remote file: {driveFiles[0].name} (updated{" "}
                    {driveFiles[0].modifiedTime
                      ? new Date(driveFiles[0].modifiedTime).toLocaleString()
                      : "recently"}
                    )
                  </div>
                )}
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={config.cloud_sync.encrypt_before_upload}
                onChange={(e) =>
                  void onUpdateConfig({
                    cloud_sync: { ...config.cloud_sync, encrypt_before_upload: e.target.checked },
                  })
                }
                className="accent-cyan-400"
              />
              Encrypt conversation snapshot with local AES-256-GCM vault key
            </label>

            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Last Sync Timestamp</span>
              <span className="font-mono tabular-nums text-slate-200">
                {config.cloud_sync.last_sync_iso
                  ? new Date(config.cloud_sync.last_sync_iso).toLocaleString()
                  : "Never"}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleExportVault()}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg border border-cyan-500/30 text-xs font-medium text-cyan-100 hover:bg-cyan-500/10"
            >
              <Download className="w-3.5 h-3.5" />
              Download Local JSON Snapshot
            </button>

            {syncMessage && <p className="text-xs text-emerald-400">{syncMessage}</p>}
            {syncError && <p className="text-xs text-red-400">{syncError}</p>}
          </section>

          {/* Appearance */}
          <section className="rounded-xl border border-cyan-500/25 bg-[#060E1B] p-4 space-y-4">
            <h2 className="text-sm font-semibold text-cyan-50">HUD Surface & Accent</h2>
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-300">Accent Color</span>
              <div className="flex items-center gap-2">
                {ACCENT_PRESETS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Select accent ${c}`}
                    onClick={() => void onUpdateConfig({ ui: { ...config.ui, accent_color: c } })}
                    className={`w-6 h-6 rounded-md border ${
                      config.ui.accent_color === c ? "border-white scale-110" : "border-slate-700"
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs text-slate-300">
                <label htmlFor="opacity-slider">HUD Opacity</label>
                <span className="font-mono tabular-nums">{Math.round(config.ui.window_opacity * 100)}%</span>
              </div>
              <input
                id="opacity-slider"
                type="range"
                min={0.75}
                max={1.0}
                step={0.01}
                value={config.ui.window_opacity}
                onChange={(e) =>
                  void onUpdateConfig({ ui: { ...config.ui, window_opacity: Number(e.target.value) } })
                }
                className="w-full accent-cyan-400"
              />
            </div>

            {telemetry && (
              <dl className="grid grid-cols-2 gap-2 text-xs border-t border-cyan-500/15 pt-3">
                <dt className="text-slate-400">Host</dt>
                <dd className="font-mono text-slate-200 text-right">{telemetry.hostname}</dd>
                <dt className="text-slate-400">Platform</dt>
                <dd className="font-mono text-slate-200 text-right">
                  {telemetry.platform} ({telemetry.arch})
                </dd>
                <dt className="text-slate-400">Disk</dt>
                <dd className="font-mono text-slate-200 text-right tabular-nums">
                  {telemetry.disk.used_pct}%
                </dd>
              </dl>
            )}
          </section>
        </div>

        {/* Long-Term Memory CRUD */}
        <section className="lg:col-span-6 rounded-xl border border-cyan-500/25 bg-[#060E1B] p-4 space-y-4 flex flex-col">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-cyan-50">Persistent Long-Term Memory</h2>
            <div className="flex items-center gap-1.5">
              <Search className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                value={memSearch}
                onChange={(e) => {
                  setMemSearch(e.target.value);
                  void loadMemories(e.target.value);
                }}
                placeholder="Filter memories..."
                aria-label="Filter memories"
                className="bg-[#040810] border border-cyan-500/25 rounded-md px-2.5 py-1 text-xs text-slate-100"
              />
            </div>
          </div>

          <form onSubmit={handleAddMemory} className="grid grid-cols-12 gap-2">
            <input
              type="text"
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              placeholder="Category"
              aria-label="Memory category"
              className="col-span-3 bg-[#040810] border border-cyan-500/25 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
            />
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="Fact key"
              aria-label="Memory key"
              className="col-span-3 bg-[#040810] border border-cyan-500/25 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
            />
            <input
              type="text"
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              placeholder="Value"
              aria-label="Memory value"
              className="col-span-4 bg-[#040810] border border-cyan-500/25 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
            />
            <button
              type="submit"
              aria-label="Save memory"
              className="col-span-2 inline-flex items-center justify-center gap-1 rounded-lg text-xs font-semibold text-slate-950"
              style={{ backgroundColor: accentColor }}
            >
              <Plus className="w-3.5 h-3.5" />
              Add
            </button>
          </form>

          <div className="divide-y divide-cyan-500/15 overflow-y-auto max-h-[480px]">
            {memories.map((m) => (
              <div key={m.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-slate-400">
                    {m.category} · <span className="font-mono text-cyan-200">{m.key}</span>
                  </div>
                  <div className="text-sm text-slate-100 break-words mt-0.5">{m.value}</div>
                </div>
                <button
                  type="button"
                  onClick={() => void handleDeleteMemory(m.id)}
                  aria-label={`Delete memory ${m.key}`}
                  className="p-1.5 rounded text-slate-500 hover:text-red-400 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
