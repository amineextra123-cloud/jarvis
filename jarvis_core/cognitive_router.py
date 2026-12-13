"""3-Tier Hybrid CognitiveRouter (Tier 0 Fast-Path, Tier 1 Local Runtime, Tier 2 Cloud Gemini)."""

from __future__ import annotations

import ipaddress
import json
import re
import urllib.parse
from dataclasses import dataclass, field
from typing import Any


@dataclass
class HermesToolCall:
    name: str
    arguments: dict[str, Any] = field(default_factory=dict)


@dataclass
class CognitiveRouteDecision:
    tier: str
    reason: str
    fast_path_intent: dict[str, Any] | None = None


_FAST_PATH_RULES: list[tuple[re.Pattern[str], dict[str, Any]]] = [
    (re.compile(r"\b(?:battery|charge level|wattage)\b", re.I), {"tool": "get_battery_telemetry", "arguments": {}}),
    (re.compile(r"\b(?:cpu temp|thermal|system status|hardware telemetry)\b", re.I), {"tool": "get_thermal_telemetry", "arguments": {}}),
    (re.compile(r"\b(?:mute mic|mute microphone)\b", re.I), {"ui_action": "mute_mic"}),
    (re.compile(r"\b(?:unmute mic|unmute microphone)\b", re.I), {"ui_action": "unmute_mic"}),
    (re.compile(r"\b(?:hand tracking|camera gesture)\b", re.I), {"ui_action": "switch_to_hand_tracking"}),
    (re.compile(r"\b(?:close steam|exit steam)\b", re.I), {"tool": "execute_os_action", "arguments": {"action": "close_steam"}}),
    (re.compile(r"\b(?:open steam|reopen steam)\b", re.I), {"tool": "execute_os_action", "arguments": {"action": "reopen_steam"}}),
    (re.compile(r"\b(?:restart wifi|reconnect wifi)\b", re.I), {"tool": "execute_os_action", "arguments": {"action": "restart_wifi"}}),
    (re.compile(r"\b(?:open|connect to)\s+github\b", re.I), {"tool": "app_manage", "arguments": {"action": "launch", "target": "github"}}),
]

_HERMES_BLOCK_RE = re.compile(r"<tool_call>\s*(\{[\s\S]*?\})\s*</tool_call>", re.IGNORECASE)


def extract_hermes_tool_calls(text: str) -> list[HermesToolCall]:
    """Parse Hermes XML <tool_call>{...}</tool_call> payloads from local LLM responses."""
    calls: list[HermesToolCall] = []
    for match in _HERMES_BLOCK_RE.finditer(text or ""):
        try:
            payload = json.loads(match.group(1))
            name = str(payload.get("name") or "").strip()
            args = payload.get("arguments") or {}
            if name and isinstance(args, dict):
                calls.append(HermesToolCall(name=name, arguments=args))
        except ValueError:
            continue
    return calls


def match_fast_path(prompt: str) -> dict[str, Any] | None:
    """Deterministic Tier 0 reflex matching for low-latency commands."""
    clean = (prompt or "").strip()
    if not clean or len(clean) > 120:
        return None
    if re.search(r"\b(and then|after that|summarize|explain why|refactor)\b", clean, re.I):
        return None

    vol_match = re.search(r"\bset\s+(?:the\s+)?volume\s+(?:to\s+)?(\d{1,3})%?\b", clean, re.I)
    if vol_match:
        level = max(0, min(100, int(vol_match.group(1))))
        return {"tool": "media_control", "arguments": {"action": "set_volume", "level": level}}

    for pattern, intent in _FAST_PATH_RULES:
        if pattern.search(clean):
            return dict(intent)
    return None


def is_safe_loopback_endpoint(base_url: str) -> bool:
    """Prevent SSRF on local LLM endpoints — permits strictly loopback hostnames/IPs."""
    try:
        parsed = urllib.parse.urlparse(base_url.strip())
    except ValueError:
        return False
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.hostname or "").lower()
    if host in ("localhost", "127.0.0.1", "::1"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


class CognitiveRouter:
    """3-Tier JARVIS CognitiveRouter unifying Fast-Path, Local Runtime, and Cloud Gemini."""

    def __init__(self, config: dict[str, Any]) -> None:
        self.config = config

    def route(
        self,
        prompt: str,
        *,
        local_available: bool,
        cloud_available: bool,
        network_online: bool,
        has_attachments: bool = False,
        history_count: int = 0,
    ) -> CognitiveRouteDecision:
        providers = self.config.get("providers", {})
        mode = str(providers.get("routing_mode", "hybrid_auto"))
        simulate_offline = bool(providers.get("simulate_offline", False))
        effective_online = bool(network_online and not simulate_offline)
        fast_in_online = bool(providers.get("enable_fast_path_in_online_mode", True))

        fast_intent = match_fast_path(prompt)
        if fast_intent and (mode != "online_only" or fast_in_online):
            return CognitiveRouteDecision(
                tier="tier_0_fast_path",
                reason="Matched deterministic Tier 0 fast-path reflex.",
                fast_path_intent=fast_intent,
            )

        if mode == "offline_only" or simulate_offline:
            return CognitiveRouteDecision(
                tier="tier_1_local",
                reason="Offline-Only mode locks inference strictly to local AI runtime.",
            )

        if mode == "online_only":
            if effective_online and cloud_available:
                return CognitiveRouteDecision(
                    tier="tier_2_cloud",
                    reason="Online Priority routes directly to Gemini Cloud reasoning.",
                )
            return CognitiveRouteDecision(
                tier="tier_1_local",
                reason="Online Priority cloud unavailable — failing back to local AI runtime.",
            )

        # hybrid_auto: prefer cloud when reachable + configured, else seamless Tier 1 local
        if effective_online and cloud_available:
            if has_attachments or history_count >= 0:
                return CognitiveRouteDecision(
                    tier="tier_2_cloud",
                    reason="Hybrid Auto detected active network + Cloud API; using Gemini Cloud.",
                )

        if local_available:
            return CognitiveRouteDecision(
                tier="tier_1_local",
                reason="Hybrid Auto routing via local AI runtime (offline or no cloud key).",
            )

        return CognitiveRouteDecision(
            tier="tier_2_cloud" if effective_online and cloud_available else "tier_1_local",
            reason="Default fallback route.",
        )


def main() -> None:
    """CLI smoke entrypoint for jarvis-core package."""
    from .config_manager import ConfigManager

    cfg = ConfigManager().get()
    router = CognitiveRouter(cfg)
    decision = router.route(
        "check my cpu temperature",
        local_available=True,
        cloud_available=False,
        network_online=False,
    )
    print(json.dumps({"version": "0.56.0", "tier": decision.tier, "reason": decision.reason}))


if __name__ == "__main__":
    main()
