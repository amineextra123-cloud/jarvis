#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
APP_DIR="$ROOT_DIR/dist-linux/JARVIS.AppDir"
OUT_APPIMAGE="$ROOT_DIR/dist-linux/JARVIS-MARK-LVI-x86_64.AppImage"
RUNTIME_BIN="$ROOT_DIR/packaging/linux/runtime-x86_64"
SQUASH_TMP="$ROOT_DIR/dist-linux/jarvis.squashfs"

mkdir -p "$ROOT_DIR/dist-linux"

# Ensure production client bundle & standalone server runtime are fresh
if [ -x "$ROOT_DIR/node_modules/.bin/vite" ]; then
  (cd "$ROOT_DIR" && ./node_modules/.bin/vite build >/dev/null)
elif [ ! -f "$ROOT_DIR/dist/index.html" ] || [ ! -f "$ROOT_DIR/dist/website.html" ]; then
  command -v npm >/dev/null 2>&1 && (cd "$ROOT_DIR" && npm run build >/dev/null)
fi

if [ -x "$ROOT_DIR/node_modules/.bin/esbuild" ]; then
  mkdir -p "$ROOT_DIR/dist-server"
  (
    cd "$ROOT_DIR" && ./node_modules/.bin/esbuild server.ts \
      --bundle \
      --platform=node \
      --format=esm \
      --target=node22 \
      --external:vite \
      --banner:js="import { createRequire as __jarvisCreateRequire } from 'node:module'; const require = globalThis.require ?? __jarvisCreateRequire(import.meta.url);" \
      --outfile=dist-server/server.mjs
  )
fi

rm -rf "$APP_DIR" "$SQUASH_TMP"
mkdir -p "$APP_DIR/usr/bin" "$APP_DIR/usr/share/jarvis" "$APP_DIR/usr/share/icons/hicolor/256x256/apps"

if command -v g++ >/dev/null 2>&1 && [ -f "$ROOT_DIR/packaging/linux/native_desktop.cpp" ]; then
  g++ -O2 -std=c++17 -static-libstdc++ -static-libgcc \
    "$ROOT_DIR/packaging/linux/native_desktop.cpp" \
    -o "$APP_DIR/usr/bin/jarvis-desktop" -ldl -lpthread
  if command -v strip >/dev/null 2>&1; then
    strip --strip-unneeded "$APP_DIR/usr/bin/jarvis-desktop" || true
  fi
  chmod 0755 "$APP_DIR/usr/bin/jarvis-desktop"
fi

cp "$ROOT_DIR/packaging/linux/AppRun" "$APP_DIR/AppRun"
chmod 0755 "$APP_DIR/AppRun"
cp "$ROOT_DIR/packaging/linux/jarvis.desktop" "$APP_DIR/jarvis.desktop"
chmod 0644 "$APP_DIR/jarvis.desktop"

if [ -f "$ROOT_DIR/public/assets/aistudio/29493017_89686308.png" ]; then
  cp "$ROOT_DIR/public/assets/aistudio/29493017_89686308.png" "$APP_DIR/jarvis.png"
  cp "$ROOT_DIR/public/assets/aistudio/29493017_89686308.png" "$APP_DIR/.DirIcon"
  cp "$ROOT_DIR/public/assets/aistudio/29493017_89686308.png" "$APP_DIR/usr/share/icons/hicolor/256x256/apps/jarvis.png"
fi

tar -C "$ROOT_DIR" \
  --exclude='node_modules' \
  --exclude='.git' \
  --exclude='dist-linux' \
  --exclude='dist-windows' \
  --exclude='dist-android' \
  --exclude='packaging/android/.build' \
  --exclude='packaging/android/keystore' \
  --exclude='public/jarvis-source-code.zip' \
  --exclude='dist/jarvis-source-code.zip' \
  --exclude='public/wasm' \
  --exclude='public/models' \
  --exclude='public/assets' \
  --exclude='.jarvis-data' \
  --exclude='.playwright-cli' \
  --exclude='packaging/linux/runtime-x86_64' \
  -cf - . | tar -C "$APP_DIR/usr/share/jarvis" -xf -

