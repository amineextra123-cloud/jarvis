#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ANDROID_DIR="$ROOT_DIR/packaging/android"
OUT_DIR="$ROOT_DIR/dist-android"
OUT_APK="$OUT_DIR/JARVIS-MARK-LVI.apk"
BUILD_DIR="$ANDROID_DIR/.build"
ANDROID_JAR="/opt/android-tools/android-34.jar"
R8_JAR="/opt/android-tools/r8.jar"
KEYSTORE_DIR="$ANDROID_DIR/keystore"
KEYSTORE_PATH="$KEYSTORE_DIR/jarvis-release.jks"
KEY_ALIAS="jarvismarklvi"
KEY_PASS="jarvis_mark_56_key"

if [ ! -f "$ANDROID_JAR" ]; then
  if [ -f "/usr/lib/android-sdk/platforms/android-23/android.jar" ]; then
    mkdir -p "$(dirname "$ANDROID_JAR")"
    curl -fsSL -o /tmp/p34.zip "https://dl.google.com/android/repository/platform-34-ext7_r03.zip" && \
      python3 -c "import zipfile; z=zipfile.ZipFile('/tmp/p34.zip'); name=[n for n in z.namelist() if n.endswith('/android.jar')][0]; open('$ANDROID_JAR','wb').write(z.read(name))" && \
      rm -f /tmp/p34.zip || ANDROID_JAR="/usr/lib/android-sdk/platforms/android-23/android.jar"
  else
    echo "ERROR: Missing $ANDROID_JAR" >&2
    exit 1
  fi
fi
if [ ! -f "$R8_JAR" ]; then
  mkdir -p "$(dirname "$R8_JAR")"
  curl -fsSL -o "$R8_JAR" "https://dl.google.com/dl/android/maven2/com/android/tools/r8/8.3.37/r8-8.3.37.jar"
fi

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$OUT_DIR" "$KEYSTORE_DIR"

# Ensure crisp Pure Black & White launcher icon PNGs exist across Android DPI buckets
python3 - "$ANDROID_DIR/res" "$ROOT_DIR/public/assets/aistudio/29493017_89686308.png" << 'PYEOF'
import os, sys, struct, zlib, subprocess

res_dir = sys.argv[1]
src_png = sys.argv[2]
buckets = [("drawable-mdpi", 48), ("drawable-hdpi", 72), ("drawable-xhdpi", 96), ("drawable-xxhdpi", 144), ("drawable-xxxhdpi", 192)]

def write_monochrome_png(path, size):
    rows = []
    cx = cy = (size - 1) / 2.0
    r_outer = size * 0.45
    r_inner = size * 0.39
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            dx = x - cx
            dy = y - cy
            d = (dx * dx + dy * dy) ** 0.5
            if d > r_outer:
                row.extend((0, 0, 0, 0))
            elif d >= r_inner:
                row.extend((255, 255, 255, 255))
            else:
                # Draw subtle 'J' glyph inside core
                nx = (x - cx) / max(1.0, size * 0.22)
                ny = (y - cy) / max(1.0, size * 0.22)
                in_j = (
                    (0.15 <= nx <= 0.42 and -0.75 <= ny <= 0.35) or
                    (-0.42 <= nx <= 0.42 and 0.35 <= ny <= 0.68 and (nx*nx + (ny-0.35)*(ny-0.35)) <= 0.48) or
                    (-0.45 <= nx <= -0.18 and 0.12 <= ny <= 0.42)
                )
                if in_j:
                    row.extend((255, 255, 255, 255))
                else:
                    row.extend((9, 9, 11, 255))
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)

for folder, size in buckets:
    d = os.path.join(res_dir, folder)
    os.makedirs(d, exist_ok=True)
    out = os.path.join(d, "ic_launcher.png")
    if os.path.exists(out):
        continue
    used_ffmpeg = False
    if os.path.exists(src_png):
        try:
            subprocess.run(
                ["ffmpeg", "-y", "-loglevel", "error", "-i", src_png, "-vf", f"scale={size}:{size}", out],
                check=True,
                timeout=10,
            )
            used_ffmpeg = os.path.exists(out) and os.path.getsize(out) > 100
        except Exception:
            used_ffmpeg = False
    if not used_ffmpeg:
        write_monochrome_png(out, size)
PYEOF

echo "[1/6] Generating R.java and compiling Android resources..."
aapt package -f -m \
  -J "$BUILD_DIR/gen" \
  -M "$ANDROID_DIR/AndroidManifest.xml" \
  -S "$ANDROID_DIR/res" \
  -I "$ANDROID_JAR"

echo "[2/6] Compiling Java sources..."
JAVA_FILES=$(find "$ANDROID_DIR/src" "$BUILD_DIR/gen" -name "*.java")
javac --release 8 \
  -encoding UTF-8 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD_DIR/classes" \
  $JAVA_FILES

echo "[3/6] Converting JVM classes to Dalvik classes.dex via Google D8..."
CLASS_FILES=$(find "$BUILD_DIR/classes" -name "*.class")
java -cp "$R8_JAR" com.android.tools.r8.D8 \
  --release \
  --min-api 24 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  $CLASS_FILES

echo "[4/6] Packaging Android APK resources + assets + classes.dex..."
aapt package -f \
  -M "$ANDROID_DIR/AndroidManifest.xml" \
  -S "$ANDROID_DIR/res" \
  -A "$ANDROID_DIR/assets" \
  -I "$ANDROID_JAR" \
  -F "$BUILD_DIR/app-unsigned.apk"

(cd "$BUILD_DIR/dex" && aapt add "$BUILD_DIR/app-unsigned.apk" classes.dex >/dev/null)

echo "[5/6] Zip-aligning APK (4-byte alignment)..."
zipalign -p -f 4 "$BUILD_DIR/app-unsigned.apk" "$BUILD_DIR/app-aligned.apk"

if [ ! -f "$KEYSTORE_PATH" ]; then
  echo "[*] Generating persistent JARVIS release signing keystore..."
  keytool -genkeypair \
    -v \
    -keystore "$KEYSTORE_PATH" \
    -storetype PKCS12 \
    -storepass "$KEY_PASS" \
    -keypass "$KEY_PASS" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=JARVIS MARK LVI, OU=Workspace, O=JARVIS, L=Local, S=NA, C=US" \
    >/dev/null 2>&1
fi

echo "[6/6] Signing & verifying APK with apksigner (v1 + v2 + v3)..."
apksigner sign \
  --ks "$KEYSTORE_PATH" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --ks-key-alias "$KEY_ALIAS" \
  --min-sdk-version 21 \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD_DIR/app-aligned.apk"

apksigner verify --verbose "$OUT_APK"
ls -lh "$OUT_APK"
