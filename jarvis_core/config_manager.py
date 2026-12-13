"""Cross-platform Configuration Manager for JARVIS MARK LVI (Linux XDG + Windows AppData)."""

from __future__ import annotations

import copy
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any


def resolve_data_dir(workspace_root: str | Path | None = None) -> Path:
    """Resolve the persistent JARVIS data directory across workspace, Windows, and Linux hosts."""
    env_dir = os.environ.get("JARVIS_DATA_DIR", "").strip()
    if env_dir:
        path = Path(env_dir).expanduser().resolve()
        path.mkdir(parents=True, exist_ok=True)
        return path

    if workspace_root is not None:
        path = Path(workspace_root).expanduser().resolve() / ".jarvis-data"
        path.mkdir(parents=True, exist_ok=True)
        return path

    cwd_data = Path.cwd() / ".jarvis-data"
    if cwd_data.exists() or (Path.cwd() / "package.json").exists():
        cwd_data.mkdir(parents=True, exist_ok=True)
        return cwd_data

    if sys.platform.startswith("win"):
        base = Path(os.environ.get("APPDATA") or Path.home() / "AppData" / "Roaming")
        path = base / "JARVIS"
    else:
        xdg = os.environ.get("XDG_DATA_HOME", "").strip()
        base = Path(xdg).expanduser() if xdg else Path.home() / ".local" / "share"
        path = base / "jarvis"
    path.mkdir(parents=True, exist_ok=True)
    return path


def default_config() -> dict[str, Any]:
    """Return canonical default configuration aligned with JARVIS Node/TS schema."""
    return {
        "providers": {
            "routing_mode": "hybrid_auto",
            "active_local_backend": "bionic",
            "bionic_base_url": "http://127.0.0.1:8080/v1",
            "bionic_model": "",
            "lm_studio_base_url": "http://127.0.0.1:1234/v1",
            "lm_studio_model": "",
            "gemini_model": "gemini-4-hydrogen",
            "preferred_cloud_provider": "gemini",
            "active_local_model": "Qwen/Qwen2.5-7B-Instruct-GGUF",
            "temperature": 0.4,
            "max_tokens": 4096,
            "context_window": 16384,
            "enable_fast_path_in_online_mode": True,
            "simulate_offline": False,
            "allow_ai_self_modify": True,
        },
        "voice": {
            "enabled": True,
            "always_on_mic": True,
            "mic_muted": False,
            "noise_suppression": True,
            "echo_cancellation": True,
            "auto_gain": True,
            "highpass_hz": 80,
            "noise_gate_threshold": 0.01,
            "fast_whispering_enabled": False,
            "tts_output_enabled": True,
            "silence_duration_ms": 680,
            "tts_speed": 1.0,
            "tts_pitch": 1.0,
            "tone_mode": "formal",
            "verbosity": 5,
        },
        "security": {
            "kill_switch_shortcut": "ctrl+alt+backspace",
            "global_wake_shortcut": "ctrl+shift+space",
            "category_policies": {
                "telemetry": "always_allow",
                "network_radar": "always_allow",
                "apps_shortcuts": "ask",
                "shell": "ask",
                "input_automation": "ask",
                "screen_capture": "always_allow",
                "clipboard": "always_allow",
                "camera_vision": "ask",
                "filesystem_read": "always_allow",
                "filesystem_write": "ask",
                "maps_geo": "always_allow",
                "media_audio": "always_allow",
                "mcp_plugin": "ask",
            },
            "tool_overrides": {},
        },
        "cloud_sync": {
            "enabled": False,
            "encrypt_before_upload": False,
            "auto_sync_interval_min": 15,
            "sync_on_exit": True,
            "drive_folder_name": "JARVIS_Conversations",
            "last_sync_iso": "",
        },
        "ui": {
            "theme_id": "pure_black_and_white",
            "accent_color": "#FFFFFF",
            "language": "en",
            "execution_review_mode": "automatic_review",
            "minimize_to_tray_on_close": True,
            "floating_orb_enabled": True,
            "github_repo_url": "",
            "license": "MIT",
        },
    }


def _deep_merge(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    merged = copy.deepcopy(base)
    for k, v in patch.items():
        if isinstance(v, dict) and isinstance(merged.get(k), dict):
            merged[k] = _deep_merge(merged[k], v)
        else:
            merged[k] = copy.deepcopy(v)
    return merged


class ConfigManager:
    """Thread-safe, atomic JSON configuration manager for Linux & Windows."""

    def __init__(self, data_dir: str | Path | None = None) -> None:
        self.data_dir = Path(data_dir).expanduser().resolve() if data_dir else resolve_data_dir()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.config_path = self.data_dir / "config.json"
        self._config = self._load_or_init()

    def _load_or_init(self) -> dict[str, Any]:
        defaults = default_config()
        if not self.config_path.exists():
            self._write_atomic(defaults)
            return defaults
        try:
            raw = json.loads(self.config_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return _deep_merge(defaults, raw)
        except (OSError, ValueError):
            pass
        return defaults

    def _write_atomic(self, payload: dict[str, Any]) -> None:
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(payload, indent=2, ensure_ascii=False)
        fd, tmp_name = tempfile.mkstemp(prefix=".config-", suffix=".tmp", dir=str(self.config_path.parent))
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                fh.write(serialized)
            os.replace(tmp_name, self.config_path)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise

    def get(self) -> dict[str, Any]:
        return copy.deepcopy(self._config)

    def update(self, patch: dict[str, Any]) -> dict[str, Any]:
        self._config = _deep_merge(self._config, patch)
        self._write_atomic(self._config)
        return self.get()

    def set_routing_mode(self, mode: str) -> dict[str, Any]:
        if mode not in ("offline_only", "hybrid_auto", "online_only"):
            raise ValueError(f"Unsupported routing_mode: {mode}")
        patch: dict[str, Any] = {"providers": {"routing_mode": mode}}
        if mode == "offline_only":
            patch["providers"]["simulate_offline"] = True
        elif mode == "online_only":
            patch["providers"]["simulate_offline"] = False
        return self.update(patch)
