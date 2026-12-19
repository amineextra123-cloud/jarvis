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
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <unordered_map>
#include <unordered_set>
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

constexpr int kExpose = 12;
constexpr int kKeyPress = 2;
constexpr int kButtonPress = 4;
constexpr int kButtonRelease = 5;
constexpr int kMotionNotify = 6;
constexpr int kConfigureNotify = 22;
constexpr int kClientMessage = 33;

constexpr KeySym kXK_BackSpace = 0xff08;
constexpr KeySym kXK_Return = 0xff0d;
constexpr KeySym kXK_Escape = 0xff1b;

constexpr int kCairoFormatARGB32 = 0;

struct XConfigureEvent {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  Window event;
  Window window;
  int x, y;
  int width, height;
  int border_width;
  Window above;
  int override_redirect;
};

struct XButtonEvent {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  Window window;
  Window root;
  Window subwindow;
  unsigned long time;
  int x, y;
  int x_root, y_root;
  unsigned int state;
  unsigned int button;
  int same_screen;
};

struct XMotionEvent {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  Window window;
  Window root;
  Window subwindow;
  unsigned long time;
  int x, y;
  int x_root, y_root;
  unsigned int state;
  char is_hint;
  int same_screen;
};

struct XKeyEvent {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  Window window;
  Window root;
  Window subwindow;
  unsigned long time;
  int x, y;
  int x_root, y_root;
  unsigned int state;
  unsigned int keycode;
  int same_screen;
};

struct XClientMessageEvent {
  int type;
  unsigned long serial;
  int send_event;
  void *display;
  Window window;
  Atom message_type;
  int format;
  union {
    char b[20];
    short s[10];
    long l[5];
  } data;
};

union XEvent {
  int type;
  XConfigureEvent xconfigure;
  XButtonEvent xbutton;
  XMotionEvent xmotion;
  XKeyEvent xkey;
  XClientMessageEvent xclient;
  long pad[24];
};

struct pa_sample_spec {
  int format;
  uint32_t rate;
  uint8_t channels;
};

struct X11Api {
  void *handle = nullptr;
  void *(*XOpenDisplay)(const char *) = nullptr;
  int (*XCloseDisplay)(void *) = nullptr;
  int (*XDefaultScreen)(void *) = nullptr;
  Window (*XRootWindow)(void *, int) = nullptr;
  unsigned long (*XBlackPixel)(void *, int) = nullptr;
  Window (*XCreateSimpleWindow)(void *, Window, int, int, unsigned int, unsigned int, unsigned int, unsigned long, unsigned long) = nullptr;
  int (*XStoreName)(void *, Window, const char *) = nullptr;
  int (*XSelectInput)(void *, Window, long) = nullptr;
  int (*XMapWindow)(void *, Window) = nullptr;
  Atom (*XInternAtom)(void *, const char *, int) = nullptr;
  int (*XSetWMProtocols)(void *, Window, Atom *, int) = nullptr;
  int (*XPending)(void *) = nullptr;
  int (*XNextEvent)(void *, XEvent *) = nullptr;
  int (*XFlush)(void *) = nullptr;
  int (*XLookupString)(XKeyEvent *, char *, int, KeySym *, void *) = nullptr;
  void *(*XDefaultVisual)(void *, int) = nullptr;
  int (*XDefaultDepth)(void *, int) = nullptr;
  Pixmap (*XCreatePixmap)(void *, Drawable, unsigned int, unsigned int, unsigned int) = nullptr;
  int (*XFreePixmap)(void *, Pixmap) = nullptr;
  void *(*XDefaultGC)(void *, int) = nullptr;
  int (*XCopyArea)(void *, Drawable, Drawable, void *, int, int, unsigned int, unsigned int, int, int) = nullptr;

