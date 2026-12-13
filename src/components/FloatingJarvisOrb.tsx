import { useEffect, useRef, useState } from "react";
import {
  Download,
  ExternalLink,
  Globe,
  Maximize2,
  Mic,
  Settings,
  Terminal,
  Volume2,
  X,
} from "lucide-react";
import {
  BrowserSpeechFallback,
  isBrowserSpeechRecognitionSupported,
  speakJarvisReply,
  stopJarvisSpeech,
  unlockPlaybackFromGesture,
} from "../lib/audioEngine";
import type { HudTheme } from "../lib/themes";
import type { JarvisConfig } from "../types/jarvis";

interface FloatingJarvisOrbProps {
  config: JarvisConfig;
  theme: HudTheme;
  trayMinimized: boolean;
  onToggleTrayMinimized: () => void;
  onUpdateUi: (patch: Partial<JarvisConfig["ui"]>) => Promise<void>;
  onOpenSettings: () => void;
  onOpenWebsite?: () => void;
  onToggleDictation?: () => void;
  onSendSummaryToChat?: (summary: string) => void;
}

type OrbPreset = "bottom-right" | "bottom-left" | "top-right" | "top-left" | "center" | "custom";

function computePresetCoords(
  preset: OrbPreset,
  size: number,
  customX?: number,
  customY?: number
): { x: number; y: number } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const margin = 16;
  switch (preset) {
    case "top-left":
      return { x: margin, y: margin };
    case "top-right":
      return { x: Math.max(0, vw - size - margin), y: margin };
    case "bottom-left":
      return { x: margin, y: Math.max(0, vh - size - margin) };
    case "center":
      return { x: Math.round((vw - size) / 2), y: Math.round((vh - size) / 2) };
    case "custom":
      return {
        x: Math.min(Math.max(0, customX ?? vw - size - 20), Math.max(0, vw - size)),
        y: Math.min(Math.max(0, customY ?? vh - size - 20), Math.max(0, vh - size)),
      };
    case "bottom-right":
    default:
      return { x: Math.max(0, vw - size - margin), y: Math.max(0, vh - size - margin) };
  }
}

