import { buildZipBuffer } from "./zipBuilder.ts";

const COMPANION_CORE_JS = `(function() {
  if (window.__jarvisCompanionMounted) return;
  window.__jarvisCompanionMounted = true;

  var JARVIS_ORIGIN = localStorage.getItem("jarvis_companion_origin") || "http://localhost:3000";
  var savedPos = {};
  try { savedPos = JSON.parse(localStorage.getItem("jarvis_orb_pos") || "{}"); } catch {}

  var host = document.createElement("div");
  host.id = "jarvis-companion-shadow-host";
  host.style.cssText = "position:fixed;z-index:2147483647;top:0;left:0;width:0;height:0;";
  document.documentElement.appendChild(host);

  var shadow = host.attachShadow({ mode: "open" });
  var style = document.createElement("style");
  style.textContent = \`
    .orb {
      position: fixed;
      width: 54px;
      height: 54px;
      border-radius: 9999px;
      background: #0a0a0a;
      color: #ffffff;
      border: 2px solid rgba(255,255,255,0.75);
      box-shadow: 0 10px 28px rgba(0,0,0,0.45);
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: grab;
      user-select: none;
      touch-action: none;
      transition: transform 0.14s ease;
    }
    .orb:hover { transform: scale(1.06); }
    .panel {
      position: fixed;
      width: 340px;
      max-width: calc(100vw - 24px);
      background: #0d0d0f;
      color: #f4f4f5;
      border: 1px solid rgba(255,255,255,0.28);
      border-radius: 14px;
      padding: 14px;
      font: 13px/1.45 system-ui, -apple-system, sans-serif;
      box-shadow: 0 18px 42px rgba(0,0,0,0.65);
      display: none;
      flex-direction: column;
      gap: 10px;
    }
    .panel.open { display: flex; }
    .hdr { display: flex; justify-content: space-between; align-items: center; font-weight: 700; font-size: 12px; letter-spacing: 0.08em; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; }
    button {
      background: #18181b;
      color: #f4f4f5;
      border: 1px solid rgba(255,255,255,0.2);
      border-radius: 8px;
      padding: 6px 10px;
      font-size: 12px;
      cursor: pointer;
    }
    button.primary { background: #ffffff; color: #09090b; font-weight: 600; border-color: #ffffff; }
    .out {
      background: #050507;
      border: 1px solid rgba(255,255,255,0.14);
      border-radius: 8px;
      padding: 10px;
      max-height: 220px;
      overflow-y: auto;
      white-space: pre-wrap;
      font-size: 12px;
      color: #e4e4e7;
    }
    .anchors button { padding: 4px 7px; font-size: 10px; font-family: monospace; }
  \`;
  shadow.appendChild(style);

  var orb = document.createElement("button");
  orb.className = "orb";
  orb.type = "button";
  orb.title = "JARVIS Floating Companion (Drag anywhere · Click to summarize page)";
  orb.innerHTML = '<svg width="28" height="28" viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="15" stroke="currentColor" stroke-width="2" stroke-dasharray="5 3"/><circle cx="20" cy="20" r="9" stroke="currentColor" stroke-width="2"/><circle cx="20" cy="20" r="3.5" fill="currentColor"/></svg>';

  var panel = document.createElement("div");
  panel.className = "panel";
  panel.innerHTML = \`
    <div class="hdr">
      <span>J.A.R.V.I.S · PAGE COMPANION</span>
      <button type="button" id="j-close">✕</button>
    </div>
    <div class="row">
      <button type="button" class="primary" id="j-sum">Summarize This Page</button>
      <button type="button" id="j-voice">Voice Command</button>
      <button type="button" id="j-speak">Read Aloud</button>
    </div>
    <div class="anchors row">
      <button type="button" data-snap="tl">TL</button>
      <button type="button" data-snap="tr">TR</button>
      <button type="button" data-snap="mid">MID</button>
      <button type="button" data-snap="bl">BL</button>
      <button type="button" data-snap="br">BR</button>
    </div>
    <div class="out" id="j-out">Click "Summarize This Page" or use "Voice Command" and say "summarize for me this page".</div>
  \`;

  shadow.appendChild(orb);
  shadow.appendChild(panel);

  var x = typeof savedPos.x === "number" ? savedPos.x : Math.max(16, window.innerWidth - 76);
  var y = typeof savedPos.y === "number" ? savedPos.y : Math.max(16, window.innerHeight - 76);

  function positionElements() {
    x = Math.min(Math.max(8, x), Math.max(8, window.innerWidth - 62));
    y = Math.min(Math.max(8, y), Math.max(8, window.innerHeight - 62));
    orb.style.left = x + "px";
    orb.style.top = y + "px";
    var px = Math.min(Math.max(12, x > window.innerWidth / 2 ? x - 286 : x), Math.max(12, window.innerWidth - 352));
    var py = Math.min(Math.max(12, y > window.innerHeight / 2 ? y - 270 : y + 64), Math.max(12, window.innerHeight - 280));
    panel.style.left = px + "px";
    panel.style.top = py + "px";
  }
  positionElements();
  window.addEventListener("resize", positionElements);

  var drag = { active: false, sx: 0, sy: 0, ox: 0, oy: 0, moved: false };
  orb.addEventListener("pointerdown", function(e) {
    orb.setPointerCapture(e.pointerId);
    drag = { active: true, sx: e.clientX, sy: e.clientY, ox: x, oy: y, moved: false };
  });
  orb.addEventListener("pointermove", function(e) {
    if (!drag.active) return;
    var dx = e.clientX - drag.sx;
    var dy = e.clientY - drag.sy;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) drag.moved = true;
    x = drag.ox + dx;
    y = drag.oy + dy;
    positionElements();
  });
  orb.addEventListener("pointerup", function() {
    if (!drag.active) return;
    drag.active = false;
    if (drag.moved) {
      try { localStorage.setItem("jarvis_orb_pos", JSON.stringify({ x: x, y: y })); } catch {}
    } else {
      panel.classList.toggle("open");
    }
  });

  shadow.getElementById("j-close").addEventListener("click", function() {
    panel.classList.remove("open");
  });

  Array.from(shadow.querySelectorAll("[data-snap]")).forEach(function(btn) {
    btn.addEventListener("click", function() {
      var mode = btn.getAttribute("data-snap");
      if (mode === "tl") { x = 18; y = 18; }
      else if (mode === "tr") { x = window.innerWidth - 74; y = 18; }
      else if (mode === "mid") { x = Math.round((window.innerWidth - 54) / 2); y = Math.round((window.innerHeight - 54) / 2); }
      else if (mode === "bl") { x = 18; y = window.innerHeight - 74; }
      else { x = window.innerWidth - 74; y = window.innerHeight - 74; }
      positionElements();
      try { localStorage.setItem("jarvis_orb_pos", JSON.stringify({ x: x, y: y })); } catch {}
    });
  });

  var outEl = shadow.getElementById("j-out");
  var lastSummary = "";

  function speakText(txt) {
    if (!txt || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    setTimeout(function() {
      var u = new SpeechSynthesisUtterance(txt);
      u.volume = 1.0;
      window.speechSynthesis.speak(u);
    }, 40);
  }

  async function summarizePage() {
    var sel = (window.getSelection() && window.getSelection().toString() || "").trim();
    var text = sel.length > 25 ? sel : (document.body.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 7500);
    if (!text) {
      outEl.textContent = "No readable text found on this page.";
      return;
    }
    outEl.textContent = "Summarizing page by voice...";
    try {
      var resp = await fetch(JARVIS_ORIGIN + "/api/summarize-text", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text })
      });
      var data = await resp.json();
      lastSummary = data.summary || data.error || "Unable to summarize.";
      outEl.textContent = lastSummary;
      if (data.summary) speakText(lastSummary);
    } catch (err) {
      outEl.textContent = "Start JARVIS on " + JARVIS_ORIGIN + " to enable page summarization (" + err.message + ").";
    }
  }

  shadow.getElementById("j-sum").addEventListener("click", summarizePage);
  shadow.getElementById("j-speak").addEventListener("click", function() {
    speakText(lastSummary || outEl.textContent || "");
  });

  shadow.getElementById("j-voice").addEventListener("click", function() {
    var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      summarizePage();
      return;
    }
    var rec = new SR();
    rec.lang = "en-US";
    outEl.textContent = "Listening... say \\"summarize for me this page\\"";
    rec.onresult = function(ev) {
      var spoken = (ev.results && ev.results[0] && ev.results[0][0] && ev.results[0][0].transcript) || "";
      if (/summarize|summary|page|text/i.test(spoken)) summarizePage();
      else {
        outEl.textContent = "Heard: " + spoken;
        speakText(spoken);
      }
    };
    rec.onerror = function() { summarizePage(); };
    rec.start();
  });
})();`;