  bool load() {
    handle = dlopen("libX11.so.6", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) handle = dlopen("libX11.so", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
#define LOAD_SYM(name) \
  if (!(name = reinterpret_cast<decltype(name)>(dlsym(handle, #name)))) return false
    LOAD_SYM(XOpenDisplay);
    LOAD_SYM(XCloseDisplay);
    LOAD_SYM(XDefaultScreen);
    LOAD_SYM(XRootWindow);
    LOAD_SYM(XBlackPixel);
    LOAD_SYM(XCreateSimpleWindow);
    LOAD_SYM(XStoreName);
    LOAD_SYM(XSelectInput);
    LOAD_SYM(XMapWindow);
    LOAD_SYM(XInternAtom);
    LOAD_SYM(XSetWMProtocols);
    LOAD_SYM(XPending);
    LOAD_SYM(XNextEvent);
    LOAD_SYM(XFlush);
    LOAD_SYM(XLookupString);
    LOAD_SYM(XDefaultVisual);
    LOAD_SYM(XDefaultDepth);
    LOAD_SYM(XCreatePixmap);
    LOAD_SYM(XFreePixmap);
    LOAD_SYM(XDefaultGC);
    LOAD_SYM(XCopyArea);
#undef LOAD_SYM
    return true;
  }
};

struct CairoApi {
  void *handle = nullptr;
  void *(*cairo_xlib_surface_create)(void *, Drawable, void *, int, int) = nullptr;
  void (*cairo_surface_destroy)(void *) = nullptr;
  void (*cairo_surface_flush)(void *) = nullptr;
  void (*cairo_surface_mark_dirty)(void *) = nullptr;
  void *(*cairo_image_surface_create_for_data)(unsigned char *, int, int, int, int) = nullptr;
  void *(*cairo_create)(void *) = nullptr;
  void (*cairo_destroy)(void *) = nullptr;
  void (*cairo_set_source_rgb)(void *, double, double, double) = nullptr;
  void (*cairo_set_source_rgba)(void *, double, double, double, double) = nullptr;
  void (*cairo_set_source_surface)(void *, void *, double, double) = nullptr;
  void (*cairo_paint)(void *) = nullptr;
  void (*cairo_paint_with_alpha)(void *, double) = nullptr;
  void (*cairo_rectangle)(void *, double, double, double, double) = nullptr;
  void (*cairo_fill)(void *) = nullptr;
  void (*cairo_stroke)(void *) = nullptr;
  void (*cairo_arc)(void *, double, double, double, double, double) = nullptr;
  void (*cairo_move_to)(void *, double, double) = nullptr;
  void (*cairo_line_to)(void *, double, double) = nullptr;
  void (*cairo_set_line_width)(void *, double) = nullptr;
  void (*cairo_select_font_face)(void *, const char *, int, int) = nullptr;
  void (*cairo_set_font_size)(void *, double) = nullptr;
  void (*cairo_show_text)(void *, const char *) = nullptr;
  void (*cairo_save)(void *) = nullptr;
  void (*cairo_restore)(void *) = nullptr;
  void (*cairo_clip)(void *) = nullptr;
  void (*cairo_translate)(void *, double, double) = nullptr;
  void (*cairo_scale)(void *, double, double) = nullptr;

  bool load() {
    handle = dlopen("libcairo.so.2", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) handle = dlopen("libcairo.so", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
#define LOAD_SYM(name) \
  if (!(name = reinterpret_cast<decltype(name)>(dlsym(handle, #name)))) return false
    LOAD_SYM(cairo_xlib_surface_create);
    LOAD_SYM(cairo_surface_destroy);
    LOAD_SYM(cairo_surface_flush);
    LOAD_SYM(cairo_surface_mark_dirty);
    LOAD_SYM(cairo_image_surface_create_for_data);
    LOAD_SYM(cairo_create);
    LOAD_SYM(cairo_destroy);
    LOAD_SYM(cairo_set_source_rgb);
    LOAD_SYM(cairo_set_source_rgba);
    LOAD_SYM(cairo_set_source_surface);
    LOAD_SYM(cairo_paint);
    LOAD_SYM(cairo_paint_with_alpha);
    LOAD_SYM(cairo_rectangle);
    LOAD_SYM(cairo_fill);
    LOAD_SYM(cairo_stroke);
    LOAD_SYM(cairo_arc);
    LOAD_SYM(cairo_move_to);
    LOAD_SYM(cairo_line_to);
    LOAD_SYM(cairo_set_line_width);
    LOAD_SYM(cairo_select_font_face);
    LOAD_SYM(cairo_set_font_size);
    LOAD_SYM(cairo_show_text);
    LOAD_SYM(cairo_save);
    LOAD_SYM(cairo_restore);
    LOAD_SYM(cairo_clip);
    LOAD_SYM(cairo_translate);
    LOAD_SYM(cairo_scale);
#undef LOAD_SYM
    return true;
  }
};

struct PulseApi {
  void *handle = nullptr;
  void *(*pa_simple_new)(const char *, const char *, int, const char *, const char *, const pa_sample_spec *, const void *, const void *, int *) = nullptr;
  int (*pa_simple_read)(void *, void *, size_t, int *) = nullptr;
  int (*pa_simple_write)(void *, const void *, size_t, int *) = nullptr;
  int (*pa_simple_drain)(void *, int *) = nullptr;
  void (*pa_simple_free)(void *) = nullptr;

  bool load() {
    handle = dlopen("libpulse-simple.so.0", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) handle = dlopen("libpulse-simple.so", RTLD_LAZY | RTLD_LOCAL);
    if (!handle) return false;
#define LOAD_SYM(name) \
  if (!(name = reinterpret_cast<decltype(name)>(dlsym(handle, #name)))) return false
    LOAD_SYM(pa_simple_new);
    LOAD_SYM(pa_simple_read);
    LOAD_SYM(pa_simple_write);
    LOAD_SYM(pa_simple_drain);
    LOAD_SYM(pa_simple_free);
#undef LOAD_SYM
    return true;
  }
};

// ---------------------------------------------------------------------------
// JSON & HTTP Chunked/SSE/Binary Helpers (Pure C++17 STL)
// ---------------------------------------------------------------------------
std::string jsonEscape(const std::string &in) {
  std::string out;
  out.reserve(in.size() + 8);
  for (unsigned char c : in) {
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          char buf[8];
          std::snprintf(buf, sizeof(buf), "\\u%04x", c);
          out += buf;
        } else {
          out.push_back(static_cast<char>(c));
        }
    }
  }
  return out;
}

std::string urlEncode(const std::string &in) {
  static const char *hex = "0123456789ABCDEF";
  std::string out;
  out.reserve(in.size() * 2);
  for (unsigned char c : in) {
    if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
        c == '-' || c == '_' || c == '.' || c == '~') {
      out.push_back(static_cast<char>(c));
    } else if (c == ' ') {
      out += "%20";
    } else {
      out.push_back('%');
      out.push_back(hex[(c >> 4) & 0x0F]);
      out.push_back(hex[c & 0x0F]);
    }
  }
  return out;
}

std::string jsonExtractString(const std::string &json, const std::string &key) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  while (pos != std::string::npos) {
    size_t colon = json.find(':', pos + needle.size());
    if (colon == std::string::npos) return "";
    size_t i = colon + 1;
    while (i < json.size() && (json[i] == ' ' || json[i] == '\t' || json[i] == '\n' || json[i] == '\r')) i++;
    if (i < json.size() && json[i] == '"') {
      i++;
      std::string val;
      while (i < json.size()) {
        if (json[i] == '\\' && i + 1 < json.size()) {
          char esc = json[i + 1];
          if (esc == 'n') val.push_back('\n');
          else if (esc == 'r') val.push_back('\r');
          else if (esc == 't') val.push_back('\t');
          else val.push_back(esc);
          i += 2;
        } else if (json[i] == '"') {
          return val;
        } else {
          val.push_back(json[i++]);
        }
      }
      return val;
    }
    pos = json.find(needle, pos + needle.size());
  }
  return "";
}

double jsonExtractNumber(const std::string &json, const std::string &key, double fallback) {
  std::string needle = "\"" + key + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return fallback;
  size_t colon = json.find(':', pos + needle.size());
  if (colon == std::string::npos) return fallback;
  size_t i = colon + 1;
  while (i < json.size() && (json[i] == ' ' || json[i] == '\t')) i++;
  char *endp = nullptr;
  double v = std::strtod(json.c_str() + i, &endp);
  if (endp == json.c_str() + i) return fallback;
  return v;
}

std::string jsonExtractFirstArrayObject(const std::string &json, const std::string &arrayKey) {
  std::string needle = "\"" + arrayKey + "\"";
  size_t pos = json.find(needle);
  if (pos == std::string::npos) return "";
  size_t arrStart = json.find('[', pos + needle.size());
  if (arrStart == std::string::npos) return "";
  size_t objStart = json.find('{', arrStart);
  if (objStart == std::string::npos) return "";
  int depth = 0;
  bool inStr = false;
  for (size_t i = objStart; i < json.size(); i++) {
    char c = json[i];
    if (c == '\\' && inStr) {
      i++;
      continue;
    }
    if (c == '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (c == '{') depth++;
    else if (c == '}') {
      depth--;
      if (depth == 0) return json.substr(objStart, i - objStart + 1);
    }
  }
  return "";
}

// Handles HTTP/1.1 Transfer-Encoding: chunked across arbitrary TCP recv() boundaries
class ChunkedStreamDecoder {
 public:
  void feed(const std::string &raw, std::string &outDecoded) {
    buf_ += raw;
    while (!done_) {
      if (needChunkHeader_) {
        size_t nl = buf_.find("\r\n");
        if (nl == std::string::npos) break;
        std::string sizeLine = buf_.substr(0, nl);
        size_t semi = sizeLine.find(';');
        if (semi != std::string::npos) sizeLine = sizeLine.substr(0, semi);
        char *endp = nullptr;
        unsigned long chunkLen = std::strtoul(sizeLine.c_str(), &endp, 16);
        if (endp == sizeLine.c_str()) {
          // Malformed header — treat remaining as raw text
          outDecoded += buf_;
          buf_.clear();
          done_ = true;
          break;
        }
        buf_.erase(0, nl + 2);
        if (chunkLen == 0) {
          done_ = true;
          buf_.clear();
          break;
        }
        remainingInChunk_ = static_cast<size_t>(chunkLen);
        needChunkHeader_ = false;
      } else {
        if (buf_.size() < remainingInChunk_ + 2) {
          if (!buf_.empty() && remainingInChunk_ > buf_.size()) {
            outDecoded.append(buf_);
            remainingInChunk_ -= buf_.size();
            buf_.clear();
          }
          break;
        }
        outDecoded.append(buf_, 0, remainingInChunk_);
        buf_.erase(0, remainingInChunk_ + 2);
        remainingInChunk_ = 0;
        needChunkHeader_ = true;
      }
    }
  }

  bool isDone() const { return done_; }

 private:
  std::string buf_;
  size_t remainingInChunk_ = 0;
  bool needChunkHeader_ = true;
  bool done_ = false;
};

int connectLoopback(int port) {
  int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return -1;
  sockaddr_in addr{};
  addr.sin_family = AF_INET;
  addr.sin_port = htons(static_cast<uint16_t>(port));
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (connect(fd, reinterpret_cast<sockaddr *>(&addr), sizeof(addr)) < 0) {
    close(fd);
    return -1;
  }
  return fd;
}

bool httpRequestRaw(
    int port,
    const std::string &method,
    const std::string &path,
    const std::string &body,
    std::string &outBody,
    int &outStatus) {
  outStatus = 0;
  int fd = connectLoopback(port);
  if (fd < 0) return false;
  std::ostringstream req;
  req << method << " " << path << " HTTP/1.1\r\n"
      << "Host: 127.0.0.1:" << port << "\r\n"
      << "Connection: close\r\n"
      << "Content-Type: application/json\r\n"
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
  std::string raw;
  char buf[8192];
  while (true) {
    ssize_t n = recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) break;
    raw.append(buf, static_cast<size_t>(n));
  }
  close(fd);
  size_t hdrEnd = raw.find("\r\n\r\n");
  if (hdrEnd == std::string::npos) return false;
  std::string hdrs = raw.substr(0, hdrEnd);
  size_t sp1 = hdrs.find(' ');
  if (sp1 != std::string::npos) {
    outStatus = std::atoi(hdrs.c_str() + sp1 + 1);
  }
  std::string lowerHdrs = hdrs;
  for (char &ch : lowerHdrs) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
  std::string payload = raw.substr(hdrEnd + 4);
  if (lowerHdrs.find("transfer-encoding: chunked") != std::string::npos) {
    ChunkedStreamDecoder dec;
    std::string decoded;
    dec.feed(payload, decoded);
    outBody = decoded;
  } else {
    outBody = payload;
  }
  return outStatus >= 200 && outStatus < 300;
}

bool httpRequest(int port, const std::string &method, const std::string &path, const std::string &body, std::string &outBody) {
  int st = 0;
  return httpRequestRaw(port, method, path, body, outBody, st);
}

std::string base64Encode(const uint8_t *data, size_t len) {
  static const char tbl[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((len + 2) / 3) * 4);
  for (size_t i = 0; i < len; i += 3) {
    uint32_t v = static_cast<uint32_t>(data[i]) << 16;
    if (i + 1 < len) v |= static_cast<uint32_t>(data[i + 1]) << 8;
    if (i + 2 < len) v |= static_cast<uint32_t>(data[i + 2]);
    out.push_back(tbl[(v >> 18) & 63]);
    out.push_back(tbl[(v >> 12) & 63]);
    out.push_back(i + 1 < len ? tbl[(v >> 6) & 63] : '=');
    out.push_back(i + 2 < len ? tbl[v & 63] : '=');
  }
  return out;
}

std::vector<uint8_t> buildWavFromPcm16(const std::vector<int16_t> &samples, uint32_t rate) {
  uint32_t dataSize = static_cast<uint32_t>(samples.size() * sizeof(int16_t));
  std::vector<uint8_t> wav(44 + dataSize, 0);
  std::memcpy(wav.data(), "RIFF", 4);
  uint32_t riffSize = 36 + dataSize;
  std::memcpy(wav.data() + 4, &riffSize, 4);
  std::memcpy(wav.data() + 8, "WAVEfmt ", 8);
  uint32_t fmtLen = 16;
  uint16_t pcmFmt = 1, ch = 1, align = 2, bits = 16;
  uint32_t byteRate = rate * 2;
  std::memcpy(wav.data() + 16, &fmtLen, 4);
  std::memcpy(wav.data() + 20, &pcmFmt, 2);
  std::memcpy(wav.data() + 22, &ch, 2);
  std::memcpy(wav.data() + 24, &rate, 4);
  std::memcpy(wav.data() + 28, &byteRate, 4);
  std::memcpy(wav.data() + 32, &align, 2);
  std::memcpy(wav.data() + 34, &bits, 2);
  std::memcpy(wav.data() + 36, "data", 4);
  std::memcpy(wav.data() + 40, &dataSize, 4);
  if (dataSize > 0) std::memcpy(wav.data() + 44, samples.data(), dataSize);
  return wav;
}

// ---------------------------------------------------------------------------
// Application State, Tile Surface Cache & Telemetry
// ---------------------------------------------------------------------------
enum class NavTab { CORE, MAP, STUDIO3D, SETTINGS };

struct ChatLine {
  bool isUser;
  std::string text;
};

struct Rect {
  int x = 0, y = 0, w = 0, h = 0;
  bool contains(int px, int py) const {
    return px >= x && px < x + w && py >= y && py < y + h;
  }
};

struct CachedTileBitmap {
  int width = 0;
  int height = 0;
  std::vector<uint8_t> pixels; // Premultiplied BGRA (CAIRO_FORMAT_ARGB32)
  void *surface = nullptr;     // Cairo image surface owned by UI thread
};

struct AppState {
  int port = 3000;
  std::atomic<bool> running{true};
  std::atomic<bool> needsRedraw{true};
  std::atomic<bool> streamingReply{false};
  std::atomic<bool> recordingMic{false};
  std::atomic<bool> mouseDraggingMap{false};
  int lastDragX = 0;
  int lastDragY = 0;

  std::mutex mu;
  NavTab activeTab = NavTab::CORE;
  std::string inputBuffer;
  std::string mapSearchBuffer;
  bool focusMapSearch = false;
  std::string statusLine = "JARVIS Native Core Online";
  std::vector<ChatLine> messages{
      {false, "JARVIS MARK LVI native X11/Cairo core ready. Type or click Mic to speak."},
  };

  // Telemetry snapshot
  double cpuPct = 0.0;
  double ramUsedGb = 0.0;
  double ramTotalGb = 0.0;
  std::string osName = "Linux";
  std::string activeModel = "hybrid_auto";

  // Global Satellite Map state (Mercator / Web Tile Zoom)
  double mapLat = 33.5731;
  double mapLon = -7.5898;
  double mapZoom = 3.0;
  std::string mapPinLabel = "Casablanca, Morocco";
  double mapMarkerLat = 33.5731;
  double mapMarkerLon = -7.5898;

  // Decoded BMP tile cache ("satellite/z/x/y" or "labels/z/x/y")
  std::unordered_map<std::string, CachedTileBitmap> tileCache;
  std::unordered_set<std::string> tilePending;
  CairoApi *cairo = nullptr; // used to release cached cairo surfaces cleanly

  // Hit-test rectangles computed during draw
  Rect btnTabCore, btnTabMap, btnTabStudio, btnTabSettings;
  Rect btnMic, btnSend, btnClearChat;
  Rect mapViewport, mapSearchBox, btnMapSearch, btnZoomIn, btnZoomOut;

  // Tracked background worker threads (never detached with dangling refs)
  std::mutex workersMu;
  std::vector<std::thread> workers;

  ~AppState() {
    if (cairo && cairo->cairo_surface_destroy) {
      for (auto &kv : tileCache) {
        if (kv.second.surface) {
          cairo->cairo_surface_destroy(kv.second.surface);
          kv.second.surface = nullptr;
        }
      }
    }
  }
};

template <typename Fn>
void launchTrackedWorker(const std::shared_ptr<AppState> &st, Fn &&fn) {
  std::lock_guard<std::mutex> lk(st->workersMu);
  if (!st->running.load()) return;
  st->workers.emplace_back([st, fn = std::forward<Fn>(fn)]() mutable {
    fn(st);
  });
}

void joinAllWorkers(const std::shared_ptr<AppState> &st) {
  std::vector<std::thread> localWorkers;
  {
    std::lock_guard<std::mutex> lk(st->workersMu);
    localWorkers.swap(st->workers);
  }
  for (auto &t : localWorkers) {
    if (t.joinable()) t.join();
  }
}

void readHostTelemetry(const std::shared_ptr<AppState> &st) {
  long memTotalKb = 0, memAvailKb = 0;
  std::ifstream meminfo("/proc/meminfo");
  std::string k;
  long val = 0;
  std::string unit;
  while (meminfo >> k >> val >> unit) {
    if (k == "MemTotal:") memTotalKb = val;
    else if (k == "MemAvailable:") memAvailKb = val;
  }
  std::ifstream osrel("/etc/os-release");
  std::string line, pretty = "Linux Desktop";
  while (std::getline(osrel, line)) {
    if (line.rfind("PRETTY_NAME=", 0) == 0) {
      pretty = line.substr(12);
      if (!pretty.empty() && pretty.front() == '"') pretty.erase(0, 1);
      if (!pretty.empty() && pretty.back() == '"') pretty.pop_back();
      break;
    }
  }
  double load1 = 0.0;
  std::ifstream loadf("/proc/loadavg");
  loadf >> load1;
  long cores = sysconf(_SC_NPROCESSORS_ONLN);
  if (cores < 1) cores = 1;

  std::lock_guard<std::mutex> lk(st->mu);
  st->ramTotalGb = memTotalKb / (1024.0 * 1024.0);
  st->ramUsedGb = std::max(0L, memTotalKb - memAvailKb) / (1024.0 * 1024.0);
  st->cpuPct = std::min(100.0, (load1 / static_cast<double>(cores)) * 100.0);
  st->osName = pretty;
}

bool parseBmp32(const std::string &bmpBytes, int &outW, int &outH, std::vector<uint8_t> &outPixels) {
  if (bmpBytes.size() < 54 || bmpBytes[0] != 'B' || bmpBytes[1] != 'M') return false;
  const uint8_t *b = reinterpret_cast<const uint8_t *>(bmpBytes.data());
  auto rdU32 = [&](size_t off) -> uint32_t {
    return uint32_t(b[off]) | (uint32_t(b[off + 1]) << 8) | (uint32_t(b[off + 2]) << 16) | (uint32_t(b[off + 3]) << 24);
  };
  auto rdI32 = [&](size_t off) -> int32_t { return static_cast<int32_t>(rdU32(off)); };
  auto rdU16 = [&](size_t off) -> uint16_t { return uint16_t(b[off]) | (uint16_t(b[off + 1]) << 8); };

  uint32_t dataOff = rdU32(10);
  int32_t w = rdI32(18);
  int32_t hSigned = rdI32(22);
  uint16_t bpp = rdU16(28);
  if (w <= 0 || hSigned == 0 || bpp != 32 || w > 1024 || std::abs(hSigned) > 1024) return false;
  int h = std::abs(hSigned);
  size_t needed = size_t(w) * size_t(h) * 4;
  if (dataOff + needed > bmpBytes.size()) return false;

  outW = w;
  outH = h;
  outPixels.resize(needed);
  if (hSigned < 0) {
    // Top-down scanlines matching Cairo ARGB32
    std::memcpy(outPixels.data(), b + dataOff, needed);
  } else {
    size_t rowBytes = size_t(w) * 4;
    for (int y = 0; y < h; y++) {
      std::memcpy(outPixels.data() + size_t(h - 1 - y) * rowBytes, b + dataOff + size_t(y) * rowBytes, rowBytes);
    }
  }
  return true;
}

void requestMapTileAsync(const std::shared_ptr<AppState> &st, const std::string &style, int z, int x, int y) {
  std::string key = style + "/" + std::to_string(z) + "/" + std::to_string(x) + "/" + std::to_string(y);
  {
    std::lock_guard<std::mutex> lk(st->mu);
    if (st->tileCache.count(key) || st->tilePending.count(key)) return;
    st->tilePending.insert(key);
  }
  launchTrackedWorker(st, [key, style, z, x, y](const std::shared_ptr<AppState> &app) {
    std::string bmpRaw;
    std::string path = "/api/map/tile-bmp/" + style + "/" + std::to_string(z) + "/" + std::to_string(x) + "/" + std::to_string(y);
    int w = 0, h = 0;
    std::vector<uint8_t> px;
    if (app->running.load() && httpRequest(app->port, "GET", path, "", bmpRaw) && parseBmp32(bmpRaw, w, h, px)) {
      std::lock_guard<std::mutex> lk(app->mu);
      if (app->tileCache.size() > 160) {
        auto it = app->tileCache.begin();
        if (it->second.surface && app->cairo && app->cairo->cairo_surface_destroy) {
          app->cairo->cairo_surface_destroy(it->second.surface);
        }
        app->tileCache.erase(it);
      }
      CachedTileBitmap bmp;
      bmp.width = w;
      bmp.height = h;
      bmp.pixels = std::move(px);
      app->tileCache[key] = std::move(bmp);
      app->tilePending.erase(key);
      app->needsRedraw.store(true);
    } else {
      std::lock_guard<std::mutex> lk(app->mu);
      app->tilePending.erase(key);
    }
  });
}

void httpStreamChat(const std::shared_ptr<AppState> &st, const std::string &prompt) {
  int fd = connectLoopback(st->port);
  if (fd < 0) {
    std::lock_guard<std::mutex> lk(st->mu);
    st->messages.push_back({false, "Local engine starting up or unreachable on 127.0.0.1."});
    st->streamingReply.store(false);
    st->needsRedraw.store(true);
    return;
  }

  std::string body = "{\"conversationId\":\"native-linux\",\"message\":\"" + jsonEscape(prompt) + "\"}";
  std::ostringstream req;
  req << "POST /api/chat/stream HTTP/1.1\r\n"
      << "Host: 127.0.0.1:" << st->port << "\r\n"
      << "Connection: close\r\n"
      << "Content-Type: application/json\r\n"
      << "Content-Length: " << body.size() << "\r\n\r\n"
      << body;
  std::string reqStr = req.str();
  size_t sent = 0;
  while (sent < reqStr.size()) {
    ssize_t n = send(fd, reqStr.data() + sent, reqStr.size() - sent, 0);
    if (n <= 0) {
      close(fd);
      std::lock_guard<std::mutex> lk(st->mu);
      st->messages.push_back({false, "Failed to send prompt to local JARVIS backend."});
      st->streamingReply.store(false);
      st->needsRedraw.store(true);
      return;
    }
    sent += static_cast<size_t>(n);
  }

  {
    std::lock_guard<std::mutex> lk(st->mu);
    st->messages.push_back({false, ""});
    st->statusLine = "Streaming JARVIS response...";
    st->needsRedraw.store(true);
  }

  std::string rawAccum;
  std::string sseBuf;
  bool headersParsed = false;
  bool isChunked = false;
  ChunkedStreamDecoder chunkDecoder;
  char buf[4096];

  auto processSseEvents = [&](const std::string &chunk) {
    sseBuf += chunk;
    size_t pos = 0;
    while (true) {
      size_t nl = sseBuf.find('\n', pos);
      if (nl == std::string::npos) {
        sseBuf.erase(0, pos);
        break;
      }
      std::string line = sseBuf.substr(pos, nl - pos);
      if (!line.empty() && line.back() == '\r') line.pop_back();
      pos = nl + 1;
      if (line.rfind("data:", 0) == 0) {
        std::string jsonStr = line.substr(5);
        while (!jsonStr.empty() && jsonStr.front() == ' ') jsonStr.erase(0, 1);
        std::string evType = jsonExtractString(jsonStr, "type");
        if (evType == "delta" || evType == "token") {
          std::string tok = jsonExtractString(jsonStr, "text");
          if (tok.empty()) tok = jsonExtractString(jsonStr, "content");
          if (!tok.empty()) {
            std::lock_guard<std::mutex> lk(st->mu);
            if (!st->messages.empty()) st->messages.back().text += tok;
            st->needsRedraw.store(true);
          }
        } else if (evType == "meta") {
          std::string mdl = jsonExtractString(jsonStr, "model_used");
          if (!mdl.empty()) {
            std::lock_guard<std::mutex> lk(st->mu);
            st->activeModel = mdl;
            st->needsRedraw.store(true);
          }
        } else if (evType == "tool_status" || evType == "tool_result") {
          std::string tname = jsonExtractString(jsonStr, "name");
          std::string tstatus = jsonExtractString(jsonStr, "status");
          if (!tname.empty()) {
            std::lock_guard<std::mutex> lk(st->mu);
            st->statusLine = "Tool " + tname + (tstatus.empty() ? "" : " [" + tstatus + "]");
            st->needsRedraw.store(true);
          }
        } else if (evType == "error") {
          std::string errTxt = jsonExtractString(jsonStr, "error");
          if (errTxt.empty()) errTxt = jsonExtractString(jsonStr, "message");
          if (!errTxt.empty()) {
            std::lock_guard<std::mutex> lk(st->mu);
            if (!st->messages.empty() && st->messages.back().text.empty()) {
              st->messages.back().text = "Error: " + errTxt;
            }
            st->statusLine = errTxt;
            st->needsRedraw.store(true);
          }
        } else if (evType == "done") {
          std::lock_guard<std::mutex> lk(st->mu);
          st->statusLine = "Ready";
          st->needsRedraw.store(true);
        }
      }
    }
  };

  while (st->running.load()) {
    ssize_t n = recv(fd, buf, sizeof(buf), 0);
    if (n <= 0) break;
    std::string piece(buf, static_cast<size_t>(n));
    if (!headersParsed) {
      rawAccum += piece;
      size_t hdrEnd = rawAccum.find("\r\n\r\n");
      if (hdrEnd == std::string::npos) continue;
      headersParsed = true;
      std::string hdrs = rawAccum.substr(0, hdrEnd);
      std::string lowerHdrs = hdrs;
      for (char &ch : lowerHdrs) ch = static_cast<char>(std::tolower(static_cast<unsigned char>(ch)));
      isChunked = (lowerHdrs.find("transfer-encoding: chunked") != std::string::npos);
      std::string remainder = rawAccum.substr(hdrEnd + 4);
      rawAccum.clear();
      if (!remainder.empty()) {
        if (isChunked) {
          std::string decoded;
          chunkDecoder.feed(remainder, decoded);
          if (!decoded.empty()) processSseEvents(decoded);
        } else {
          processSseEvents(remainder);
        }
      }
    } else {
      if (isChunked) {
        std::string decoded;
        chunkDecoder.feed(piece, decoded);
        if (!decoded.empty()) processSseEvents(decoded);
        if (chunkDecoder.isDone()) break;
      } else {
        processSseEvents(piece);
      }
    }
  }
  close(fd);
  {
    std::lock_guard<std::mutex> lk(st->mu);
    if (!st->messages.empty() && st->messages.back().text.empty()) {
      st->messages.back().text = "(No response returned — check server/provider status.)";
    }
    st->statusLine = "Ready";
  }
  st->streamingReply.store(false);
  st->needsRedraw.store(true);
}

void submitPrompt(const std::shared_ptr<AppState> &st, const std::string &promptText) {
  if (promptText.empty() || st->streamingReply.load()) return;
  {
    std::lock_guard<std::mutex> lk(st->mu);
    st->messages.push_back({true, promptText});
    if (st->messages.size() > 30) st->messages.erase(st->messages.begin());
    st->streamingReply.store(true);
    st->statusLine = "Thinking...";
    st->needsRedraw.store(true);
  }
  launchTrackedWorker(st, [promptText](const std::shared_ptr<AppState> &app) {
    httpStreamChat(app, promptText);
  });
}

void runGeocodeLookup(const std::shared_ptr<AppState> &st, const std::string &query) {
  if (query.empty()) return;
  {
    std::lock_guard<std::mutex> lk(st->mu);
    st->statusLine = "Resolving '" + query + "' via JARVIS geocode...";
    st->needsRedraw.store(true);
  }
  launchTrackedWorker(st, [query](const std::shared_ptr<AppState> &app) {
    std::string resp;
    std::string path = "/api/geocode/search?q=" + urlEncode(query);
    if (httpRequest(app->port, "GET", path, "", resp)) {
      std::string firstObj = jsonExtractFirstArrayObject(resp, "results");
      if (firstObj.empty()) firstObj = resp;
      double lat = jsonExtractNumber(firstObj, "lat", 999.0);
      double lon = jsonExtractNumber(firstObj, "lon", 999.0);
      std::string display = jsonExtractString(firstObj, "displayName");
      if (display.empty()) display = jsonExtractString(firstObj, "name");
      if (display.empty()) display = query;
      if (lat >= -90.0 && lat <= 90.0 && lon >= -180.0 && lon <= 180.0) {
        std::lock_guard<std::mutex> lk(app->mu);
        app->mapLat = lat;
        app->mapLon = lon;
        app->mapMarkerLat = lat;
        app->mapMarkerLon = lon;
        app->mapPinLabel = display;
        if (app->mapZoom < 6.0) app->mapZoom = 7.0;
        app->statusLine = "Map centered on " + display;
        app->needsRedraw.store(true);
        return;
      }
    }
    std::lock_guard<std::mutex> lk(app->mu);
    app->statusLine = "No coordinates matched '" + query + "'";
    app->needsRedraw.store(true);
  });
}

void toggleMicCapture(const std::shared_ptr<AppState> &st, PulseApi &pa) {
  if (st->recordingMic.load()) {
    st->recordingMic.store(false);
    return;
  }
  if (!pa.handle) {
    std::lock_guard<std::mutex> lk(st->mu);
    st->statusLine = "PulseAudio libpulse-simple.so.0 unavailable on host";
    st->needsRedraw.store(true);
    return;
  }
  st->recordingMic.store(true);
  {
    std::lock_guard<std::mutex> lk(st->mu);
    st->statusLine = "Listening on native PulseAudio mic (click Mic again to send)...";
    st->needsRedraw.store(true);
  }
  launchTrackedWorker(st, [&pa](const std::shared_ptr<AppState> &app) {
    pa_sample_spec spec{3, 16000, 1}; // PA_SAMPLE_S16LE
    int err = 0;
    void *stream = pa.pa_simple_new(nullptr, "JARVIS-MARK-LVI", 2, nullptr, "Native Voice Mic", &spec, nullptr, nullptr, &err);
    if (!stream) {
      app->recordingMic.store(false);
      std::lock_guard<std::mutex> lk(app->mu);
      app->statusLine = "Microphone open failed (" + std::to_string(err) + ")";
      app->needsRedraw.store(true);
      return;
    }
    std::vector<int16_t> allSamples;
    int16_t chunk[1600]; // 100ms @ 16kHz
    while (app->running.load() && app->recordingMic.load() && allSamples.size() < 16000 * 12) {
      if (pa.pa_simple_read(stream, chunk, sizeof(chunk), &err) < 0) break;
      allSamples.insert(allSamples.end(), chunk, chunk + 1600);
    }
    pa.pa_simple_free(stream);
    app->recordingMic.store(false);
    if (allSamples.size() < 3200 || !app->running.load()) {
      std::lock_guard<std::mutex> lk(app->mu);
      app->statusLine = "Mic stopped (no speech captured)";
      app->needsRedraw.store(true);
      return;
    }
    {
      std::lock_guard<std::mutex> lk(app->mu);
      app->statusLine = "Transcribing recorded PulseAudio WAV...";
      app->needsRedraw.store(true);
    }
    std::vector<uint8_t> wav = buildWavFromPcm16(allSamples, 16000);
    std::string b64 = base64Encode(wav.data(), wav.size());
    std::string reqBody = "{\"audioBase64\":\"" + b64 + "\",\"mimeType\":\"audio/wav\"}";
    std::string resp;
    if (httpRequest(app->port, "POST", "/api/audio/stt", reqBody, resp)) {
      std::string text = jsonExtractString(resp, "text");
      if (!text.empty()) {
        submitPrompt(app, text);
        return;
      }
    }
    std::lock_guard<std::mutex> lk(app->mu);
    app->statusLine = "STT returned no transcript (check audio/model settings)";
    app->needsRedraw.store(true);
  });
}

// ---------------------------------------------------------------------------
// Cairo Native Rendering
// ---------------------------------------------------------------------------
void drawTextClamped(CairoApi &c, void *cr, double x, double y, const std::string &s, int maxChars) {
  std::string t = s.size() > static_cast<size_t>(maxChars) ? s.substr(0, maxChars - 3) + "..." : s;
  c.cairo_move_to(cr, x, y);
  c.cairo_show_text(cr, t.c_str());
}

double lonToTileXf(double lon, int z) {
  return ((lon + 180.0) / 360.0) * static_cast<double>(1 << z);
}

double latToTileYf(double lat, int z) {
  double clamped = std::max(-85.0511, std::min(85.0511, lat));
  double rad = clamped * M_PI / 180.0;
  double merc = (1.0 - std::log(std::tan(rad) + 1.0 / std::cos(rad)) / M_PI) * 0.5;
  return merc * static_cast<double>(1 << z);
}

double tileXfToLon(double xTile, int z) {
  return (xTile / static_cast<double>(1 << z)) * 360.0 - 180.0;
}

double tileYfToLat(double yTile, int z) {
  double n = M_PI - 2.0 * M_PI * yTile / static_cast<double>(1 << z);
  return 180.0 / M_PI * std::atan(0.5 * (std::exp(n) - std::exp(-n)));
}

void drawMapTab(CairoApi &c, void *cr, const std::shared_ptr<AppState> &st, int W, int H) {
  double lat, lon, zoom, mLat, mLon;
  std::string pinLabel, searchTxt;
  bool searchActive = false;
  {
    std::lock_guard<std::mutex> lk(st->mu);
    lat = st->mapLat;
    lon = st->mapLon;
    zoom = st->mapZoom;
    mLat = st->mapMarkerLat;
    mLon = st->mapMarkerLon;
    pinLabel = st->mapPinLabel;
    searchTxt = st->mapSearchBuffer;
    searchActive = st->focusMapSearch;
    st->mapSearchBox = {24, 72, std::max(180, W - 310), 34};
    st->btnMapSearch = {W - 276, 72, 92, 34};
    st->btnZoomIn = {W - 174, 72, 68, 34};
    st->btnZoomOut = {W - 98, 72, 68, 34};
    st->mapViewport = {24, 118, W - 48, H - 180};
  }

  Rect mv = st->mapViewport;
  Rect ms = st->mapSearchBox;
  Rect bms = st->btnMapSearch;
  Rect bzi = st->btnZoomIn;
  Rect bzo = st->btnZoomOut;

  // Search box
  c.cairo_set_source_rgb(cr, 0.06, 0.06, 0.08);
  c.cairo_rectangle(cr, ms.x, ms.y, ms.w, ms.h);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, searchActive ? 0.85 : 0.25);
  c.cairo_set_line_width(cr, 1.0);
  c.cairo_rectangle(cr, ms.x, ms.y, ms.w, ms.h);
  c.cairo_stroke(cr);
  c.cairo_set_source_rgb(cr, 0.9, 0.9, 0.95);
  c.cairo_set_font_size(cr, 13);
  drawTextClamped(c, cr, ms.x + 12, ms.y + 22,
                  searchTxt.empty() ? "Search city, town, coordinates (press Enter or Locate)..." : searchTxt, 75);

  auto drawButton = [&](Rect r, const char *label) {
    c.cairo_set_source_rgb(cr, 0.14, 0.14, 0.18);
    c.cairo_rectangle(cr, r.x, r.y, r.w, r.h);
    c.cairo_fill(cr);
    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.3);
    c.cairo_rectangle(cr, r.x, r.y, r.w, r.h);
    c.cairo_stroke(cr);
    c.cairo_set_source_rgb(cr, 1, 1, 1);
    c.cairo_move_to(cr, r.x + 14, r.y + 22);
    c.cairo_show_text(cr, label);
  };
  drawButton(bms, "Locate");
  drawButton(bzi, "Zoom +");
  drawButton(bzo, "Zoom -");

  // Map viewport background + clip
  c.cairo_save(cr);
  c.cairo_rectangle(cr, mv.x, mv.y, mv.w, mv.h);
  c.cairo_clip(cr);

  c.cairo_set_source_rgb(cr, 0.02, 0.03, 0.05);
  c.cairo_rectangle(cr, mv.x, mv.y, mv.w, mv.h);
  c.cairo_fill(cr);

  // Subtle lat/lon graticule grid lines behind tiles
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.06);
  c.cairo_set_line_width(cr, 1.0);
  for (int gx = 0; gx <= 12; gx++) {
    double px = mv.x + (mv.w * gx) / 12.0;
    c.cairo_move_to(cr, px, mv.y);
    c.cairo_line_to(cr, px, mv.y + mv.h);
    c.cairo_stroke(cr);
  }
  for (int gy = 0; gy <= 6; gy++) {
    double py = mv.y + (mv.h * gy) / 6.0;
    c.cairo_move_to(cr, mv.x, py);
    c.cairo_line_to(cr, mv.x + mv.w, py);
    c.cairo_stroke(cr);
  }

  // Render real pre-downloaded Satellite + Labels BMP tiles at current Mercator zoom & center
  int intZ = std::max(0, std::min(13, static_cast<int>(std::floor(zoom + 0.35))));
  int nTiles = 1 << intZ;
  double fracScale = std::pow(2.0, zoom - static_cast<double>(intZ));
  double tileDrawPx = 256.0 * fracScale;

  double centerTx = lonToTileXf(lon, intZ);
  double centerTy = latToTileYf(lat, intZ);

  double halfTilesX = (mv.w * 0.5) / tileDrawPx;
  double halfTilesY = (mv.h * 0.5) / tileDrawPx;

  int minTx = static_cast<int>(std::floor(centerTx - halfTilesX)) - 1;
  int maxTx = static_cast<int>(std::floor(centerTx + halfTilesX)) + 1;
  int minTy = std::max(0, static_cast<int>(std::floor(centerTy - halfTilesY)) - 1);
  int maxTy = std::min(nTiles - 1, static_cast<int>(std::floor(centerTy + halfTilesY)) + 1);

  auto drawLayerTiles = [&](const std::string &style, double alpha) {
    for (int ty = minTy; ty <= maxTy; ty++) {
      for (int txRaw = minTx; txRaw <= maxTx; txRaw++) {
        int tx = ((txRaw % nTiles) + nTiles) % nTiles;
        double drawX = mv.x + mv.w * 0.5 + (static_cast<double>(txRaw) - centerTx) * tileDrawPx;
        double drawY = mv.y + mv.h * 0.5 + (static_cast<double>(ty) - centerTy) * tileDrawPx;
        std::string key = style + "/" + std::to_string(intZ) + "/" + std::to_string(tx) + "/" + std::to_string(ty);

        void *surf = nullptr;
        {
          std::lock_guard<std::mutex> lk(st->mu);
          auto it = st->tileCache.find(key);
          if (it != st->tileCache.end()) {
            if (!it->second.surface && !it->second.pixels.empty()) {
              it->second.surface = c.cairo_image_surface_create_for_data(
                  it->second.pixels.data(),
                  kCairoFormatARGB32,
                  it->second.width,
                  it->second.height,
                  it->second.width * 4);
            }
            surf = it->second.surface;
          }
        }
        if (surf) {
          c.cairo_save(cr);
          c.cairo_translate(cr, drawX, drawY);
          c.cairo_scale(cr, tileDrawPx / 256.0, tileDrawPx / 256.0);
          c.cairo_set_source_surface(cr, surf, 0.0, 0.0);
          if (alpha >= 0.99) c.cairo_paint(cr);
          else c.cairo_paint_with_alpha(cr, alpha);
          c.cairo_restore(cr);
        } else {
          requestMapTileAsync(st, style, intZ, tx, ty);
        }
      }
    }
  };

  drawLayerTiles("satellite", 1.0);
  drawLayerTiles("labels", 0.92);

  // Target pin marker projected accurately in Mercator tile coordinates
  double markerTx = lonToTileXf(mLon, intZ);
  double markerTy = latToTileYf(mLat, intZ);
  // Shortest wrap around dateline relative to centerTx
  double dtx = markerTx - centerTx;
  if (dtx > nTiles * 0.5) dtx -= nTiles;
  if (dtx < -nTiles * 0.5) dtx += nTiles;
  double pinX = mv.x + mv.w * 0.5 + dtx * tileDrawPx;
  double pinY = mv.y + mv.h * 0.5 + (markerTy - centerTy) * tileDrawPx;

  c.cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
  c.cairo_arc(cr, pinX, pinY, 6.0, 0, 2.0 * M_PI);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1.0, 1.0, 1.0, 0.45);
  c.cairo_set_line_width(cr, 2.0);
  c.cairo_arc(cr, pinX, pinY, 13.0, 0, 2.0 * M_PI);
  c.cairo_stroke(cr);

  c.cairo_set_source_rgba(cr, 0.02, 0.03, 0.05, 0.78);
  c.cairo_rectangle(cr, pinX + 12, pinY - 12, 240, 22);
  c.cairo_fill(cr);
  c.cairo_set_source_rgb(cr, 1.0, 1.0, 1.0);
  c.cairo_set_font_size(cr, 12);
  drawTextClamped(c, cr, pinX + 18, pinY + 4, pinLabel, 34);

  c.cairo_restore(cr);

  // Border + coordinates HUD readout
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.2);
  c.cairo_rectangle(cr, mv.x, mv.y, mv.w, mv.h);
  c.cairo_stroke(cr);

  char coordStr[140];
  std::snprintf(coordStr, sizeof(coordStr), "Lat %.4f | Lon %.4f | Zoom %.1f (Tile z=%d) — Drag to pan, scroll to zoom", lat, lon, zoom, intZ);
  c.cairo_set_source_rgb(cr, 0.78, 0.78, 0.85);
  c.cairo_set_font_size(cr, 12);
  c.cairo_move_to(cr, mv.x + 12, mv.y + 22);
  c.cairo_show_text(cr, coordStr);
}

void drawFrame(CairoApi &c, void *cr, const std::shared_ptr<AppState> &st, int W, int H, int animTick) {
  // Pure Monochrome Void Black backdrop
  c.cairo_set_source_rgb(cr, 0.02, 0.02, 0.03);
  c.cairo_rectangle(cr, 0, 0, W, H);
  c.cairo_fill(cr);

  // Top Bar
  c.cairo_set_source_rgb(cr, 0.06, 0.06, 0.08);
  c.cairo_rectangle(cr, 0, 0, W, 56);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14);
  c.cairo_set_line_width(cr, 1.0);
  c.cairo_move_to(cr, 0, 56);
  c.cairo_line_to(cr, W, 56);
  c.cairo_stroke(cr);

  c.cairo_select_font_face(cr, "sans-serif", 0, 1);
  c.cairo_set_font_size(cr, 16);
  c.cairo_set_source_rgb(cr, 1, 1, 1);
  c.cairo_move_to(cr, 24, 34);
  c.cairo_show_text(cr, "JARVIS MARK LVI");

  NavTab tab;
  std::string status, model, inputTxt, osName;
  double cpu, rUsed, rTot;
  bool micOn = st->recordingMic.load();
  std::vector<ChatLine> msgs;
  {
    std::lock_guard<std::mutex> lk(st->mu);
    tab = st->activeTab;
    status = st->statusLine;
    model = st->activeModel;
    inputTxt = st->inputBuffer;
    cpu = st->cpuPct;
    rUsed = st->ramUsedGb;
    rTot = st->ramTotalGb;
    osName = st->osName;
    msgs = st->messages;

    st->btnTabCore = {210, 12, 92, 32};
    st->btnTabMap = {312, 12, 108, 32};
    st->btnTabStudio = {430, 12, 98, 32};
    st->btnTabSettings = {538, 12, 98, 32};
    st->btnClearChat = {W - 210, 12, 90, 32};
    st->btnMic = {24, H - 52, 86, 36};
    st->btnSend = {W - 110, H - 52, 86, 36};
  }

  auto drawNavBtn = [&](Rect r, const char *txt, bool active) {
    c.cairo_set_source_rgb(cr, active ? 0.92 : 0.12, active ? 0.92 : 0.12, active ? 0.95 : 0.15);
    c.cairo_rectangle(cr, r.x, r.y, r.w, r.h);
    c.cairo_fill(cr);
    c.cairo_set_source_rgb(cr, active ? 0.04 : 0.85, active ? 0.04 : 0.85, active ? 0.05 : 0.9);
    c.cairo_set_font_size(cr, 13);
    c.cairo_move_to(cr, r.x + 14, r.y + 21);
    c.cairo_show_text(cr, txt);
  };
  drawNavBtn(st->btnTabCore, "Core", tab == NavTab::CORE);
  drawNavBtn(st->btnTabMap, "Global Map", tab == NavTab::MAP);
  drawNavBtn(st->btnTabStudio, "3D Engine", tab == NavTab::STUDIO3D);
  drawNavBtn(st->btnTabSettings, "System", tab == NavTab::SETTINGS);
  drawNavBtn(st->btnClearChat, "Clear", false);

  if (tab == NavTab::MAP) {
    drawMapTab(c, cr, st, W, H);
  } else if (tab == NavTab::SETTINGS) {
    c.cairo_set_source_rgb(cr, 1, 1, 1);
    c.cairo_set_font_size(cr, 18);
    c.cairo_move_to(cr, 32, 96);
    c.cairo_show_text(cr, "Native Linux Hardware & Runtime Telemetry");
    c.cairo_set_font_size(cr, 14);
    c.cairo_set_source_rgb(cr, 0.78, 0.78, 0.84);
    char b1[200], b2[200], b3[200];
    std::snprintf(b1, sizeof(b1), "Host OS: %s (x86_64 Native X11 + Cairo + PulseAudio)", osName.c_str());
    std::snprintf(b2, sizeof(b2), "CPU Load: %.1f%%   |   System Memory: %.2f GB / %.2f GB", cpu, rUsed, rTot);
    std::snprintf(b3, sizeof(b3), "Active Inference Route: %s   |   Core Socket: 127.0.0.1:%d", model.c_str(), st->port);
    c.cairo_move_to(cr, 32, 134); c.cairo_show_text(cr, b1);
    c.cairo_move_to(cr, 32, 164); c.cairo_show_text(cr, b2);
    c.cairo_move_to(cr, 32, 194); c.cairo_show_text(cr, b3);
    c.cairo_move_to(cr, 32, 232); c.cairo_show_text(cr, "Dependencies: zero WebKit, zero Chromium, zero QtWebEngine.");
  } else if (tab == NavTab::STUDIO3D) {
    // Rotating Wireframe Isometric Cube centered dynamically
    double cx = W * 0.5;
    double cy = H * 0.45;
    double ang = animTick * 0.04;
    double ca = std::cos(ang), sa = std::sin(ang);
    double r = std::min(W, H) * 0.14;
    double pts[8][3] = {
        {-1, -1, -1}, {1, -1, -1}, {1, 1, -1}, {-1, 1, -1},
        {-1, -1, 1}, {1, -1, 1}, {1, 1, 1}, {-1, 1, 1},
    };
    double sx[8], sy[8];
    for (int i = 0; i < 8; i++) {
      double rx = pts[i][0] * ca - pts[i][2] * sa;
      double rz = pts[i][0] * sa + pts[i][2] * ca;
      double ry = pts[i][1] * 0.85 - rz * 0.35;
      sx[i] = cx + rx * r;
      sy[i] = cy + ry * r;
    }
    int edges[12][2] = {{0,1},{1,2},{2,3},{3,0},{4,5},{5,6},{6,7},{7,4},{0,4},{1,5},{2,6},{3,7}};
    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.85);
    c.cairo_set_line_width(cr, 1.8);
    for (auto &e : edges) {
      c.cairo_move_to(cr, sx[e[0]], sy[e[0]]);
      c.cairo_line_to(cr, sx[e[1]], sy[e[1]]);
      c.cairo_stroke(cr);
    }
    c.cairo_set_font_size(cr, 14);
    c.cairo_move_to(cr, cx - 150, cy + r * 1.65);
    c.cairo_show_text(cr, "Native 3D Wireframe Viewport (Cairo X11 Vector Engine)");
  } else {
    // Core Hologram + Conversation Panel
    double orbX = 190.0;
    double orbY = H * 0.42;
    double pulseR = 68.0 + 4.0 * std::sin(animTick * 0.08);
    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14);
    c.cairo_set_line_width(cr, 1.5);
    c.cairo_arc(cr, orbX, orbY, pulseR + 28, 0, 2.0 * M_PI);
    c.cairo_stroke(cr);

    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.55);
    c.cairo_set_line_width(cr, 2.5);
    double rot = animTick * 0.05;
    c.cairo_arc(cr, orbX, orbY, pulseR, rot, rot + 4.2);
    c.cairo_stroke(cr);

    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.9);
    c.cairo_arc(cr, orbX, orbY, 22.0, 0, 2.0 * M_PI);
    c.cairo_fill(cr);

    char tel[128];
    std::snprintf(tel, sizeof(tel), "CPU %.0f%%  |  RAM %.1f/%.1f GB", cpu, rUsed, rTot);
    c.cairo_set_source_rgb(cr, 0.72, 0.72, 0.78);
    c.cairo_set_font_size(cr, 12);
    c.cairo_move_to(cr, 78, orbY + 128);
    c.cairo_show_text(cr, tel);

    // Chat Transcript box
    int chatX = 365;
    int chatW = std::max(260, W - chatX - 24);
    int chatY = 74;
    int chatH = H - 144;
    c.cairo_set_source_rgb(cr, 0.05, 0.05, 0.07);
    c.cairo_rectangle(cr, chatX, chatY, chatW, chatH);
    c.cairo_fill(cr);
    c.cairo_set_source_rgba(cr, 1, 1, 1, 0.14);
    c.cairo_set_line_width(cr, 1.0);
    c.cairo_rectangle(cr, chatX, chatY, chatW, chatH);
    c.cairo_stroke(cr);

    int maxCols = std::max(36, (chatW - 36) / 8);
    std::vector<std::pair<bool, std::string>> lines;
    for (const auto &m : msgs) {
      std::string prefix = m.isUser ? "YOU: " : "JARVIS: ";
      std::string full = prefix + m.text;
      size_t idx = 0;
      while (idx < full.size()) {
        size_t nl = full.find('\n', idx);
        size_t end = (nl != std::string::npos && nl - idx <= static_cast<size_t>(maxCols))
                         ? nl
                         : std::min(full.size(), idx + static_cast<size_t>(maxCols));
        lines.push_back({m.isUser, full.substr(idx, end - idx)});
        idx = (nl != std::string::npos && end == nl) ? nl + 1 : end;
      }
      if (lines.size() > 120) lines.erase(lines.begin(), lines.begin() + 30);
    }

    int maxVisible = std::max(1, (chatH - 24) / 22);
    int startIdx = std::max(0, static_cast<int>(lines.size()) - maxVisible);
    c.cairo_set_font_size(cr, 13);
    int yPos = chatY + 26;
    for (int i = startIdx; i < static_cast<int>(lines.size()); i++) {
      if (lines[i].first) c.cairo_set_source_rgb(cr, 0.98, 0.98, 1.0);
      else c.cairo_set_source_rgb(cr, 0.72, 0.78, 0.86);
      c.cairo_move_to(cr, chatX + 16, yPos);
      c.cairo_show_text(cr, lines[i].second.c_str());
      yPos += 22;
    }
  }

  // Bottom Input Bar
  c.cairo_set_source_rgb(cr, 0.05, 0.05, 0.07);
  c.cairo_rectangle(cr, 0, H - 64, W, 64);
  c.cairo_fill(cr);

  c.cairo_set_source_rgb(cr, micOn ? 0.85 : 0.16, micOn ? 0.22 : 0.16, micOn ? 0.28 : 0.2);
  c.cairo_rectangle(cr, st->btnMic.x, st->btnMic.y, st->btnMic.w, st->btnMic.h);
  c.cairo_fill(cr);
  c.cairo_set_source_rgb(cr, 1, 1, 1);
  c.cairo_set_font_size(cr, 13);
  c.cairo_move_to(cr, st->btnMic.x + 16, st->btnMic.y + 23);
  c.cairo_show_text(cr, micOn ? "STOP" : "MIC");

  int inpX = 120;
  int inpW = std::max(140, W - 240);
  c.cairo_set_source_rgb(cr, 0.09, 0.09, 0.12);
  c.cairo_rectangle(cr, inpX, H - 52, inpW, 36);
  c.cairo_fill(cr);
  c.cairo_set_source_rgba(cr, 1, 1, 1, 0.22);
  c.cairo_rectangle(cr, inpX, H - 52, inpW, 36);
  c.cairo_stroke(cr);

  c.cairo_set_source_rgb(cr, 0.94, 0.94, 0.98);
  std::string inpPreview = inputTxt.empty() ? ("Status: " + status) : inputTxt;
  drawTextClamped(c, cr, inpX + 12, H - 29, inpPreview, std::max(24, (inpW - 24) / 8));

  c.cairo_set_source_rgb(cr, 0.92, 0.92, 0.95);
  c.cairo_rectangle(cr, st->btnSend.x, st->btnSend.y, st->btnSend.w, st->btnSend.h);
  c.cairo_fill(cr);
  c.cairo_set_source_rgb(cr, 0.04, 0.04, 0.05);
  c.cairo_move_to(cr, st->btnSend.x + 22, st->btnSend.y + 23);
  c.cairo_show_text(cr, "SEND");
}

} // namespace

