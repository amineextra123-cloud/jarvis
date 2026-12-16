// JARVIS MARK LVI — Real Native Linux X11 + Cairo + PulseAudio C++17 Desktop Client
// Zero WebKit, zero QtWebEngine, zero Chromium, zero browser fallback.
// Dynamically loads libX11.so.6, libcairo.so.2, and libpulse-simple.so.0 via dlopen()
// for clean portability across Ubuntu LTS, Debian, Arch Linux, and Fedora x86_64.

#include <arpa/inet.h>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

namespace {

// ---------------------------------------------------------------------------
// Minimal LP64 X11 / Cairo / PulseAudio ABI definitions (no -dev headers needed)
// ---------------------------------------------------------------------------
using XID = unsigned long;
using Window = XID;
using Drawable = XID;
using Pixmap = XID;
using Atom = unsigned long;
using KeySym = unsigned long;

constexpr long kExposureMask = (1L << 15);
constexpr long kKeyPressMask = (1L << 0);
constexpr long kButtonPressMask = (1L << 2);
constexpr long kButtonReleaseMask = (1L << 3);
constexpr long kPointerMotionMask = (1L << 6);
constexpr long kStructureNotifyMask = (1L << 17);

constexpr int kKeyPress = 2;
constexpr int kButtonPress = 4;
constexpr int kButtonRelease = 5;
constexpr int kMotionNotify = 6;
constexpr int kExpose = 12;
constexpr int kConfigureNotify = 22;
constexpr int kClientMessage = 33;

constexpr KeySym kXKBackSpace = 0xff08;
constexpr KeySym kXKTab = 0xff09;
constexpr KeySym kXKReturn = 0xff0d;
constexpr KeySym kXKKPEnter = 0xff8d;
constexpr KeySym kXKEscape = 0xff1b;
constexpr KeySym kXKF4 = 0xffc1;
constexpr KeySym kXKF11 = 0xffc8;

struct alignas(16) XEventBuf {
  unsigned char raw[256];
  int type() const {
    int t = 0;
    std::memcpy(&t, raw, sizeof(int));
    return t;
  }
  int button_x() const {
    int v = 0;
    std::memcpy(&v, raw + 64, sizeof(int));
    return v;
  }
  int button_y() const {
    int v = 0;
    std::memcpy(&v, raw + 68, sizeof(int));
    return v;
  }
  unsigned int button_num() const {
    unsigned int v = 0;
    std::memcpy(&v, raw + 84, sizeof(unsigned int));
    return v;
  }
  int configure_width() const {
    int v = 0;
    std::memcpy(&v, raw + 56, sizeof(int));
    return v;
  }
  int configure_height() const {
    int v = 0;
    std::memcpy(&v, raw + 60, sizeof(int));
    return v;
  }
  long client_l0() const {
    long v = 0;
    std::memcpy(&v, raw + 56, sizeof(long));
    return v;
  }
};

struct X11Api {
  void* handle = nullptr;
  void* (*XOpenDisplay)(const char*) = nullptr;
  int (*XDefaultScreen)(void*) = nullptr;
  Window (*XRootWindow)(void*, int) = nullptr;
  void* (*XDefaultVisual)(void*, int) = nullptr;
  int (*XDefaultDepth)(void*, int) = nullptr;
  unsigned long (*XBlackPixel)(void*, int) = nullptr;
  unsigned long (*XWhitePixel)(void*, int) = nullptr;
  Window (*XCreateSimpleWindow)(void*, Window, int, int, unsigned int, unsigned int, unsigned int, unsigned long, unsigned long) = nullptr;
  int (*XStoreName)(void*, Window, const char*) = nullptr;
  int (*XSelectInput)(void*, Window, long) = nullptr;
  Atom (*XInternAtom)(void*, const char*, int) = nullptr;
  int (*XSetWMProtocols)(void*, Window, Atom*, int) = nullptr;
  int (*XMapWindow)(void*, Window) = nullptr;
  Pixmap (*XCreatePixmap)(void*, Drawable, unsigned int, unsigned int, unsigned int) = nullptr;
  int (*XFreePixmap)(void*, Pixmap) = nullptr;
  void* (*XCreateGC)(void*, Drawable, unsigned long, void*) = nullptr;
  int (*XFreeGC)(void*, void*) = nullptr;
  int (*XCopyArea)(void*, Drawable, Drawable, void*, int, int, unsigned int, unsigned int, int, int) = nullptr;
  int (*XSetForeground)(void*, void*, unsigned long) = nullptr;
  int (*XFillRectangle)(void*, Drawable, void*, int, int, unsigned int, unsigned int) = nullptr;
  int (*XDrawRectangle)(void*, Drawable, void*, int, int, unsigned int, unsigned int) = nullptr;
  int (*XDrawLine)(void*, Drawable, void*, int, int, int, int) = nullptr;
  int (*XDrawString)(void*, Drawable, void*, int, int, const char*, int) = nullptr;
  int (*XSendEvent)(void*, Window, int, long, void*) = nullptr;
  int (*XPending)(void*) = nullptr;
  int (*XNextEvent)(void*, void*) = nullptr;
  int (*XLookupString)(void*, char*, int, KeySym*, void*) = nullptr;
  int (*XFlush)(void*) = nullptr;
  int (*XDestroyWindow)(void*, Window) = nullptr;
  int (*XCloseDisplay)(void*) = nullptr;

  bool load() {
    handle = dlopen("libX11.so.6", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) handle = dlopen("libX11.so", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
    auto sym = [&](auto& fn, const char* name) {
      fn = reinterpret_cast<std::decay_t<decltype(fn)>>(dlsym(handle, name));
      return fn != nullptr;
    };
    return sym(XOpenDisplay, "XOpenDisplay") &&
           sym(XDefaultScreen, "XDefaultScreen") &&
           sym(XRootWindow, "XRootWindow") &&
           sym(XDefaultVisual, "XDefaultVisual") &&
           sym(XDefaultDepth, "XDefaultDepth") &&
           sym(XBlackPixel, "XBlackPixel") &&
           sym(XWhitePixel, "XWhitePixel") &&
           sym(XCreateSimpleWindow, "XCreateSimpleWindow") &&
           sym(XStoreName, "XStoreName") &&
           sym(XSelectInput, "XSelectInput") &&
           sym(XInternAtom, "XInternAtom") &&
           sym(XSetWMProtocols, "XSetWMProtocols") &&
           sym(XMapWindow, "XMapWindow") &&
           sym(XCreatePixmap, "XCreatePixmap") &&
           sym(XFreePixmap, "XFreePixmap") &&
           sym(XCreateGC, "XCreateGC") &&
           sym(XFreeGC, "XFreeGC") &&
           sym(XCopyArea, "XCopyArea") &&
           sym(XSetForeground, "XSetForeground") &&
           sym(XFillRectangle, "XFillRectangle") &&
           sym(XDrawRectangle, "XDrawRectangle") &&
           sym(XDrawLine, "XDrawLine") &&
           sym(XDrawString, "XDrawString") &&
           sym(XSendEvent, "XSendEvent") &&
           sym(XPending, "XPending") &&
           sym(XNextEvent, "XNextEvent") &&
           sym(XLookupString, "XLookupString") &&
           sym(XFlush, "XFlush") &&
           sym(XDestroyWindow, "XDestroyWindow") &&
           sym(XCloseDisplay, "XCloseDisplay");
  }
};

struct CairoApi {
  void* handle = nullptr;
  void* (*cairo_xlib_surface_create)(void*, Drawable, void*, int, int) = nullptr;
  void (*cairo_surface_destroy)(void*) = nullptr;
  void* (*cairo_create)(void*) = nullptr;
  void (*cairo_destroy)(void*) = nullptr;
  void (*cairo_set_source_rgba)(void*, double, double, double, double) = nullptr;
  void (*cairo_paint)(void*) = nullptr;
  void (*cairo_set_line_width)(void*, double) = nullptr;
  void (*cairo_rectangle)(void*, double, double, double, double) = nullptr;
  void (*cairo_arc)(void*, double, double, double, double, double) = nullptr;
  void (*cairo_move_to)(void*, double, double) = nullptr;
  void (*cairo_line_to)(void*, double, double) = nullptr;
  void (*cairo_stroke)(void*) = nullptr;
  void (*cairo_fill)(void*) = nullptr;
  void (*cairo_save)(void*) = nullptr;
  void (*cairo_restore)(void*) = nullptr;
  void (*cairo_clip)(void*) = nullptr;
  void (*cairo_new_path)(void*) = nullptr;
  void (*cairo_select_font_face)(void*, const char*, int, int) = nullptr;
  void (*cairo_set_font_size)(void*, double) = nullptr;
  void (*cairo_show_text)(void*, const char*) = nullptr;

