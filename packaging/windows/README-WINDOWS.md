# JARVIS MARK LVI — Windows (.exe) Build & Tray Guide

This bundle contains the full JARVIS MARK LVI application source plus the Electron Windows wrapper (`main.js` + `electron-builder`) with Steam-style system tray background persistence.

## Prerequisites on Windows 10 / 11
- Node.js 20 LTS or newer installed in PATH

## 1-Click Build (NSIS Setup `.exe` + Portable `.exe`)
1. Extract this archive on your Windows PC.
2. Double-click `build_windows_exe.bat` (or run `powershell -ExecutionPolicy Bypass -File build_windows_exe.ps1`).
3. When finished, your `.exe` installer and standalone portable `.exe` are generated inside `dist-win\`.

## Desktop Features
- **Steam-style Background Tray**: Clicking the close button hides the window to the Windows System Tray while JARVIS stays running in the background.
- **Global Shortcut**: Press `Ctrl+Shift+Space` anytime to toggle JARVIS above active windows.
- **Auto-Startup**: Right-click the JARVIS tray icon to restore the HUD, open the Product Website view, or quit cleanly.