int main(int argc, char **argv) {
  int port = 3000;
  bool selfTest = false;
  for (int i = 1; i < argc; i++) {
    if (std::strcmp(argv[i], "--self-test") == 0) selfTest = true;
    else if (std::atoi(argv[i]) > 0) port = std::atoi(argv[i]);
  }

  X11Api x11;
  CairoApi cairo;
  PulseApi pulse;
  bool x11Ok = x11.load();
  bool cairoOk = cairo.load();
  bool pulseOk = pulse.load();

  auto st = std::make_shared<AppState>();
  st->port = port;
  st->cairo = &cairo;
  readHostTelemetry(st);

  if (selfTest) {
    // Verify ChunkedStreamDecoder across split recv boundaries
    ChunkedStreamDecoder dec;
    std::string decoded;
    dec.feed("18\r\ndata: {\"ty", decoded);
    dec.feed("pe\":\"delta\"}\n\n\r\n0\r\n\r\n", decoded);
    std::string firstObj = jsonExtractFirstArrayObject("{\"results\":[{\"name\":\"Chefchaouen\",\"lat\":35.1688,\"lon\":-5.2636}]}", "results");
    std::string enc = urlEncode("New York");
    bool decodersOk = (decoded == "data: {\"type\":\"delta\"}\n\n") &&
                      dec.isDone() &&
                      std::abs(jsonExtractNumber(firstObj, "lat", 0.0) - 35.1688) < 0.01 &&
                      enc == "New%20York";
    std::printf(
        "JARVIS_NATIVE_ELF_SELFTEST_OK x11=%d cairo=%d pulse=%d decoders=%d ram_gb=%.1f os=\"%s\"\n",
        x11Ok ? 1 : 0,
        cairoOk ? 1 : 0,
        pulseOk ? 1 : 0,
        decodersOk ? 1 : 0,
        st->ramTotalGb,
        st->osName.c_str());
    return (x11Ok && cairoOk && decodersOk) ? 0 : 1;
  }

  if (!x11Ok || !cairoOk) {
    std::fprintf(stderr, "Error: native X11 (libX11.so.6) or Cairo (libcairo.so.2) missing on host.\n");
    return 1;
  }

  void *dpy = x11.XOpenDisplay(nullptr);
  if (!dpy) {
    std::fprintf(stderr, "Error: Could not open X11 DISPLAY. Ensure X11/XWayland DISPLAY is active.\n");
    return 1;
  }

  int screen = x11.XDefaultScreen(dpy);
  Window root = x11.XRootWindow(dpy, screen);
  unsigned long black = x11.XBlackPixel(dpy, screen);
  int W = 1120, H = 700;
  Window win = x11.XCreateSimpleWindow(dpy, root, 40, 40, W, H, 1, black, black);
  x11.XStoreName(dpy, win, "JARVIS MARK LVI — Native Linux Desktop");
  x11.XSelectInput(
      dpy,
      win,
      kExposureMask | kKeyPressMask | kButtonPressMask | kButtonReleaseMask | kPointerMotionMask | kStructureNotifyMask);
  Atom wmDelete = x11.XInternAtom(dpy, "WM_DELETE_WINDOW", 0);
  x11.XSetWMProtocols(dpy, win, &wmDelete, 1);
  x11.XMapWindow(dpy, win);
  x11.XFlush(dpy);

  void *visual = x11.XDefaultVisual(dpy, screen);
  int depth = x11.XDefaultDepth(dpy, screen);
  Pixmap backPix = x11.XCreatePixmap(dpy, win, W, H, depth);
  void *surface = cairo.cairo_xlib_surface_create(dpy, backPix, visual, W, H);
  void *gc = x11.XDefaultGC(dpy, screen);

  launchTrackedWorker(st, [](const std::shared_ptr<AppState> &app) {
    while (app->running.load()) {
      readHostTelemetry(app);
      app->needsRedraw.store(true);
      for (int k = 0; k < 20 && app->running.load(); k++) {
        std::this_thread::sleep_for(std::chrono::milliseconds(100));
      }
    }
  });

  int animTick = 0;
  auto lastAnim = std::chrono::steady_clock::now();

  while (st->running.load()) {
    while (x11.XPending(dpy) > 0) {
      XEvent ev{};
      x11.XNextEvent(dpy, &ev);
      if (ev.type == kClientMessage && static_cast<Atom>(ev.xclient.data.l[0]) == wmDelete) {
        st->running.store(false);
        break;
      } else if (ev.type == kConfigureNotify) {
        if (ev.xconfigure.width != W || ev.xconfigure.height != H) {
          W = std::max(640, ev.xconfigure.width);
          H = std::max(420, ev.xconfigure.height);
          cairo.cairo_surface_destroy(surface);
          x11.XFreePixmap(dpy, backPix);
          backPix = x11.XCreatePixmap(dpy, win, W, H, depth);
          surface = cairo.cairo_xlib_surface_create(dpy, backPix, visual, W, H);
          st->needsRedraw.store(true);
        }
      } else if (ev.type == kExpose) {
        st->needsRedraw.store(true);
      } else if (ev.type == kButtonRelease && ev.xbutton.button == 1) {
        st->mouseDraggingMap.store(false);
      } else if (ev.type == kMotionNotify && st->mouseDraggingMap.load()) {
        int dx = ev.xmotion.x - st->lastDragX;
        int dy = ev.xmotion.y - st->lastDragY;
        st->lastDragX = ev.xmotion.x;
        st->lastDragY = ev.xmotion.y;
        std::lock_guard<std::mutex> lk(st->mu);
        if (st->activeTab == NavTab::MAP) {
          int intZ = std::max(0, std::min(13, static_cast<int>(std::floor(st->mapZoom + 0.35))));
          double fracScale = std::pow(2.0, st->mapZoom - static_cast<double>(intZ));
          double tileDrawPx = 256.0 * fracScale;
          double tx = lonToTileXf(st->mapLon, intZ) - static_cast<double>(dx) / tileDrawPx;
          double ty = latToTileYf(st->mapLat, intZ) - static_cast<double>(dy) / tileDrawPx;
          double nTiles = static_cast<double>(1 << intZ);
          ty = std::max(0.05, std::min(nTiles - 0.05, ty));
          double nextLon = tileXfToLon(tx, intZ);
          while (nextLon > 180.0) nextLon -= 360.0;
          while (nextLon < -180.0) nextLon += 360.0;
          st->mapLon = nextLon;
          st->mapLat = tileYfToLat(ty, intZ);
          st->needsRedraw.store(true);
        }
      } else if (ev.type == kButtonPress) {
        int px = ev.xbutton.x, py = ev.xbutton.y;
        // Mouse wheel zoom inside Global Map
        if (ev.xbutton.button == 4 || ev.xbutton.button == 5) {
          std::lock_guard<std::mutex> lk(st->mu);
          if (st->activeTab == NavTab::MAP && st->mapViewport.contains(px, py)) {
            st->mapZoom = std::max(1.0, std::min(13.0, st->mapZoom + (ev.xbutton.button == 4 ? 0.5 : -0.5)));
            st->needsRedraw.store(true);
          }
          continue;
        }
        std::string mapQueryToRun;
        std::string promptToSend;
        {
          std::lock_guard<std::mutex> lk(st->mu);
          if (st->btnTabCore.contains(px, py)) {
            st->activeTab = NavTab::CORE;
            st->focusMapSearch = false;
          } else if (st->btnTabMap.contains(px, py)) {
            st->activeTab = NavTab::MAP;
            st->focusMapSearch = false;
          } else if (st->btnTabStudio.contains(px, py)) {
            st->activeTab = NavTab::STUDIO3D;
            st->focusMapSearch = false;
          } else if (st->btnTabSettings.contains(px, py)) {
            st->activeTab = NavTab::SETTINGS;
            st->focusMapSearch = false;
          } else if (st->btnClearChat.contains(px, py)) {
            st->messages.clear();
            st->messages.push_back({false, "Conversation cleared."});
          } else if (st->activeTab == NavTab::MAP && st->mapSearchBox.contains(px, py)) {
            st->focusMapSearch = true;
          } else if (st->activeTab == NavTab::MAP && st->btnZoomIn.contains(px, py)) {
            st->mapZoom = std::min(13.0, st->mapZoom + 1.0);
          } else if (st->activeTab == NavTab::MAP && st->btnZoomOut.contains(px, py)) {
            st->mapZoom = std::max(1.0, st->mapZoom - 1.0);
          } else if (st->activeTab == NavTab::MAP && st->btnMapSearch.contains(px, py)) {
            mapQueryToRun = st->mapSearchBuffer;
          } else if (st->activeTab == NavTab::MAP && st->mapViewport.contains(px, py)) {
            st->focusMapSearch = false;
            st->mouseDraggingMap.store(true);
            st->lastDragX = px;
            st->lastDragY = py;
          } else if (st->btnSend.contains(px, py)) {
            promptToSend = st->inputBuffer;
            st->inputBuffer.clear();
          } else {
            st->focusMapSearch = false;
          }
          st->needsRedraw.store(true);
        }
        if (st->btnMic.contains(px, py)) toggleMicCapture(st, pulse);
        if (!mapQueryToRun.empty()) runGeocodeLookup(st, mapQueryToRun);
        if (!promptToSend.empty()) submitPrompt(st, promptToSend);
      } else if (ev.type == kKeyPress) {
        char kbuf[32];
        KeySym sym = 0;
        int len = x11.XLookupString(&ev.xkey, kbuf, sizeof(kbuf) - 1, &sym, nullptr);
        if (sym == kXK_Escape) {
          st->running.store(false);
          break;
        }
        std::string mapQueryToRun;
        std::string promptToSend;
        {
          std::lock_guard<std::mutex> lk(st->mu);
          std::string &target = (st->activeTab == NavTab::MAP && st->focusMapSearch) ? st->mapSearchBuffer : st->inputBuffer;
          if (sym == kXK_BackSpace) {
            if (!target.empty()) target.pop_back();
          } else if (sym == kXK_Return) {
            if (st->activeTab == NavTab::MAP && st->focusMapSearch) {
              mapQueryToRun = st->mapSearchBuffer;
            } else {
              promptToSend = st->inputBuffer;
              st->inputBuffer.clear();
            }
          } else if (len > 0 && static_cast<unsigned char>(kbuf[0]) >= 32) {
            target.append(kbuf, static_cast<size_t>(len));
          }
          st->needsRedraw.store(true);
        }
        if (!mapQueryToRun.empty()) runGeocodeLookup(st, mapQueryToRun);
        if (!promptToSend.empty()) submitPrompt(st, promptToSend);
      }
    }

    auto now = std::chrono::steady_clock::now();
    if (std::chrono::duration_cast<std::chrono::milliseconds>(now - lastAnim).count() >= 45) {
      lastAnim = now;
      NavTab curTab;
      {
        std::lock_guard<std::mutex> lk(st->mu);
        curTab = st->activeTab;
      }
      if (curTab == NavTab::CORE || curTab == NavTab::STUDIO3D) {
        animTick++;
        st->needsRedraw.store(true);
      }
    }

    if (st->needsRedraw.exchange(false)) {
      void *cr = cairo.cairo_create(surface);
      drawFrame(cairo, cr, st, W, H, animTick);
      cairo.cairo_destroy(cr);
      cairo.cairo_surface_flush(surface);
      x11.XCopyArea(dpy, backPix, win, gc, 0, 0, W, H, 0, 0);
      x11.XFlush(dpy);
    }
    usleep(12000);
  }

  st->running.store(false);
  joinAllWorkers(st);

  cairo.cairo_surface_destroy(surface);
  x11.XFreePixmap(dpy, backPix);
  x11.XCloseDisplay(dpy);
  return 0;
}