export function FloatingJarvisOrb({
  config,
  theme,
  trayMinimized,
  onToggleTrayMinimized,
  onUpdateUi,
  onOpenSettings,
  onToggleDictation,
  onSendSummaryToChat,
}: FloatingJarvisOrbProps) {
  const enabled = config.ui.floating_orb_enabled !== false;
  const size = Math.min(84, Math.max(40, Number(config.ui.floating_orb_size || 54)));
  const preset = (config.ui.floating_orb_position || "bottom-right") as OrbPreset;

  const [pos, setPos] = useState<{ x: number; y: number }>(() =>
    computePresetCoords(preset, size, config.ui.floating_orb_x, config.ui.floating_orb_y)
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("");
  const [listeningVoice, setListeningVoice] = useState(false);
  const [summaryOut, setSummaryOut] = useState("");
  const [busy, setBusy] = useState(false);
  const speechRef = useRef<BrowserSpeechFallback | null>(null);

  const dragRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  }>({ active: false, startX: 0, startY: 0, origX: 0, origY: 0, moved: false });

  useEffect(() => {
    setPos(computePresetCoords(preset, size, config.ui.floating_orb_x, config.ui.floating_orb_y));
  }, [preset, size, config.ui.floating_orb_x, config.ui.floating_orb_y]);

  useEffect(() => {
    const onResize = () => {
      setPos(computePresetCoords(preset, size, config.ui.floating_orb_x, config.ui.floating_orb_y));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [preset, size, config.ui.floating_orb_x, config.ui.floating_orb_y]);

  useEffect(() => {
    return () => {
      speechRef.current?.stop();
    };
  }, []);

  // Hidden while main JARVIS window is open; appears automatically when window is closed/minimized to background
  if (!trayMinimized || !enabled) {
    return null;
  }

  const speakSummaryAloud = (text: string) => {
    unlockPlaybackFromGesture();
    speakJarvisReply(
      text,
      {
        enabled: true,
        rate: config.voice.tts_speed ?? 1.0,
        pitch: config.voice.tts_pitch ?? 1.0,
        changer: config.voice.voice_changer_preset,
        fastWhisper: false,
        lang: config.ui.language,
      },
      () => setVoiceStatus("Speaking summary aloud..."),
      () => setVoiceStatus("")
    );
  };

  const runVoiceSummarize = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean || busy) return;
    setBusy(true);
    setVoiceStatus("Summarizing by sound...");
    try {
      const resp = await fetch("/api/summarize-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: clean }),
      });
      const data = await resp.json();
      const result = data.summary || data.error || "Unable to summarize this page.";
      setSummaryOut(result);
      speakSummaryAloud(result);
    } finally {
      setBusy(false);
    }
  };

  const grabPageOrSelectionForSound = () => {
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 20) {
      void runVoiceSummarize(sel);
      return;
    }
    const visibleText = (document.body?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 6000);
    void runVoiceSummarize(visibleText || "JARVIS background companion ready.");
  };

  const startSoundOnlySummary = () => {
    unlockPlaybackFromGesture();
    stopJarvisSpeech();

    if (!isBrowserSpeechRecognitionSupported()) {
      grabPageOrSelectionForSound();
      return;
    }

    if (!speechRef.current) {
      speechRef.current = new BrowserSpeechFallback();
    }

    setListeningVoice(true);
    setVoiceStatus('Listening — say "summarize for me this page"');
    const started = speechRef.current.start({
      lang: config.ui.language || "en",
      continuousLoop: false,
      onInterim: (txt) => setVoiceStatus(`Hearing: ${txt}`),
      onFinal: (spoken) => {
        setListeningVoice(false);
        if (/summarize|summary|page|text|read/i.test(spoken)) {
          grabPageOrSelectionForSound();
        } else if (spoken.trim()) {
          void runVoiceSummarize(spoken.trim());
        } else {
          grabPageOrSelectionForSound();
        }
      },
      onFatalError: () => {
        setListeningVoice(false);
        grabPageOrSelectionForSound();
      },
    });

    if (!started) {
      setListeningVoice(false);
      grabPageOrSelectionForSound();
    }
  };

  const popOutFloatingOrbWindow = async () => {
    unlockPlaybackFromGesture();
    const docPip = (
      window as unknown as {
        documentPictureInPicture?: {
          requestWindow: (opts: { width: number; height: number }) => Promise<Window>;
        };
      }
    ).documentPictureInPicture;

    if (docPip?.requestWindow) {
      try {
        const pipWin = await docPip.requestWindow({ width: 250, height: 220 });
        pipWin.document.head.innerHTML = `<title>JARVIS Companion</title><style>
          body{margin:0;height:100vh;background:${theme.bgBase};color:${theme.textPrimary};font-family:system-ui,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:12px;box-sizing:border-box;text-align:center;}
          button{cursor:pointer;border-radius:9999px;border:2px solid ${theme.accent};background:${theme.bgPanel};color:${theme.accent};padding:8px 14px;font-size:12px;font-weight:600;}
          .orb{width:56px;height:56px;display:flex;align-items:center;justify-content:center;padding:0;}
          .note{font-size:11px;color:${theme.textMuted};}
        </style>`;
        pipWin.document.body.innerHTML = `
          <button class="orb" id="pip-voice" title="Speak Command / Summarize Page">
            <svg width="30" height="30" viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="15" stroke="currentColor" stroke-width="2" stroke-dasharray="5 3"/><circle cx="20" cy="20" r="9" stroke="currentColor" stroke-width="2"/><circle cx="20" cy="20" r="3.5" fill="currentColor"/></svg>
          </button>
          <div class="note" id="pip-status">Always-on top across desktop & tabs</div>
          <button id="pip-restore">Restore Main Window</button>
        `;
        pipWin.document.getElementById("pip-voice")?.addEventListener("click", () => {
          startSoundOnlySummary();
        });
        pipWin.document.getElementById("pip-restore")?.addEventListener("click", () => {
          onToggleTrayMinimized();
          pipWin.close();
        });
        setMenuOpen(false);
        return;
      } catch {
        // Fallback to compact popup window below
      }
    }

    const fallbackLink = document.createElement("a");
    fallbackLink.href = "/api/browser-companion/mini-orb";
    fallbackLink.target = "_blank";
    fallbackLink.rel = "noopener noreferrer";
    fallbackLink.click();
    setMenuOpen(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pos.x,
      origY: pos.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      dragRef.current.moved = true;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const nx = Math.min(Math.max(0, dragRef.current.origX + dx), Math.max(0, vw - size));
    const ny = Math.min(Math.max(0, dragRef.current.origY + dy), Math.max(0, vh - size));
    setPos({ x: nx, y: ny });
  };

  const handlePointerUp = () => {
    if (!dragRef.current.active) return;
    const wasMoved = dragRef.current.moved;
    dragRef.current.active = false;
    if (wasMoved) {
      void onUpdateUi({
        floating_orb_position: "custom",
        floating_orb_x: Math.round(pos.x),
        floating_orb_y: Math.round(pos.y),
      });
    } else {
      setMenuOpen((v) => !v);
    }
  };

  const snapPreset = (next: OrbPreset) => {
    const nextCoords = computePresetCoords(next, size);
    setPos(nextCoords);
    void onUpdateUi({
      floating_orb_position: next,
      floating_orb_x: nextCoords.x,
      floating_orb_y: nextCoords.y,
    });
  };

  const panelLeft = pos.x > (typeof window !== "undefined" ? window.innerWidth / 2 : 700);
  const panelTop = pos.y > (typeof window !== "undefined" ? window.innerHeight / 2 : 450);

  return (
    <div
      data-testid="floating-jarvis-orb-root"
      className="fixed z-50 select-none"
      style={{ left: `${pos.x}px`, top: `${pos.y}px` }}
    >
      {/* Draggable Customizable Emblem Button */}
      <button
        type="button"
        data-testid="floating-jarvis-orb-btn"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        title="JARVIS Background Icon (Drag anywhere · Click for Voice Summarize, Pop-Out, or Restore)"
        aria-label="JARVIS Floating Assistant"
        className="rounded-full border-2 flex items-center justify-center shadow-2xl transition-transform active:scale-95 cursor-grab active:cursor-grabbing relative"
        style={{
          width: `${size}px`,
          height: `${size}px`,
          backgroundColor: theme.bgPanel,
          borderColor: listeningVoice ? "#10B981" : theme.borderStrong,
          color: listeningVoice ? "#10B981" : theme.accent,
          boxShadow: `0 8px 28px rgba(0,0,0,0.45), 0 0 16px ${theme.accentSoft}`,
        }}
      >
        <svg viewBox="0 0 40 40" className="w-[62%] h-[62%]" fill="none" aria-hidden="true">
          <circle cx="20" cy="20" r="16" stroke="currentColor" strokeWidth="1.8" strokeDasharray="5 3" />
          <circle cx="20" cy="20" r="10" stroke="currentColor" strokeWidth="1.8" />
          <circle cx="20" cy="20" r="3.8" fill="currentColor" />
        </svg>
      </button>

      {/* Sound-First Quick Popover Menu */}
      {menuOpen && (
        <div
          data-testid="floating-orb-menu"
          className="absolute w-72 rounded-xl border p-3 shadow-2xl space-y-2.5 text-xs z-50"
          style={{
            backgroundColor: theme.bgPanel,
            borderColor: theme.borderStrong,
            color: theme.textPrimary,
            ...(panelLeft ? { right: 0 } : { left: 0 }),
            ...(panelTop ? { bottom: `${size + 10}px` } : { top: `${size + 10}px` }),
          }}
        >
          <div className="flex items-center justify-between px-0.5 pb-1.5 border-b" style={{ borderColor: theme.border }}>
            <span className="font-mono font-semibold text-[11px]" style={{ color: theme.accent }}>
              JARVIS BACKGROUND ORB
            </span>
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              aria-label="Close floating menu"
              style={{ color: theme.textMuted }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1.5">
            <button
              type="button"
              data-testid="orb-summarize-btn"
              onClick={startSoundOnlySummary}
              className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg border text-left font-medium hover:opacity-90"
              style={{
                borderColor: listeningVoice ? "#10B981" : theme.borderStrong,
                backgroundColor: theme.accentSoft,
                color: listeningVoice ? "#10B981" : theme.accent,
              }}
            >
              <Volume2 className="w-3.5 h-3.5 shrink-0" />
              {listeningVoice ? "Listening... Speak Now" : "Voice Summarize Page (Sound Only)"}
            </button>

            {onToggleDictation && (
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onToggleDictation();
                }}
                className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-left hover:opacity-85"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Mic className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
                Speak Any Command to JARVIS
              </button>
            )}

            <button
              type="button"
              data-testid="orb-popout-btn"
              onClick={() => void popOutFloatingOrbWindow()}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-left hover:opacity-85"
              style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" style={{ color: theme.accent }} />
              Detach Outside Window (Always on Top)
            </button>

            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onToggleTrayMinimized();
              }}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg border text-left font-medium hover:opacity-90"
              style={{ borderColor: theme.borderStrong, backgroundColor: theme.bgCard, color: theme.accent }}
            >
              <Maximize2 className="w-3.5 h-3.5 shrink-0" />
              Restore Main Window
            </button>

            {(voiceStatus || summaryOut) && (
              <div
                data-testid="orb-summary-output"
                className="rounded-lg border p-2 text-[11px] space-y-1.5"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                {voiceStatus && <div className="font-mono text-[10px]" style={{ color: theme.accent }}>{voiceStatus}</div>}
                {summaryOut && <p className="leading-relaxed line-clamp-4">{summaryOut}</p>}
                {summaryOut && onSendSummaryToChat && (
                  <button
                    type="button"
                    onClick={() => {
                      onSendSummaryToChat(`Page summary:\n${summaryOut}`);
                      setMenuOpen(false);
                    }}
                    className="px-2 py-0.5 rounded text-[10px] font-semibold"
                    style={{ backgroundColor: theme.accent, color: theme.isLight ? "#FFFFFF" : "#09090B" }}
                  >
                    Save to Memory
                  </button>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-1.5">
              <a
                href="/website"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setMenuOpen(false)}
                className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-[11px]"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Globe className="w-3 h-3" style={{ color: theme.accent }} />
                Website
              </a>
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenSettings();
                }}
                className="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-[11px]"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Settings className="w-3 h-3" style={{ color: theme.accent }} />
                Settings
              </button>
            </div>
          </div>

          {/* Browser Companion Overlay Downloads for Cross-Tab Floating Outside Window */}
          <div className="pt-1.5 border-t space-y-1.5" style={{ borderColor: theme.border }}>
            <div className="text-[10px] font-mono" style={{ color: theme.textMuted }}>
              Snap Position (or drag orb anywhere)
            </div>
            <div className="grid grid-cols-5 gap-1 text-[10px] font-mono">
              {(
                [
                  { id: "top-left", label: "TL" },
                  { id: "top-right", label: "TR" },
                  { id: "center", label: "MID" },
                  { id: "bottom-left", label: "BL" },
                  { id: "bottom-right", label: "BR" },
                ] as Array<{ id: OrbPreset; label: string }>
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => snapPreset(p.id)}
                  className="py-1 rounded border"
                  style={{
                    borderColor: preset === p.id ? theme.accent : theme.border,
                    backgroundColor: preset === p.id ? theme.accentSoft : theme.bgCard,
                    color: preset === p.id ? theme.accent : theme.textMuted,
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5 pt-0.5 text-[10px]">
              <a
                href="/api/browser-companion/chrome-extension.zip"
                download="jarvis-browser-extension.zip"
                className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded border hover:opacity-90"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Download className="w-3 h-3" style={{ color: theme.accent }} />
                Browser Overlay
              </a>
              <a
                href="/api/browser-companion/userscript"
                download="jarvis-browser-companion.user.js"
                className="inline-flex items-center gap-1 px-2 py-1 rounded border hover:opacity-90"
                style={{ borderColor: theme.border, backgroundColor: theme.bgCard, color: theme.textPrimary }}
              >
                <Terminal className="w-3 h-3" style={{ color: theme.accent }} />
                Script
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