# Symlink public/wasm, public/models, and public/assets -> ../dist/* so zero duplicate payload exists
mkdir -p "$APP_DIR/usr/share/jarvis/public"
if [ -d "$APP_DIR/usr/share/jarvis/dist/wasm" ]; then
  ln -sfn "../dist/wasm" "$APP_DIR/usr/share/jarvis/public/wasm"
fi
if [ -d "$APP_DIR/usr/share/jarvis/dist/models" ]; then
  ln -sfn "../dist/models" "$APP_DIR/usr/share/jarvis/public/models"
fi
if [ -d "$APP_DIR/usr/share/jarvis/dist/assets" ]; then
  ln -sfn "../dist/assets" "$APP_DIR/usr/share/jarvis/public/assets"
fi

if [ -f "$RUNTIME_BIN" ] && command -v mksquashfs >/dev/null 2>&1; then
  chmod +x "$RUNTIME_BIN"
  mksquashfs "$APP_DIR" "$SQUASH_TMP" -root-owned -noappend -comp gzip -quiet
  cat "$RUNTIME_BIN" "$SQUASH_TMP" > "$OUT_APPIMAGE"
  rm -f "$SQUASH_TMP"
elif command -v appimagetool >/dev/null 2>&1; then
  ARCH=x86_64 appimagetool "$APP_DIR" "$OUT_APPIMAGE"
elif command -v xz >/dev/null 2>&1; then
  TAR_TMP="$ROOT_DIR/dist-linux/jarvis.appdir.tar.xz"
  XZ_OPT="-6" tar -C "$ROOT_DIR/dist-linux" -cJf "$TAR_TMP" JARVIS.AppDir
  cat > "$OUT_APPIMAGE" <<'SFX_EOF'
#!/usr/bin/env bash
set -euo pipefail
EXTRACT_DIR="${TMPDIR:-/tmp}/jarvis-appimage-$$"
mkdir -p "$EXTRACT_DIR"
trap 'rm -rf "$EXTRACT_DIR"' EXIT
ARCHIVE_LINE="$(awk '/^__ARCHIVE_BELOW__$/{print NR + 1; exit 0;}' "$0")"
tail -n +"$ARCHIVE_LINE" "$0" | tar -xJ -C "$EXTRACT_DIR"
exec "$EXTRACT_DIR/JARVIS.AppDir/AppRun" "$@"
__ARCHIVE_BELOW__
SFX_EOF
  cat "$TAR_TMP" >> "$OUT_APPIMAGE"
  rm -f "$TAR_TMP"
else
  # Pure-POSIX self-extracting runnable AppDir bundle fallback when squashfs-tools/xz unavailable
  TAR_TMP="$ROOT_DIR/dist-linux/jarvis.appdir.tar.gz"
  GZIP=-9 tar -C "$ROOT_DIR/dist-linux" -czf "$TAR_TMP" JARVIS.AppDir
  cat > "$OUT_APPIMAGE" <<'SFX_EOF'
#!/usr/bin/env bash
set -euo pipefail
EXTRACT_DIR="${TMPDIR:-/tmp}/jarvis-appimage-$$"
mkdir -p "$EXTRACT_DIR"
trap 'rm -rf "$EXTRACT_DIR"' EXIT
ARCHIVE_LINE="$(awk '/^__ARCHIVE_BELOW__$/{print NR + 1; exit 0;}' "$0")"
tail -n +"$ARCHIVE_LINE" "$0" | tar -xz -C "$EXTRACT_DIR"
exec "$EXTRACT_DIR/JARVIS.AppDir/AppRun" "$@"
__ARCHIVE_BELOW__
SFX_EOF
  cat "$TAR_TMP" >> "$OUT_APPIMAGE"
  rm -f "$TAR_TMP"
fi

chmod 0755 "$OUT_APPIMAGE"
echo "Built runnable Linux AppImage -> $OUT_APPIMAGE"
