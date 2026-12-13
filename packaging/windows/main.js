const { app, BrowserWindow, Tray, Menu, globalShortcut, nativeImage, shell, screen, ipcMain } = require("electron");
const { spawn } = require("child_process");
const path = require("path");
const http = require("http");

let mainWindow = null;
let floatingOrbWindow = null;
let tray = null;
let serverProc = null;
let isQuitting = false;

const PORT = process.env.PORT || "3000";
const APP_URL = `http://127.0.0.1:${PORT}`;

function resolveAppRoot() {
  const bundledApp = path.join(__dirname, "app");
  return require("fs").existsSync(path.join(bundledApp, "server.ts")) ? bundledApp : path.resolve(__dirname, "..", "..");
}

function startBackendServer() {
  const root = resolveAppRoot();
  const tsxBin = process.platform === "win32" ? "npx.cmd" : "npx";
  serverProc = spawn(tsxBin, ["--yes", "tsx", "server.ts"], {
    cwd: root,
    env: { ...process.env, PORT },
    windowsHide: true,
    stdio: "ignore",
  });
}

function waitForServer(attempts = 40) {
  return new Promise((resolve) => {
    const check = (left) => {
      http
        .get(`${APP_URL}/api/config`, (res) => {
          res.resume();
          resolve(true);
        })
        .on("error", () => {
          if (left <= 1) resolve(false);
          else setTimeout(() => check(left - 1), 350);
        });
    };
    check(attempts);
  });
}

function createFloatingOrbWindow() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  floatingOrbWindow = new BrowserWindow({
    width: 74,
    height: 74,
    x: Math.max(16, width - 94),
    y: Math.max(16, height - 94),
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    show: false,
    hasShadow: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const html = `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden;user-select:none;">
    <div id="orb" title="JARVIS Background Orb (Drag anywhere on desktop · Double-click to restore)"
      style="-webkit-app-region:drag;width:64px;height:64px;margin:5px;border-radius:9999px;background:#09090b;border:2px solid #ffffff;box-shadow:0 8px 22px rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;color:#ffffff;cursor:grab;">
      <button id="btn" style="-webkit-app-region:no-drag;background:transparent;border:none;color:#ffffff;cursor:pointer;width:36px;height:36px;padding:0;display:flex;align-items:center;justify-content:center;">
        <svg width="30" height="30" viewBox="0 0 40 40" fill="none"><circle cx="20" cy="20" r="15" stroke="currentColor" stroke-width="2" stroke-dasharray="5 3"/><circle cx="20" cy="20" r="9" stroke="currentColor" stroke-width="2"/><circle cx="20" cy="20" r="3.5" fill="currentColor"/></svg>
      </button>
    </div>
    <script>
      document.getElementById("btn").addEventListener("dblclick", () => { window.location.hash = "#restore"; });
      document.getElementById("btn").addEventListener("click", () => { window.location.hash = "#restore"; });
    </script>
  </body></html>`;

  floatingOrbWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  floatingOrbWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  floatingOrbWindow.webContents.on("did-navigate-in-page", (_ev, navUrl) => {
    if (navUrl.endsWith("#restore")) {
      showMainWindow();
    }
  });
}

function showMainWindow() {
  if (floatingOrbWindow && !floatingOrbWindow.isDestroyed()) {
    floatingOrbWindow.hide();
  }
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
}

function hideToBackgroundTray() {
  if (mainWindow) {
    mainWindow.hide();
  }
  if (floatingOrbWindow && !floatingOrbWindow.isDestroyed()) {
    floatingOrbWindow.showInactive();
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: "JARVIS — MARK LVI",
    autoHideMenuBar: true,
    backgroundColor: "#02070d",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadURL(APP_URL);

  // Steam-style hide-to-tray when closing window while keeping backend alive & showing desktop floating orb
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      hideToBackgroundTray();
    }
  });
}

function createTray() {
  const root = resolveAppRoot();
  const iconPath = path.join(root, "public", "assets", "aistudio", "29493017_89686308.png");
  const icon = require("fs").existsSync(iconPath) ? nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }) : nativeImage.createEmpty();

  tray = new Tray(icon);
  tray.setToolTip("JARVIS MARK LVI — Running in background tray");
  const menu = Menu.buildFromTemplate([
    {
      label: "Open JARVIS HUD",
      click: () => showMainWindow(),
    },
    {
      label: "Minimize to Desktop Floating Orb",
      click: () => hideToBackgroundTray(),
    },
    {
      label: "Open Product Website",
      click: () => {
        if (mainWindow) {
          mainWindow.loadURL(`${APP_URL}/#website`);
          showMainWindow();
        }
      },
    },
    {
      label: "Open in Default Browser",
      click: () => shell.openExternal(APP_URL),
    },
    { type: "separator" },
    {
      label: "Quit JARVIS Completely",
      click: () => {
        isQuitting = true;
        if (serverProc && !serverProc.killed) serverProc.kill();
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
  tray.on("click", () => {
    if (mainWindow && mainWindow.isVisible()) mainWindow.focus();
    else showMainWindow();
  });
}

app.whenReady().then(async () => {
  startBackendServer();
  await waitForServer();
  createFloatingOrbWindow();
  createWindow();
  createTray();

  globalShortcut.register("CommandOrControl+Shift+Space", () => {
    if (!mainWindow) return;
    if (mainWindow.isVisible()) hideToBackgroundTray();
    else showMainWindow();
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
  if (serverProc && !serverProc.killed) serverProc.kill();
});
