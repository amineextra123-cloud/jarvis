import { useEffect, useState } from "react";
import {
  Cloud,
  CloudDownload,
  CloudUpload,
  Download,
  LogOut,
  Plus,
  Search,
  Trash2,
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
import type { JarvisConfig, MemoryItem, SystemTelemetry } from "../types/jarvis";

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

  const loadMemories = async (q = memSearch) => {
    const resp = await fetch(`/api/memories?q=${encodeURIComponent(q)}`);
    const data = await resp.json();
    setMemories(data.memories || []);
  };

  useEffect(() => {
    void loadMemories("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
          Google Cloud Conversation Sync, Memory & HUD Appearance
        </h1>
        <p className="text-xs text-slate-400 mt-1">
          Sync all conversations to Google Drive, export encrypted local backups, manage long-term memory, and inspect diagnostics.
        </p>
      </div>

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