export function buildUserscriptSource(): string {
  return `// ==UserScript==
// @name         JARVIS Floating Browser Companion
// @namespace    jarvis-mark-lvi
// @version      1.0.0
// @description  Adds a draggable floating JARVIS icon in your corner or screen center to summarize any browser page on click or voice command.
// @match        *://*/*
// @grant        none
// ==/UserScript==

${COMPANION_CORE_JS}
`;
}

export function buildChromeExtensionZip(): Buffer {
  const manifest = {
    manifest_version: 3,
    name: "JARVIS Mark LVI Browser Companion",
    version: "1.0.0",
    description:
      "Floating draggable JARVIS icon in browser pages. Click or say 'summarize for me this page' to get instant summaries.",
    permissions: ["activeTab", "scripting"],
    host_permissions: ["http://localhost:3000/*", "http://127.0.0.1:3000/*"],
    content_scripts: [
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["content.js"],
        run_at: "document_idle",
      },
    ],
    action: {
      default_title: "JARVIS Companion",
      default_popup: "popup.html",
    },
  };

  const popupHtml = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>
body{margin:0;padding:14px;width:270px;background:#09090b;color:#f4f4f5;font:13px/1.45 system-ui,sans-serif}
h3{margin:0 0 6px;font-size:13px;letter-spacing:.08em}
p{margin:0 0 10px;color:#a1a1aa;font-size:12px}
a{display:inline-block;padding:6px 10px;background:#fff;color:#09090b;text-decoration:none;border-radius:6px;font-weight:600;font-size:12px}
</style></head>
<body>
<h3>J.A.R.V.I.S COMPANION</h3>
<p>The draggable floating JARVIS icon is active on every webpage. Drag it to any corner or the center of your screen.</p>
<a href="http://localhost:3000" target="_blank" rel="noreferrer">Open JARVIS HUD</a>
</body>
</html>`;

  return buildZipBuffer([
    { name: "manifest.json", content: JSON.stringify(manifest, null, 2) },
    { name: "content.js", content: COMPANION_CORE_JS },
    { name: "popup.html", content: popupHtml },
  ]);
}