  bool load() {
    handle = dlopen("libcairo.so.2", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) handle = dlopen("libcairo.so", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
    auto sym = [&](auto& fn, const char* name) {
      fn = reinterpret_cast<std::decay_t<decltype(fn)>>(dlsym(handle, name));
      return fn != nullptr;
    };
    return sym(cairo_xlib_surface_create, "cairo_xlib_surface_create") &&
           sym(cairo_surface_destroy, "cairo_surface_destroy") &&
           sym(cairo_create, "cairo_create") &&
           sym(cairo_destroy, "cairo_destroy") &&
           sym(cairo_set_source_rgba, "cairo_set_source_rgba") &&
           sym(cairo_paint, "cairo_paint") &&
           sym(cairo_set_line_width, "cairo_set_line_width") &&
           sym(cairo_rectangle, "cairo_rectangle") &&
           sym(cairo_arc, "cairo_arc") &&
           sym(cairo_move_to, "cairo_move_to") &&
           sym(cairo_line_to, "cairo_line_to") &&
           sym(cairo_stroke, "cairo_stroke") &&
           sym(cairo_fill, "cairo_fill") &&
           sym(cairo_save, "cairo_save") &&
           sym(cairo_restore, "cairo_restore") &&
           sym(cairo_clip, "cairo_clip") &&
           sym(cairo_new_path, "cairo_new_path") &&
           sym(cairo_select_font_face, "cairo_select_font_face") &&
           sym(cairo_set_font_size, "cairo_set_font_size") &&
           sym(cairo_show_text, "cairo_show_text");
  }
};

struct PaSampleSpec {
  int format;       // PA_SAMPLE_S16LE == 3
  uint32_t rate;    // 16000
  uint8_t channels; // 1
};

struct PulseApi {
  void* handle = nullptr;
  void* (*pa_simple_new)(const char* server, const char* name, int dir, const char* dev,
                         const char* stream_name, const PaSampleSpec* ss, const void* map,
                         const void* attr, int* error) = nullptr;
  int (*pa_simple_read)(void* s, void* data, size_t bytes, int* error) = nullptr;
  void (*pa_simple_free)(void* s) = nullptr;

  bool load() {
    handle = dlopen("libpulse-simple.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
    auto sym = [&](auto& fn, const char* name) {
      fn = reinterpret_cast<std::decay_t<decltype(fn)>>(dlsym(handle, name));
      return fn != nullptr;
    };
    return sym(pa_simple_new, "pa_simple_new") &&
           sym(pa_simple_read, "pa_simple_read") &&
           sym(pa_simple_free, "pa_simple_free");
  }
};

// ---------------------------------------------------------------------------
// JSON & Base64 & WAV helpers
// ---------------------------------------------------------------------------
std::string jsonEscape(const std::string& s) {
  std::string out;
  out.reserve(s.size() + 8);
  for (unsigned char c : s) {
    if (c == '"') out += "\\\"";
    else if (c == '\\') out += "\\\\";
    else if (c == '\n') out += "\\n";
    else if (c == '\r') out += "\\r";
    else if (c == '\t') out += "\\t";
    else if (c >= 0x20) out.push_back(static_cast<char>(c));
  }
  return out;
}

std::string jsonExtractString(const std::string& json, const std::string& key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return "";
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return "";
  pos = json.find('"', pos + 1);
  if (pos == std::string::npos) return "";
  std::string val;
  for (size_t i = pos + 1; i < json.size(); ++i) {
    if (json[i] == '\\' && i + 1 < json.size()) {
      char n = json[i + 1];
      if (n == 'n') val.push_back('\n');
      else if (n == 'r') val.push_back('\r');
      else if (n == 't') val.push_back('\t');
      else val.push_back(n);
      ++i;
    } else if (json[i] == '"') {
      break;
    } else {
      val.push_back(json[i]);
    }
  }
  return val;
}

double jsonExtractNumber(const std::string& json, const std::string& key, double fallback = 0.0) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return fallback;
  pos = json.find(':', pos + needle.size());
  if (pos == std::string::npos) return fallback;
  ++pos;
  while (pos < json.size() && (json[pos] == ' ' || json[pos] == '\t')) ++pos;
  char* endp = nullptr;
  double v = std::strtod(json.c_str() + pos, &endp);
  return (endp != json.c_str() + pos) ? v : fallback;
}

std::string base64Encode(const uint8_t* data, size_t len) {
  static constexpr char kB64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t b0 = data[i];
    uint32_t b1 = (i + 1 < len) ? data[i + 1] : 0;
    uint32_t b2 = (i + 2 < len) ? data[i + 2] : 0;
    uint32_t v = (b0 << 16) | (b1 << 8) | b2;
    out.push_back(kB64[(v >> 18) & 0x3f]);
    out.push_back(kB64[(v >> 12) & 0x3f]);
    out.push_back((i + 1 < len) ? kB64[(v >> 6) & 0x3f] : '=');
    out.push_back((i + 2 < len) ? kB64[v & 0x3f] : '=');
  }
  return out;
}

std::vector<uint8_t> buildWav16k(const std::vector<int16_t>& pcm) {
  uint32_t dataBytes = static_cast<uint32_t>(pcm.size() * 2);
  std::vector<uint8_t> wav(44 + dataBytes, 0);
  auto putU32 = [&](size_t off, uint32_t v) {
    wav[off] = v & 0xff;
    wav[off + 1] = (v >> 8) & 0xff;
    wav[off + 2] = (v >> 16) & 0xff;
    wav[off + 3] = (v >> 24) & 0xff;
  };
  auto putU16 = [&](size_t off, uint16_t v) {
    wav[off] = v & 0xff;
    wav[off + 1] = (v >> 8) & 0xff;
  };
  std::memcpy(wav.data() + 0, "RIFF", 4);
  putU32(4, 36 + dataBytes);
  std::memcpy(wav.data() + 8, "WAVE", 4);
  std::memcpy(wav.data() + 12, "fmt ", 4);
  putU32(16, 16);
  putU16(20, 1);
  putU16(22, 1);
  putU32(24, 16000);
  putU32(28, 32000);
  putU16(32, 2);
  putU16(34, 16);
  std::memcpy(wav.data() + 36, "data", 4);
  putU32(40, dataBytes);
  if (dataBytes > 0) {
    std::memcpy(wav.data() + 44, pcm.data(), dataBytes);
  }
  return wav;
}

// ---------------------------------------------------------------------------
// Native POSIX TCP loopback HTTP client (127.0.0.1:$PORT)
// ---------------------------------------------------------------------------
struct HttpResponse {
  int status = 0;
  std::string body;
};

int connectLoopback(int port, int timeoutMs = 1500) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  struct timeval tv;
  tv.tv_sec = timeoutMs / 1000;
  tv.tv_usec = (timeoutMs % 1000) * 1000;
  setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
  setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));

  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) < 0) {
    close(fd);
    return -1;
  }
  return fd;
}

