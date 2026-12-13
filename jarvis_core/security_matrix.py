"""Security Matrix, Linux & Windows Path Containment, and Risk-Tier Tool Guard."""

from __future__ import annotations

import os
import posixpath
import re
from enum import Enum
from pathlib import Path
from typing import Any


class RiskTier(str, Enum):
    T0 = "T0"  # Read-only / benign telemetry
    T1 = "T1"  # Reversible local workspace action
    T2 = "T2"  # System mutation or host command
    T3 = "T3"  # Destructive / credential / restricted action


class PermissionPolicy(str, Enum):
    ALWAYS_ALLOW = "always_allow"
    ASK = "ask"
    DENY = "deny"


WINDOWS_RESERVED_DEVICES = {
    "CON",
    "PRN",
    "AUX",
    "NUL",
    "COM1",
    "COM2",
    "COM3",
    "COM4",
    "COM5",
    "COM6",
    "COM7",
    "COM8",
    "COM9",
    "LPT1",
    "LPT2",
    "LPT3",
    "LPT4",
    "LPT5",
    "LPT6",
    "LPT7",
    "LPT8",
    "LPT9",
}

PROTECTED_EXACT_OR_PREFIXES = (
    ".env",
    ".git",
    ".ssh",
    ".aws",
    ".jarvis-data/.vault",
    "node_modules",
    "id_rsa",
    "id_ed25519",
)

SAFE_POSIX_COMMANDS = {
    "ls",
    "pwd",
    "uname",
    "uptime",
    "date",
    "whoami",
    "df",
    "free",
    "ps",
    "cat",
    "head",
    "tail",
    "wc",
    "node",
    "python3",
    "python",
    "git",
    "which",
    "echo",
    "mkdir",
    "touch",
}

SAFE_WINDOWS_COMMANDS = {
    "dir",
    "cd",
    "ver",
    "date",
    "whoami",
    "tasklist",
    "where",
    "type",
    "systeminfo",
    "node",
    "python",
    "python3",
    "git",
    "echo",
    "mkdir",
}

DESTRUCTIVE_SHELL_RE = re.compile(
    r"(\b(rm|sudo|mkfs|dd|shutdown|reboot|kill|pkill|chmod|chown|del|erase|rmdir|format|diskpart|reg|bcdedit)\b|[;&|`$><])",
    re.IGNORECASE,
)


def is_protected_path(candidate: str) -> bool:
    """Detect protected credential/system paths & unsafe Linux/Windows syntax."""
    if not candidate or "\x00" in candidate:
        return True
    raw = str(candidate).strip()
    if raw.startswith("\\\\") or raw.startswith("//"):
        # Block Windows UNC network shares (\\server\share)
        return True
    # Block Windows Alternate Data Streams (ADS: foo.txt:secret) while allowing drive letters (C:\...)
    colon_check = raw[2:] if re.match(r"^[A-Za-z]:", raw) else raw
    if ":" in colon_check:
        return True

    norm = raw.replace("\\", "/")
    if norm.startswith("/") or re.match(r"^[A-Za-z]:/", norm):
        return True
    if ".." in norm.split("/"):
        return True

    parts = [p for p in posixpath.normpath(norm).split("/") if p and p != "."]
    if not parts:
        return False

    for part in parts:
        stem = part.split(".")[0].upper()
        if stem in WINDOWS_RESERVED_DEVICES:
            return True
        low = part.lower()
        for protected in PROTECTED_EXACT_OR_PREFIXES:
            if low == protected or low.startswith(f"{protected}.") or norm.lower().startswith(f"{protected}/"):
                return True

    return False


def resolve_safe_path(root: str | Path, rel_path: str) -> Path:
    """Resolve rel_path strictly inside root across both POSIX (Linux) and NTFS (Windows)."""
    if is_protected_path(rel_path):
        raise PermissionError(f"Access denied to protected or escaping path: {rel_path}")

    root_path = Path(root).expanduser().resolve()
    cleaned = rel_path.replace("\\", "/").lstrip("/")
    resolved = (root_path / cleaned).resolve()

    root_cmp = os.path.normcase(str(root_path))
    res_cmp = os.path.normcase(str(resolved))
    if res_cmp != root_cmp and not res_cmp.startswith(root_cmp + os.sep):
        raise PermissionError(f"Path traversal rejected outside workspace root: {rel_path}")
    return resolved


def validate_shell_command(command: str, mode: str = "sandbox", platform: str | None = None) -> tuple[bool, str]:
    """Validate terminal commands safely for both Linux POSIX and Windows hosts."""
    trimmed = (command or "").strip()
    if not trimmed:
        return False, "Empty command."
    if len(trimmed) > 400 or DESTRUCTIVE_SHELL_RE.search(trimmed):
        return False, "Blocked: command contains shell chaining operators or destructive tokens."

    tokens = [t.strip("\"'") for t in re.findall(r'(?:[^\s"\']+|"[^"]*"|\'[^\']*\')+', trimmed)]
    if not tokens:
        return False, "No executable token parsed."

    executable = Path(tokens[0]).name.lower()
    is_win = (platform or os.name) == "nt" or str(platform or "").startswith("win")
    allowlist = SAFE_WINDOWS_COMMANDS if is_win else SAFE_POSIX_COMMANDS
    if executable not in allowlist:
        return False, f"Executable '{executable}' is outside the JARVIS allowlist."

    if mode == "host" and executable in ("mkdir", "touch"):
        return False, f"Write command '{executable}' is restricted to Sandbox mode."

    for arg in tokens[1:]:
        if not arg or arg.startswith("-") or arg.startswith("/"):
            if arg.startswith("/") and not is_win:
                return False, f"Absolute path '{arg}' blocked in shell validator."
            continue
        if is_protected_path(arg):
            return False, f"Protected or traversing argument blocked: {arg}"

    return True, "ok"


class SecurityMatrix:
    """Evaluates risk tier + user category policy before any JARVIS tool executes."""

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config

    def get_policy(self, tool_name: str, category: str) -> PermissionPolicy:
        sec = self.config.get("security", {})
        overrides = sec.get("tool_overrides", {}) or {}
        if tool_name in overrides:
            return PermissionPolicy(overrides[tool_name])
        policies = sec.get("category_policies", {}) or {}
        raw = policies.get(category, "ask")
        try:
            return PermissionPolicy(raw)
        except ValueError:
            return PermissionPolicy.ASK

    def authorize(
        self,
        tool_name: str,
        category: str,
        risk_tier: RiskTier | str,
        confirmed: bool = False,
    ) -> dict[str, Any]:
        tier = RiskTier(risk_tier)
        review_mode = str(self.config.get("ui", {}).get("execution_review_mode", "automatic_review"))
        policy = self.get_policy(tool_name, category)

        if policy == PermissionPolicy.DENY or tier == RiskTier.T3:
            return {
                "allowed": False,
                "needs_confirmation": False,
                "reason": f"Blocked by Security Matrix ({tier.value} / policy={policy.value}).",
            }

        if review_mode == "no_review" or tier == RiskTier.T0 or policy == PermissionPolicy.ALWAYS_ALLOW or confirmed:
            return {
                "allowed": True,
                "needs_confirmation": False,
                "reason": "Authorized",
            }

        return {
            "allowed": False,
            "needs_confirmation": True,
            "reason": f"Confirmation required for {tool_name} ({tier.value}).",
        }
