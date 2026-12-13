$ErrorActionPreference = "Stop"
Write-Host "[JARVIS MARK LVI] Building Windows .exe Installer & Portable executable..."

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $ScriptDir

if (Test-Path ".\app") {
  Write-Host "Installing app runtime dependencies inside .\app..."
  Push-Location .\app
  npm install --omit=dev
  npm run build
  Pop-Location
}

Write-Host "Installing Electron + electron-builder..."
npm install

Write-Host "Packaging NSIS setup .exe and Portable .exe into .\dist-win..."
npx electron-builder --win nsis portable

Write-Host "Done! Executables are ready inside .\dist-win\"