std::string decodeChunked(const std::string& raw) {
  std::string out;
  size_t pos = 0;
  while (pos < raw.size()) {
    size_t lineEnd = raw.find("\r\n", pos);
    if (lineEnd == std::string::npos) break;
    std::string hexLen = raw.substr(pos, lineEnd - pos);
    size_t semi = hexLen.find(';');
    if (semi != std::string::npos) hexLen = hexLen.substr(0, semi);
    size_t chunkLen = std::strtoul(hexLen.c_str(), nullptr, 16);
    pos = lineEnd + 2;
    if (chunkLen == 0) break;
    if (pos + chunkLen > raw.size()) {
      out.append(raw, pos, raw.size() - pos);
      break;
    }
    out.append(raw, pos, chunkLen);
    pos += chunkLen + 2;
  }
  return out;
}

HttpResponse httpRequest(int port, const std::string& method, const std::string& path,
                         const std::string& jsonBody = "", int timeoutMs = 4000) {
  HttpResponse res;
  int fd = connectLoopback(port, timeoutMs);
  if (fd < 0) return res;

  std::ostringstream req;
  req << method << " " << path << " HTTP/1.1\r\n"
      << "Host: 127.0.0.1:" << port << "\r\n"
      << "Connection: close\r\n";
  if (!jsonBody.empty()) {
    req << "Content-Type: application/json\r\n"
        << "Content-Length: " << jsonBody.size() << "\r\n";
  }
  req << "\r\n" << jsonBody;
  std::string reqStr = req.str();
  size_t sent = 0;
  while (sent < reqStr.size()) {
    ssize_t n = send(fd, reqStr.data() + sent, reqStr.size() - sent, 0);
    if (n <= 0) {
      close(fd);
      return res;
    }
    sent += static_cast<size_t>(n);
  }

  std::string raw;
  char buf[4096];
  while (true) {
    ssize_t n = recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) break;
    raw.append(buf, static_cast<size_t>(n));
  }
  close(fd);

  size_t hdrEnd = raw.find("\r\n\r\n");
  if (hdrEnd == std::string::npos) return res;
  std::string hdr = raw.substr(0, hdrEnd);
  std::string body = raw.substr(hdrEnd + 4);
  size_t sp = hdr.find(' ');
  if (sp != std::string::npos) {
    res.status = std::atoi(hdr.c_str() + sp + 1);
  }
  if (hdr.find("Transfer-Encoding: chunked") != std::string::npos ||
      hdr.find("transfer-encoding: chunked") != std::string::npos) {
    res.body = decodeChunked(body);
  } else {
    res.body = std::move(body);
  }
  return res;
}

template <typename Callback>
bool httpStreamChat(int port, const std::string& prompt, Callback onToken) {
  int fd = connectLoopback(port, 25000);
  if (fd < 0) return false;
  std::string body = std::string("{\"conversationId\":\"default-session\",\"prompt\":\"") +
                     jsonEscape(prompt) + "\"}";
  std::ostringstream req;
  req << "POST /api/chat/stream HTTP/1.1\r\n"
      << "Host: 127.0.0.1:" << port << "\r\n"
      << "Content-Type: application/json\r\n"
      << "Accept: text/event-stream\r\n"
      << "Connection: close\r\n"
      << "Content-Length: " << body.size() << "\r\n\r\n"
      << body;
  std::string reqStr = req.str();
  size_t sent = 0;
  while (sent < reqStr.size()) {
    ssize_t n = send(fd, reqStr.data() + sent, reqStr.size() - sent, 0);
    if (n <= 0) {
      close(fd);
      return false;
    }
    sent += static_cast<size_t>(n);
  }

  std::string bufAcc;
  bool pastHeader = false;
  char chunk[2048];
  while (true) {
    ssize_t n = recv(fd, chunk, sizeof(chunk), 0);
    if (n <= 0) break;
    bufAcc.append(chunk, static_cast<size_t>(n));
    if (!pastHeader) {
      size_t hdrEnd = bufAcc.find("\r\n\r\n");
      if (hdrEnd == std::string::npos) continue;
      bufAcc.erase(0, hdrEnd + 4);
      pastHeader = true;
    }
    size_t nl;
    while ((nl = bufAcc.find('\n')) != std::string::npos) {
      std::string line = bufAcc.substr(0, nl);
      bufAcc.erase(0, nl + 1);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      if (line.rfind("data:", 0) == 0) {
        std::string payload = line.substr(5);
        while (!payload.empty() && payload[0] == ' ') payload.erase(0, 1);
        std::string evType = jsonExtractString(payload, "type");
        if (evType == "token") {
          std::string txt = jsonExtractString(payload, "text");
          if (!txt.empty()) onToken(txt);
        } else if (evType == "tool_result") {
          std::string summary = jsonExtractString(payload, "summary");
          if (!summary.empty()) onToken("\n" + summary + "\n");
        }
      }
    }
  }
  close(fd);
  return pastHeader;
}

// ---------------------------------------------------------------------------
// Native Linux /proc telemetry collector (works even if Node backend offline)
// ---------------------------------------------------------------------------
struct NativeSysStats {
  double cpuPct = 0.0;
  double ramUsedGb = 0.0;
  double ramTotalGb = 0.0;
  std::string osName = "Linux Native ELF";
};

NativeSysStats readLinuxSysStats() {
  static uint64_t prevTotal = 0;
  static uint64_t prevIdle = 0;
  NativeSysStats st;

  std::ifstream statf("/proc/stat");
  std::string label;
  if (statf >> label && label == "cpu") {
    uint64_t user = 0, nice = 0, sys = 0, idle = 0, iowait = 0, irq = 0, softirq = 0, steal = 0;
    statf >> user >> nice >> sys >> idle >> iowait >> irq >> softirq >> steal;
    uint64_t total = user + nice + sys + idle + iowait + irq + softirq + steal;
    uint64_t idleAll = idle + iowait;
    if (prevTotal > 0 && total > prevTotal) {
      uint64_t dt = total - prevTotal;
      uint64_t di = idleAll - prevIdle;
      st.cpuPct = 100.0 * static_cast<double>(dt - di) / static_cast<double>(dt);
    }
    prevTotal = total;
    prevIdle = idleAll;
  }

  std::ifstream memf("/proc/meminfo");
  std::string line;
  double memTotalKb = 0, memAvailKb = 0;
  while (std::getline(memf, line)) {
    if (line.rfind("MemTotal:", 0) == 0) memTotalKb = std::strtod(line.c_str() + 9, nullptr);
    else if (line.rfind("MemAvailable:", 0) == 0) memAvailKb = std::strtod(line.c_str() + 13, nullptr);
  }
  if (memTotalKb > 0) {
    st.ramTotalGb = memTotalKb / (1024.0 * 1024.0);
    st.ramUsedGb = std::max(0.0, (memTotalKb - memAvailKb) / (1024.0 * 1024.0));
  }

  std::ifstream osf("/etc/os-release");
  while (std::getline(osf, line)) {
    if (line.rfind("PRETTY_NAME=", 0) == 0) {
      std::string v = line.substr(12);
      if (v.size() >= 2 && v.front() == '"' && v.back() == '"') v = v.substr(1, v.size() - 2);
      if (!v.empty()) st.osName = v;
      break;
    }
  }
  return st;
}

// ---------------------------------------------------------------------------
// Application State & Native UI
// ---------------------------------------------------------------------------
enum class CenterTab { CORE = 0, MAP = 1, MODELS = 2 };

struct ChatMsg {
  std::string role; // "USER" | "J.A.R.V.I.S"
  std::string text;
};

struct AppState {
  int port = 3000;
  std::mutex mtx;
  std::atomic<bool> running{true};
  std::atomic<bool> backendOnline{false};
  std::atomic<bool> streaming{false};
  std::atomic<bool> recordingMic{false};
  std::atomic<bool> micMuted{false};
  std::atomic<bool> fullscreen{false};

