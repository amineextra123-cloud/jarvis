"""JARVIS MARK LVI Phase 1 Core Package (Linux & Windows cross-platform)."""

from .cognitive_router import CognitiveRouter, CognitiveRouteDecision, HermesToolCall, extract_hermes_tool_calls
from .config_manager import ConfigManager, resolve_data_dir, default_config
from .google_drive_sync import GoogleDriveSyncEngine, SyncSnapshotResult, encrypt_vault_payload, decrypt_vault_payload
from .memory_store import MemoryStore, MemoryEntry
from .security_matrix import (
    PermissionPolicy,
    RiskTier,
    SecurityMatrix,
    is_protected_path,
    resolve_safe_path,
    validate_shell_command,
)

__all__ = [
    "CognitiveRouter",
    "CognitiveRouteDecision",
    "ConfigManager",
    "GoogleDriveSyncEngine",
    "HermesToolCall",
    "MemoryEntry",
    "MemoryStore",
    "PermissionPolicy",
    "RiskTier",
    "SecurityMatrix",
    "SyncSnapshotResult",
    "decrypt_vault_payload",
    "default_config",
    "encrypt_vault_payload",
    "extract_hermes_tool_calls",
    "is_protected_path",
    "resolve_data_dir",
    "resolve_safe_path",
    "validate_shell_command",
]

__version__ = "0.56.0"
