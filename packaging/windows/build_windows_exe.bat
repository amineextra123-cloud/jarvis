@echo off
setlocal
echo [JARVIS MARK LVI] Building Windows .exe Setup & Portable builds...
powershell -ExecutionPolicy Bypass -File "%~dp0build_windows_exe.ps1"
pause