  CenterTab tab = CenterTab::CORE;
  double cpuPct = 0.0;
  double ramUsedGb = 0.0;
  double ramTotalGb = 0.0;
  std::string osName = "Linux x86_64 Native ELF";
  std::string routingMode = "hybrid_auto";
  std::string activeModel = "gemini-3.5-flash";
  std::string mapSearchQuery = "";
  std::string mapResultLabel = "Earth · 3D Geodesic Orbital Sphere";
  double mapLat = 33.5731;
  double mapLon = -7.5898;
  double mapZoom = 1.0; // <= 2.2 shows 3D geodesic globe, > 2.2 zooms coordinate grid
  bool mapEditingSearch = false;

  std::string inputText;
  int scrollOffset = 0;
  std::vector<ChatMsg> messages;
  std::vector<std::string> localModels = {
    "Qwen 2.5 7B Instruct Q4_K_M (Fast Offline Core)",
    "Llama 3.2 3B Instruct Q4_K_M (Low-RAM Ultra Fast)",
    "DeepSeek R1 Distill 7B Q4_K_M (Reasoning)",
    "Gemma 3 4B IT Q4_K_M (Balanced Multimodal)"
  };
};

struct Rect {
  int x, y, w, h;
  bool contains(int px, int py) const {
    return px >= x && px <= x + w && py >= y && py <= y + h;
  }
};

std::vector<std::string> wrapText(const std::string& text, size_t maxChars) {
  std::vector<std::string> lines;
  std::istringstream iss(text);
  std::string para;
  while (std::getline(iss, para)) {
    if (para.empty()) {
      lines.push_back("");
      continue;
    }
    size_t i = 0;
    while (i < para.size()) {
      if (para.size() - i <= maxChars) {
        lines.push_back(para.substr(i));
        break;
      }
      size_t cut = para.rfind(' ', i + maxChars);
      if (cut == std::string::npos || cut <= i) cut = i + maxChars;
      lines.push_back(para.substr(i, cut - i));
      i = cut;
      while (i < para.size() && para[i] == ' ') ++i;
    }
  }
  if (lines.empty()) lines.push_back("");
  return lines;
}

void drawTextCairo(CairoApi& c, void* cr, double x, double y, double sz,
                   const std::string& txt, double r, double g, double b, double a = 1.0,
                   bool bold = false) {
  c.cairo_set_source_rgba(cr, r, g, b, a);
  c.cairo_select_font_face(cr, "DejaVu Sans Mono", 0, bold ? 1 : 0);
  c.cairo_set_font_size(cr, sz);
  c.cairo_move_to(cr, x, y);
  c.cairo_show_text(cr, txt.c_str());
}

void renderFrameCairo(X11Api& x11, CairoApi& c, void* dpy, Window win, void* gc,
                      Pixmap& backPix, int& pixW, int& pixH, int w, int h,
                      AppState& state, double tSec,
                      Rect& outBtnCore, Rect& outBtnMap, Rect& outBtnModels,
                      Rect& outBtnMute, Rect& outBtnTalk, Rect& outBtnSend,
                      Rect& outBtnModeOff, Rect& outBtnModeHyb, Rect& outBtnModeOn,
                      Rect& outBtnZoomIn, Rect& outBtnZoomOut, Rect& outMapBox,
                      Rect& outChatBox) {
  int depth = x11.XDefaultDepth(dpy, x11.XDefaultScreen(dpy));
  void* visual = x11.XDefaultVisual(dpy, x11.XDefaultScreen(dpy));
  if (!backPix || pixW != w || pixH != h) {
    if (backPix) x11.XFreePixmap(dpy, backPix);
    backPix = x11.XCreatePixmap(dpy, win, static_cast<unsigned int>(w), static_cast<unsigned int>(h), static_cast<unsigned int>(depth));
    pixW = w;
    pixH = h;
  }

  void* surf = c.cairo_xlib_surface_create(dpy, backPix, visual, w, h);
  void* cr = c.cairo_create(surf);

  // Pure Black Monochrome Canvas
  c.cairo_set_source_rgba(cr, 0.02, 0.02, 0.02, 1.0);
  c.cairo_paint(cr);

  // Snapshot shared state quickly
  CenterTab activeTab;
  double cpu, rUsed, rTot, mLat, mLon, mZoom;
  std::string osName, routing, model, mapLabel, mapQ, input;
  std::vector<ChatMsg> msgs;
  std::vector<std::string> modelsList;
  bool online = state.backendOnline.load();
  bool streaming = state.streaming.load();
  bool recMic = state.recordingMic.load();
  bool muted = state.micMuted.load();
  bool mapEditing;
  {
    std::lock_guard<std::mutex> lk(state.mtx);
    activeTab = state.tab;
    cpu = state.cpuPct;
    rUsed = state.ramUsedGb;
    rTot = state.ramTotalGb;
    osName = state.osName;
    routing = state.routingMode;
    model = state.activeModel;
    mLat = state.mapLat;
    mLon = state.mapLon;
    mZoom = state.mapZoom;
    mapLabel = state.mapResultLabel;
    mapQ = state.mapSearchQuery;
    mapEditing = state.mapEditingSearch;
    input = state.inputText;
    msgs = state.messages;
    modelsList = state.localModels;
  }

  // Top Header Bar (h=48)
  c.cairo_set_source_rgba(cr, 0.05, 0.05, 0.05, 1.0);
  c.cairo_rectangle(cr, 0, 0, w, 48);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.16);
  c.cairo_set_line_width(cr, 1.0);
  c.cairo_move_to(cr, 0, 48);
  c.cairo_line_to(cr, w, 48);
  c.cairo_stroke(cr);

  drawTextCairo(c, cr, 18, 30, 15.0, "J.A.R.V.I.S  //  MARK LVI NATIVE LINUX", 1, 1, 1, 0.96, true);
  std::string statusTag = online ? "ENGINE ONLINE :127.0.0.1" : "STANDALONE NATIVE TELEMETRY";
  drawTextCairo(c, cr, w - 260, 29, 11.0, statusTag, 0.85, 0.85, 0.85, 0.78, false);

  // Left Panel (260px)
  const int leftW = std::min(265, w / 4);
  const int rightW = std::min(390, std::max(300, w / 3));
  const int centerX = leftW;
  const int centerW = std::max(260, w - leftW - rightW);

  c.cairo_set_source_rgba(cr, 0.04, 0.04, 0.04, 1.0);
  c.cairo_rectangle(cr, 0, 48, leftW, h - 48);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14);
  c.cairo_move_to(cr, leftW, 48);
  c.cairo_line_to(cr, leftW, h);
  c.cairo_stroke(cr);

  drawTextCairo(c, cr, 16, 76, 11.5, "HARDWARE TELEMETRY", 1, 1, 1, 0.7, true);
  char buf[128];
  std::snprintf(buf, sizeof(buf), "CPU LOAD : %5.1f%%", cpu);
  drawTextCairo(c, cr, 16, 104, 12.0, buf, 1, 1, 1, 0.95);
  // CPU bar
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.12);
  c.cairo_rectangle(cr, 16, 112, leftW - 32, 6);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.92);
  c.cairo_rectangle(cr, 16, 112, (leftW - 32) * std::clamp(cpu / 100.0, 0.02, 1.0), 6);
  c.cairo_fill(cr);

  std::snprintf(buf, sizeof(buf), "MEMORY   : %.1f / %.1f GB", rUsed, rTot);
  drawTextCairo(c, cr, 16, 144, 12.0, buf, 1, 1, 1, 0.95);
  double ramFrac = rTot > 0 ? std::clamp(rUsed / rTot, 0.02, 1.0) : 0.25;
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.12);
  c.cairo_rectangle(cr, 16, 152, leftW - 32, 6);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.92);
  c.cairo_rectangle(cr, 16, 152, (leftW - 32) * ramFrac, 6);
  c.cairo_fill(cr);

  drawTextCairo(c, cr, 16, 184, 10.5, ("HOST: " + osName.substr(0, 26)).c_str(), 1, 1, 1, 0.6);
  drawTextCairo(c, cr, 16, 204, 10.5, ("MODEL: " + model.substr(0, 24)).c_str(), 1, 1, 1, 0.6);

  // Routing Mode Selector
  drawTextCairo(c, cr, 16, 244, 11.5, "ROUTING MODE", 1, 1, 1, 0.7, true);
  outBtnModeOff = {16, 256, leftW - 32, 30};
  outBtnModeHyb = {16, 292, leftW - 32, 30};
  outBtnModeOn = {16, 328, leftW - 32, 30};
  auto drawBtn = [&](const Rect& r, const char* lbl, bool active, bool alert = false) {
    c.cairo_set_source_rgba(cr, active ? 0.95 : 0.09, active ? 0.95 : 0.09, active ? 0.95 : 0.09, 1.0);
    c.cairo_rectangle(cr, r.x, r.y, r.w, r.h);
    c.cairo_fill(cr);
    c.cairo_set_source_rgba(cr, alert ? 1.0 : 1.0, alert ? 0.45 : 1.0, alert ? 0.45 : 1.0, active ? 1.0 : 0.25);
    c.cairo_rectangle(cr, r.x, r.y, r.w, r.h);
    c.cairo_stroke(cr);
    drawTextCairo(c, cr, r.x + 12, r.y + 19, 11.5, lbl,
                  active ? 0.04 : 0.95, active ? 0.04 : 0.95, active ? 0.04 : 0.95, 1.0, active);
  };
  drawBtn(outBtnModeOff, "OFFLINE ONLY (LOCAL)", routing == "offline_only");
  drawBtn(outBtnModeHyb, "HYBRID AUTOMATIC", routing == "hybrid_auto");
  drawBtn(outBtnModeOn, "ONLINE CLOUD PRIORITY", routing == "online_only");

  // Audio Controls
  drawTextCairo(c, cr, 16, 390, 11.5, "AUDIO & VOICE CAPTURE", 1, 1, 1, 0.7, true);
  outBtnMute = {16, 404, leftW - 32, 34};
  outBtnTalk = {16, 446, leftW - 32, 38};
  drawBtn(outBtnMute, muted ? "[F4] MIC MUTED (VOICE ON)" : "[F4] MIC ARMED (LIVE)", muted, muted);
  drawBtn(outBtnTalk, recMic ? "LISTENING... CLICK TO SEND" : "PUSH TO TALK (LINUX MIC)", recMic);
  drawTextCairo(c, cr, 16, h - 22, 10.0, "NATIVE X11/CAIRO ELF · ZERO WEBKIT", 1, 1, 1, 0.45);

  // Center Panel Navigation Tabs
  int tabW = (centerW - 48) / 3;
  outBtnCore = {centerX + 16, 62, tabW, 32};
  outBtnMap = {centerX + 24 + tabW, 62, tabW, 32};
  outBtnModels = {centerX + 32 + tabW * 2, 62, tabW, 32};
  drawBtn(outBtnCore, "3D CORE ORB", activeTab == CenterTab::CORE);
  drawBtn(outBtnMap, "GLOBAL MAP", activeTab == CenterTab::MAP);
  drawBtn(outBtnModels, "LOCAL AI", activeTab == CenterTab::MODELS);

  // Center Canvas Content
  const double cx = centerX + centerW * 0.5;
  const double cy = 110.0 + (h - 140) * 0.5;
  if (activeTab == CenterTab::CORE) {
    // 3D Geodesic Wireframe Orb rendered natively with anti-aliased Cairo arcs & rotated 3D points
    double baseR = std::min(centerW, h - 180) * 0.34;
    double pulse = (streaming || recMic) ? (1.0 + 0.07 * std::sin(tSec * 8.0)) : (1.0 + 0.02 * std::sin(tSec * 2.1));
    double R = baseR * pulse;

    c.cairo_set_line_width(cr, 1.0);
    for (int ring = 1; ring <= 3; ++ring) {
      c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14 - ring * 0.03);
      c.cairo_arc(cr, cx, cy, R + ring * 22.0, 0, 2.0 * M_PI);
      c.cairo_stroke(cr);
    }

    const int nLat = 9;
    const int nLon = 14;
    double rotY = tSec * (streaming ? 1.4 : 0.48);
    double rotX = 0.35 + 0.14 * std::sin(tSec * 0.7);
    auto proj = [&](double x, double y, double z, double& sx, double& sy, double& depthZ) {
      double x1 = x * std::cos(rotY) + z * std::sin(rotY);
      double z1 = -x * std::sin(rotY) + z * std::cos(rotY);
      double y2 = y * std::cos(rotX) - z1 * std::sin(rotX);
      double z2 = y * std::sin(rotX) + z1 * std::cos(rotX);
      double scale = 2.6 / (2.6 - z2 * 0.55);
      sx = cx + x1 * R * scale;
      sy = cy + y2 * R * scale;
      depthZ = z2;
    };

    for (int i = 1; i < nLat; ++i) {
      double phi = (M_PI * i) / nLat - M_PI * 0.5;
      for (int j = 0; j < nLon; ++j) {
        double th0 = (2.0 * M_PI * j) / nLon;
        double th1 = (2.0 * M_PI * (j + 1)) / nLon;
        double sx0, sy0, dz0, sx1, sy1, dz1;
        proj(std::cos(phi) * std::cos(th0), std::sin(phi), std::cos(phi) * std::sin(th0), sx0, sy0, dz0);
        proj(std::cos(phi) * std::cos(th1), std::sin(phi), std::cos(phi) * std::sin(th1), sx1, sy1, dz1);
        double alpha = std::clamp(0.28 + 0.58 * ((dz0 + dz1) * 0.5 + 1.0) * 0.5, 0.12, 0.92);
        c.cairo_set_source_rgba(cr, 1, 1, 1, alpha);
        c.cairo_set_line_width(cr, dz0 > 0 ? 1.35 : 0.7);
        c.cairo_move_to(cr, sx0, sy0);
        c.cairo_line_to(cr, sx1, sy1);
        c.cairo_stroke(cr);
      }
    }
    for (int j = 0; j < nLon; ++j) {
      double th = (2.0 * M_PI * j) / nLon;
      for (int i = 0; i < nLat; ++i) {
        double p0 = (M_PI * i) / nLat - M_PI * 0.5;
        double p1 = (M_PI * (i + 1)) / nLat - M_PI * 0.5;
        double sx0, sy0, dz0, sx1, sy1, dz1;
        proj(std::cos(p0) * std::cos(th), std::sin(p0), std::cos(p0) * std::sin(th), sx0, sy0, dz0);
        proj(std::cos(p1) * std::cos(th), std::sin(p1), std::cos(p1) * std::sin(th), sx1, sy1, dz1);
        double alpha = std::clamp(0.22 + 0.55 * ((dz0 + dz1) * 0.5 + 1.0) * 0.5, 0.10, 0.88);
        c.cairo_set_source_rgba(cr, 1, 1, 1, alpha);
        c.cairo_set_line_width(cr, dz0 > 0 ? 1.25 : 0.65);
        c.cairo_move_to(cr, sx0, sy0);
        c.cairo_line_to(cr, sx1, sy1);
        c.cairo_stroke(cr);
      }
    }

    std::string orbMode = recMic ? "LISTENING VIA LINUX MIC" : (streaming ? "NEURAL STREAM ACTIVE" : "CORE STANDBY · READY");
    drawTextCairo(c, cr, cx - 95, h - 38, 12.0, orbMode.c_str(), 1, 1, 1, 0.78, true);
  } else if (activeTab == CenterTab::MAP) {
    outMapBox = {centerX + 20, 112, centerW - 140, 32};
    outBtnZoomIn = {centerX + centerW - 110, 112, 40, 32};
    outBtnZoomOut = {centerX + centerW - 62, 112, 40, 32};

    c.cairo_set_source_rgba(cr, 0.08, 0.08, 0.08, 1.0);
    c.cairo_rectangle(cr, outMapBox.x, outMapBox.y, outMapBox.w, outMapBox.h);
    c.cairo_fill(cr);
    c.cairo_set_source_rgba(cr, 1, 1, 1, mapEditing ? 0.95 : 0.3);
    c.cairo_rectangle(cr, outMapBox.x, outMapBox.y, outMapBox.w, outMapBox.h);
    c.cairo_stroke(cr);
    std::string shownQ = mapQ.empty() ? "Type city or lat,lon (Enter)..." : mapQ;
    drawTextCairo(c, cr, outMapBox.x + 10, outMapBox.y + 20, 11.5, shownQ.c_str(), 1, 1, 1, mapQ.empty() ? 0.45 : 0.96);
    drawBtn(outBtnZoomIn, "+", false);
    drawBtn(outBtnZoomOut, "-", false);

    double R = std::min(centerW, h - 220) * 0.34;
    if (mZoom <= 2.2) {
      // 3D Earth Globe Orbital Mode
      c.cairo_set_source_rgba(cr, 1, 1, 1, 0.82);
      c.cairo_set_line_width(cr, 1.4);
      c.cairo_arc(cr, cx, cy + 18, R, 0, 2.0 * M_PI);
      c.cairo_stroke(cr);
      double spin = tSec * 0.25 - mLon * (M_PI / 180.0);
      for (int lat = -60; lat <= 60; lat += 30) {
        double ry = (lat / 90.0) * R;
        double rw = std::cos(lat * M_PI / 180.0) * R;
        c.cairo_set_source_rgba(cr, 1, 1, 1, 0.28);
        c.cairo_move_to(cr, cx - rw, cy + 18 - ry);
        c.cairo_line_to(cr, cx + rw, cy + 18 - ry);
        c.cairo_stroke(cr);
      }
      // Target Coordinate Marker
      double px = cx + std::cos(mLat * M_PI / 180.0) * std::sin(mLon * M_PI / 180.0 + spin) * R * 0.85;
      double py = cy + 18 - std::sin(mLat * M_PI / 180.0) * R * 0.85;
      c.cairo_set_source_rgba(cr, 1, 1, 1, 1.0);
      c.cairo_arc(cr, px, py, 6.0, 0, 2.0 * M_PI);
      c.cairo_fill(cr);
    } else {
      // Zoomed Satellite Coordinate Grid Mode
      int gx0 = centerX + 24;
      int gy0 = 160;
      int gw = centerW - 48;
      int gh = h - 240;
      c.cairo_set_source_rgba(cr, 0.06, 0.06, 0.06, 1.0);
      c.cairo_rectangle(cr, gx0, gy0, gw, gh);
      c.cairo_fill(cr);
      c.cairo_set_source_rgba(cr, 1, 1, 1, 0.16);
      for (int x = gx0; x <= gx0 + gw; x += 36) {
        c.cairo_move_to(cr, x, gy0);
        c.cairo_line_to(cr, x, gy0 + gh);
        c.cairo_stroke(cr);
      }
      for (int y = gy0; y <= gy0 + gh; y += 36) {
        c.cairo_move_to(cr, gx0, y);
        c.cairo_line_to(cr, gx0 + gw, y);
        c.cairo_stroke(cr);
      }
      c.cairo_set_source_rgba(cr, 1, 1, 1, 0.95);
      c.cairo_arc(cr, gx0 + gw * 0.5, gy0 + gh * 0.5, 8.0, 0, 2.0 * M_PI);
      c.cairo_stroke(cr);
    }
    std::snprintf(buf, sizeof(buf), "ZOOM %.1fx | LAT %.4f  LON %.4f | %s", mZoom, mLat, mLon, mapLabel.substr(0, 32).c_str());
    drawTextCairo(c, cr, centerX + 24, h - 36, 11.0, buf, 1, 1, 1, 0.82);
  } else {
    drawTextCairo(c, cr, centerX + 24, 132, 13.0, "LOCAL AI MODELS DIRECTORY", 1, 1, 1, 0.95, true);
    int yPos = 168;
    for (const auto& m : modelsList) {
      c.cairo_set_source_rgba(cr, 0.07, 0.07, 0.07, 1.0);
      c.cairo_rectangle(cr, centerX + 24, yPos, centerW - 48, 44);
      c.cairo_fill(cr);
      c.cairo_set_source_rgba(cr, 1, 1, 1, 0.22);
      c.cairo_rectangle(cr, centerX + 24, yPos, centerW - 48, 44);
      c.cairo_stroke(cr);
      drawTextCairo(c, cr, centerX + 38, yPos + 27, 12.0, m.substr(0, 52).c_str(), 1, 1, 1, 0.92);
      yPos += 56;
      if (yPos > h - 80) break;
    }
  }

  // Right Panel: Chat & Command Console
  const int rx = w - rightW;
  c.cairo_set_source_rgba(cr, 0.035, 0.035, 0.035, 1.0);
  c.cairo_rectangle(cr, rx, 48, rightW, h - 48);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14);
  c.cairo_move_to(cr, rx, 48);
  c.cairo_line_to(cr, rx, h);
  c.cairo_stroke(cr);

  drawTextCairo(c, cr, rx + 16, 76, 11.5, "NEURAL DIALOGUE & COMMAND STREAM", 1, 1, 1, 0.72, true);
  outChatBox = {rx + 14, 90, rightW - 28, h - 166};

  c.cairo_save(cr);
  c.cairo_rectangle(cr, outChatBox.x, outChatBox.y, outChatBox.w, outChatBox.h);
  c.cairo_clip(cr);

  // Render messages bottom-aligned
  std::vector<std::pair<bool, std::string>> renderLines;
  size_t wrapCols = static_cast<size_t>(std::max(24, (outChatBox.w - 24) / 7));
  for (const auto& m : msgs) {
    renderLines.push_back({m.role == "USER", "[" + m.role + "]"});
    for (const auto& ln : wrapText(m.text, wrapCols)) {
      renderLines.push_back({m.role == "USER", ln});
    }
    renderLines.push_back({false, ""});
  }
  int lineH = 16;
  int maxVis = std::max(1, outChatBox.h / lineH);
  int startIdx = std::max(0, static_cast<int>(renderLines.size()) - maxVis);
  int ty = outChatBox.y + 18;
  for (int i = startIdx; i < static_cast<int>(renderLines.size()); ++i) {
    bool isUser = renderLines[i].first;
    bool isHdr = !renderLines[i].second.empty() && renderLines[i].second.front() == '[';
    drawTextCairo(c, cr, rx + 20, ty, 11.5, renderLines[i].second.c_str(),
                  isUser ? 0.78 : 1.0, isUser ? 0.85 : 1.0, 1.0, isHdr ? 0.58 : 0.92, isHdr);
    ty += lineH;
  }
  c.cairo_restore(cr);

  // Input Box & Send Button
  Rect inBox = {rx + 14, h - 62, rightW - 102, 42};
  outBtnSend = {rx + rightW - 80, h - 62, 66, 42};
  c.cairo_set_source_rgba(cr, 0.08, 0.08, 0.08, 1.0);
  c.cairo_rectangle(cr, inBox.x, inBox.y, inBox.w, inBox.h);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, mapEditing ? 0.25 : 0.82);
  c.cairo_rectangle(cr, inBox.x, inBox.y, inBox.w, inBox.h);
  c.cairo_stroke(cr);

  std::string shownIn = input;
  size_t maxInChars = static_cast<size_t>(std::max(12, (inBox.w - 20) / 7));
  if (shownIn.size() > maxInChars) shownIn = shownIn.substr(shownIn.size() - maxInChars);
  if (shownIn.empty()) {
    drawTextCairo(c, cr, inBox.x + 10, inBox.y + 25, 11.5, "Message JARVIS...", 1, 1, 1, 0.4);
  } else {
    drawTextCairo(c, cr, inBox.x + 10, inBox.y + 25, 11.5, (shownIn + "_").c_str(), 1, 1, 1, 0.98);
  }
  drawBtn(outBtnSend, streaming ? "..." : "SEND", !streaming);

  c.cairo_destroy(cr);
  c.cairo_surface_destroy(surf);
  x11.XCopyArea(dpy, backPix, win, gc, 0, 0, static_cast<unsigned int>(w), static_cast<unsigned int>(h), 0, 0);
  x11.XFlush(dpy);
}

int runSelfTest() {
  X11Api x11;
  CairoApi cairo;
  PulseApi pulse;
  bool hasX11 = x11.load();
  bool hasCairo = cairo.load();
  bool hasPulse = pulse.load();

  std::vector<int16_t> tone(1600, 1200);
  std::vector<uint8_t> wav = buildWav16k(tone);
  if (wav.size() != 44 + 3200 || std::memcmp(wav.data(), "RIFF", 4) != 0) {
    std::fprintf(stderr, "WAV self-test failed\n");
    return 1;
  }
  std::string b64 = base64Encode(wav.data(), wav.size());
  if (b64.empty()) {
    std::fprintf(stderr, "Base64 self-test failed\n");
    return 1;
  }
  NativeSysStats st = readLinuxSysStats();
  std::printf("JARVIS_NATIVE_ELF_SELFTEST_OK x11=%d cairo=%d pulse=%d ram_gb=%.1f os=\"%s\"\n",
              hasX11 ? 1 : 0, hasCairo ? 1 : 0, hasPulse ? 1 : 0, st.ramTotalGb, st.osName.c_str());
  return 0;
}

} // namespace

int main(int argc, char** argv) {
  int port = 3000;
  if (const char* envPort = std::getenv("PORT")) {
    int p = std::atoi(envPort);
    if (p > 0) port = p;
  }
  bool backgroundOnly = false;
  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg == "--self-test") return runSelfTest();
    if (arg == "--background") backgroundOnly = true;
    else if (arg.rfind("http://", 0) == 0 || arg.rfind("https://", 0) == 0) {
      size_t col = arg.rfind(':');
      if (col != std::string::npos) {
        int p = std::atoi(arg.c_str() + col + 1);
        if (p > 0) port = p;
      }
    } else if (std::atoi(arg.c_str()) > 0 && std::atoi(arg.c_str()) < 65536) {
      port = std::atoi(arg.c_str());
    }
  }

  AppState state;
  state.port = port;
  state.messages.push_back({"J.A.R.V.I.S", "Native Linux ELF core initialized. Zero WebKit. Ready for voice or command."});

  if (backgroundOnly) {
    while (true) sleep(2);
    return 0;
  }

  X11Api x11;
  CairoApi cairo;
  PulseApi pulse;
  if (!x11.load()) {
    std::fprintf(stderr, "[JARVIS] Error: libX11.so.6 not available on display server.\n");
    return 1;
  }
  bool hasCairo = cairo.load();
  bool hasPulse = pulse.load();

  void* dpy = x11.XOpenDisplay(nullptr);
  if (!dpy) {
    std::fprintf(stderr, "[JARVIS] Error: Cannot open X11 DISPLAY. Use --background for headless mode.\n");
    return 1;
  }

  int screen = x11.XDefaultScreen(dpy);
  Window root = x11.XRootWindow(dpy, screen);
  int winW = 1280;
  int winH = 800;
  Window win = x11.XCreateSimpleWindow(dpy, root, 60, 40, static_cast<unsigned int>(winW),
                                       static_cast<unsigned int>(winH), 0,
                                       x11.XWhitePixel(dpy, screen),
                                       x11.XBlackPixel(dpy, screen));
  x11.XStoreName(dpy, win, "JARVIS MARK LVI — Native Linux Desktop");
  x11.XSelectInput(dpy, win,
                   kExposureMask | kKeyPressMask | kButtonPressMask |
                       kButtonReleaseMask | kPointerMotionMask | kStructureNotifyMask);
  Atom wmDelete = x11.XInternAtom(dpy, "WM_DELETE_WINDOW", 0);
  x11.XSetWMProtocols(dpy, win, &wmDelete, 1);
  x11.XMapWindow(dpy, win);
  void* gc = x11.XCreateGC(dpy, win, 0, nullptr);
  Pixmap backPix = 0;
  int pixW = 0, pixH = 0;

  // Background polling thread: /proc stats + backend sync (/api/config, /api/telemetry)
  std::thread pollThread([&]() {
    while (state.running.load()) {
      NativeSysStats st = readLinuxSysStats();
      HttpResponse cfgRes = httpRequest(state.port, "GET", "/api/config", "", 800);
      if (cfgRes.status == 200 && !cfgRes.body.empty()) {
        state.backendOnline.store(true);
        std::string rMode = jsonExtractString(cfgRes.body, "routing_mode");
        std::string mdl = jsonExtractString(cfgRes.body, "active_local_model");
        bool isMuted = cfgRes.body.find("\"mic_muted\":true") != std::string::npos;
        state.micMuted.store(isMuted);
        std::lock_guard<std::mutex> lk(state.mtx);
        if (!rMode.empty()) state.routingMode = rMode;
        if (!mdl.empty()) state.activeModel = mdl;
      } else {
        state.backendOnline.store(false);
      }

      {
        std::lock_guard<std::mutex> lk(state.mtx);
        state.cpuPct = st.cpuPct;
        state.ramUsedGb = st.ramUsedGb;
        state.ramTotalGb = st.ramTotalGb;
        state.osName = st.osName;
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(1100));
    }
  });

  auto submitPrompt = [&](std::string promptText) {
    if (promptText.empty() || state.streaming.load()) return;
    {
      std::lock_guard<std::mutex> lk(state.mtx);
      state.messages.push_back({"USER", promptText});
      state.messages.push_back({"J.A.R.V.I.S", ""});
    }
    state.streaming.store(true);
    std::thread([&, promptText]() {
      std::string fullReply;
      bool ok = httpStreamChat(state.port, promptText, [&](const std::string& tok) {
        fullReply += tok;
        std::lock_guard<std::mutex> lk(state.mtx);
        if (!state.messages.empty() && state.messages.back().role == "J.A.R.V.I.S") {
          state.messages.back().text = fullReply;
        }
      });
      if (!ok || fullReply.empty()) {
        std::lock_guard<std::mutex> lk(state.mtx);
        if (!state.messages.empty() && state.messages.back().role == "J.A.R.V.I.S") {
          state.messages.back().text =
              ok ? "(Completed)"
                 : "Local engine offline on 127.0.0.1. Ensure Node.js backend is running or open Settings.";
        }
      }
      state.streaming.store(false);
    }).detach();
  };

  auto toggleMicCapture = [&]() {
    if (state.recordingMic.load()) {
      state.recordingMic.store(false);
      return;
    }
    if (!hasPulse) {
      std::lock_guard<std::mutex> lk(state.mtx);
      state.messages.push_back({"J.A.R.V.I.S", "PulseAudio capture (libpulse-simple.so.0) unavailable on this host."});
      return;
    }
    state.recordingMic.store(true);
    std::thread([&]() {
      PaSampleSpec ss{3, 16000, 1};
      int err = 0;
      void* pa = pulse.pa_simple_new(nullptr, "JARVIS MARK LVI", 2, nullptr, "jarvis-voice", &ss, nullptr, nullptr, &err);
      if (!pa) {
        state.recordingMic.store(false);
        std::lock_guard<std::mutex> lk(state.mtx);
        state.messages.push_back({"J.A.R.V.I.S", "Could not open Linux microphone via PulseAudio."});
        return;
      }
      std::vector<int16_t> pcm;
      int16_t chunk[1600]; // 100ms chunks
      int maxChunks = 80;  // up to 8s
      for (int c = 0; c < maxChunks && state.recordingMic.load() && state.running.load(); ++c) {
        if (pulse.pa_simple_read(pa, chunk, sizeof(chunk), &err) < 0) break;
        pcm.insert(pcm.end(), chunk, chunk + 1600);
      }
      pulse.pa_simple_free(pa);
      state.recordingMic.store(false);
      if (pcm.size() < 1600) return;

      std::vector<uint8_t> wav = buildWav16k(pcm);
      std::string b64 = base64Encode(wav.data(), wav.size());
      std::string body = "{\"audioBase64\":\"" + b64 + "\",\"mimeType\":\"audio/wav\",\"manual\":true,\"language\":\"en\"}";
      HttpResponse tr = httpRequest(state.port, "POST", "/api/audio/transcribe", body, 8000);
      std::string heard = jsonExtractString(tr.body, "text");
      if (!heard.empty()) {
        submitPrompt(heard);
      } else {
        std::lock_guard<std::mutex> lk(state.mtx);
        state.messages.push_back({"J.A.R.V.I.S", "No speech recognized from Linux mic clip."});
      }
    }).detach();
  };

  auto tStart = std::chrono::steady_clock::now();
  Rect btnCore{}, btnMap{}, btnModels{}, btnMute{}, btnTalk{}, btnSend{}, btnMOff{}, btnMHyb{}, btnMOn{}, btnZIn{}, btnZOut{}, mapBox{}, chatBox{};

  while (state.running.load()) {
    while (x11.XPending(dpy) > 0) {
      XEventBuf ev{};
      x11.XNextEvent(dpy, &ev);
      int t = ev.type();
      if (t == kClientMessage) {
        if (static_cast<Atom>(ev.client_l0()) == wmDelete) {
          state.running.store(false);
          break;
        }
      } else if (t == kConfigureNotify) {
        int nw = ev.configure_width();
        int nh = ev.configure_height();
        if (nw >= 640 && nh >= 420) {
          winW = nw;
          winH = nh;
        }
      } else if (t == kButtonPress && ev.button_num() == 1) {
        int px = ev.button_x();
        int py = ev.button_y();
        if (btnCore.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.tab = CenterTab::CORE;
          state.mapEditingSearch = false;
        } else if (btnMap.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.tab = CenterTab::MAP;
        } else if (btnModels.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.tab = CenterTab::MODELS;
          state.mapEditingSearch = false;
        } else if (mapBox.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.mapEditingSearch = true;
        } else if (btnZIn.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.mapZoom = std::min(18.0, state.mapZoom + 1.2);
        } else if (btnZOut.contains(px, py)) {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.mapZoom = std::max(1.0, state.mapZoom - 1.2);
        } else if (btnMute.contains(px, py)) {
          bool nextM = !state.micMuted.load();
          state.micMuted.store(nextM);
          std::thread([&, nextM]() {
            httpRequest(state.port, "PUT", "/api/config",
                        nextM ? "{\"voice\":{\"mic_muted\":true}}" : "{\"voice\":{\"mic_muted\":false}}");
          }).detach();
        } else if (btnTalk.contains(px, py)) {
          toggleMicCapture();
        } else if (btnMOff.contains(px, py) || btnMHyb.contains(px, py) || btnMOn.contains(px, py)) {
          std::string nextMode = btnMOff.contains(px, py) ? "offline_only"
                                 : (btnMHyb.contains(px, py) ? "hybrid_auto" : "online_only");
          {
            std::lock_guard<std::mutex> lk(state.mtx);
            state.routingMode = nextMode;
          }
          std::thread([&, nextMode]() {
            httpRequest(state.port, "PUT", "/api/config", "{\"providers\":{\"routing_mode\":\"" + nextMode + "\"}}");
          }).detach();
        } else if (btnSend.contains(px, py)) {
          std::string msg;
          {
            std::lock_guard<std::mutex> lk(state.mtx);
            msg = state.inputText;
            state.inputText.clear();
            state.mapEditingSearch = false;
          }
          submitPrompt(msg);
        } else {
          std::lock_guard<std::mutex> lk(state.mtx);
          state.mapEditingSearch = false;
        }
      } else if (t == kKeyPress) {
        char kbuf[32] = {};
        KeySym ksym = 0;
        int len = x11.XLookupString(&ev, kbuf, sizeof(kbuf) - 1, &ksym, nullptr);
        if (ksym == kXKF4) {
          bool nextM = !state.micMuted.load();
          state.micMuted.store(nextM);
          std::thread([&, nextM]() {
            httpRequest(state.port, "PUT", "/api/config",
                        nextM ? "{\"voice\":{\"mic_muted\":true}}" : "{\"voice\":{\"mic_muted\":false}}");
          }).detach();
        } else if (ksym == kXKEscape) {
          state.streaming.store(false);
          std::thread([&]() { httpRequest(state.port, "POST", "/api/abort", "{}"); }).detach();
        } else if (ksym == kXKBackSpace) {
          std::lock_guard<std::mutex> lk(state.mtx);
          std::string& tgt = (state.tab == CenterTab::MAP && state.mapEditingSearch) ? state.mapSearchQuery : state.inputText;
          if (!tgt.empty()) tgt.pop_back();
        } else if (ksym == kXKReturn || ksym == kXKKPEnter) {
          bool doMapSearch = false;
          std::string qOrMsg;
          {
            std::lock_guard<std::mutex> lk(state.mtx);
            if (state.tab == CenterTab::MAP && state.mapEditingSearch) {
              doMapSearch = true;
              qOrMsg = state.mapSearchQuery;
            } else {
              qOrMsg = state.inputText;
              state.inputText.clear();
            }
          }
          if (doMapSearch && !qOrMsg.empty()) {
            std::thread([&, qOrMsg]() {
              HttpResponse r = httpRequest(state.port, "GET", "/api/map/geocode?q=" + jsonEscape(qOrMsg), "", 3000);
              if (r.status == 200) {
                double lat = jsonExtractNumber(r.body, "lat", 33.5731);
                double lon = jsonExtractNumber(r.body, "lon", -7.5898);
                std::string name = jsonExtractString(r.body, "name");
                std::lock_guard<std::mutex> lk(state.mtx);
                state.mapLat = lat;
                state.mapLon = lon;
                state.mapZoom = 5.0;
                if (!name.empty()) state.mapResultLabel = name;
              }
            }).detach();
          } else {
            submitPrompt(qOrMsg);
          }
        } else if (len > 0 && static_cast<unsigned char>(kbuf[0]) >= 0x20 && static_cast<unsigned char>(kbuf[0]) < 0x7f) {
          std::lock_guard<std::mutex> lk(state.mtx);
          std::string& tgt = (state.tab == CenterTab::MAP && state.mapEditingSearch) ? state.mapSearchQuery : state.inputText;
          tgt.append(kbuf, static_cast<size_t>(len));
        }
      }
    }

    double tSec = std::chrono::duration<double>(std::chrono::steady_clock::now() - tStart).count();
    if (hasCairo) {
      renderFrameCairo(x11, cairo, dpy, win, gc, backPix, pixW, pixH, winW, winH, state, tSec,
                       btnCore, btnMap, btnModels, btnMute, btnTalk, btnSend,
                       btnMOff, btnMHyb, btnMOn, btnZIn, btnZOut, mapBox, chatBox);
    } else {
      x11.XSetForeground(dpy, gc, x11.XBlackPixel(dpy, screen));
      x11.XFillRectangle(dpy, win, gc, 0, 0, static_cast<unsigned int>(winW), static_cast<unsigned int>(winH));
      x11.XSetForeground(dpy, gc, x11.XWhitePixel(dpy, screen));
      const char* msg = "JARVIS MARK LVI (Native X11 Fallback - install libcairo2 for full HUD)";
      x11.XDrawString(dpy, win, gc, 32, 48, msg, static_cast<int>(std::strlen(msg)));
      x11.XFlush(dpy);
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(33)); // ~30 FPS responsive loop
  }

  state.running.store(false);
  if (pollThread.joinable()) pollThread.join();
  if (backPix) x11.XFreePixmap(dpy, backPix);
  if (gc) x11.XFreeGC(dpy, gc);
  x11.XDestroyWindow(dpy, win);
  x11.XCloseDisplay(dpy);
  return 0;
}
