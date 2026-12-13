"""Comprehensive Phase 1 Unit Tests covering Linux & Windows compatibility."""

from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path

from jarvis_core import (
    CognitiveRouter,
    ConfigManager,
    MemoryStore,
    SecurityMatrix,
    decrypt_vault_payload,
    default_config,
    encrypt_vault_payload,
    extract_hermes_tool_calls,
    is_protected_path,
    resolve_safe_path,
    validate_shell_command,
)
from jarvis_core.cognitive_router import is_safe_loopback_endpoint


class Phase1CoreTests(unittest.TestCase):
    def test_config_manager_atomic_persistence_and_mode_switch(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            mgr = ConfigManager(tmp)
            cfg = mgr.get()
            self.assertEqual(cfg["ui"]["theme_id"], "pure_black_and_white")
            self.assertEqual(cfg["ui"]["license"], "MIT")

            updated = mgr.set_routing_mode("offline_only")
            self.assertEqual(updated["providers"]["routing_mode"], "offline_only")
            self.assertTrue(updated["providers"]["simulate_offline"])

            reloaded = ConfigManager(tmp).get()
            self.assertEqual(reloaded["providers"]["routing_mode"], "offline_only")

    def test_memory_store_sqlite_wal_remember_recall_forget(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = MemoryStore(Path(tmp) / "jarvis.db")
            try:
                m1 = store.remember("preferences", "editor_theme", "pure black and white obsidian", importance=9)
                store.remember("project", "target_os", "Linux AppImage and Windows Portable exe", importance=8)
                store.append_message("session-1", "user", "Check battery and summarize README", "gemini-4-hydrogen", "tier_2_cloud")

                recalled = store.recall("black monochrome theme")
                self.assertEqual(recalled[0].id, m1.id)
                self.assertIn("pure black", recalled[0].value)

                msgs = store.get_messages("session-1")
                self.assertEqual(len(msgs), 1)
                self.assertEqual(msgs[0]["tier_used"], "tier_2_cloud")

                bundle = store.export_vault_bundle(default_config())
                self.assertEqual(len(bundle["memories"]), 2)
                self.assertTrue(store.forget(m1.id))
            finally:
                store.close()

    def test_vault_encryption_roundtrip_and_tamper_detection(self) -> None:
        sample = {"memories": [{"key": "status", "value": "ready"}], "version": 1}
        sealed = encrypt_vault_payload(sample, "stark-monochrome-key-2026")
        self.assertEqual(sealed["encrypted"], "true")
        opened = decrypt_vault_payload(sealed, "stark-monochrome-key-2026")
        self.assertEqual(opened, sample)

        with self.assertRaises(Exception):
            decrypt_vault_payload(sealed, "wrong-passphrase")

    def test_security_matrix_linux_and_windows_path_guards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            safe_file = resolve_safe_path(tmp, "src/App.tsx")
            self.assertTrue(str(safe_file).endswith(os.path.join("src", "App.tsx")))

            # Protected dotfiles & path traversal
            self.assertTrue(is_protected_path(".env"))
            self.assertTrue(is_protected_path("../../etc/passwd"))
            # Windows UNC shares, Alternate Data Streams, Reserved devices
            self.assertTrue(is_protected_path("\\\\fileserver\\secrets\\key.txt"))
            self.assertTrue(is_protected_path("notes.txt:hidden_stream"))
            self.assertTrue(is_protected_path("folder/CON.txt"))

            with self.assertRaises(PermissionError):
                resolve_safe_path(tmp, ".env.local")

            ok_posix, _ = validate_shell_command("ls -la src", mode="host", platform="linux")
            self.assertTrue(ok_posix)
            ok_win, _ = validate_shell_command("dir src", mode="host", platform="win32")
            self.assertTrue(ok_win)
            blocked_chain, _ = validate_shell_command("ls && rm -rf /", mode="host", platform="linux")
            self.assertFalse(blocked_chain)

            matrix = SecurityMatrix(default_config())
            t0_auth = matrix.authorize("get_thermal_telemetry", "telemetry", "T0")
            self.assertTrue(t0_auth["allowed"])
            t2_ask = matrix.authorize("run_workspace_command", "shell", "T2", confirmed=False)
            self.assertTrue(t2_ask["needs_confirmation"])
            t2_confirmed = matrix.authorize("run_workspace_command", "shell", "T2", confirmed=True)
            self.assertTrue(t2_confirmed["allowed"])

    def test_cognitive_router_3tier_decisions_and_hermes_parser(self) -> None:
        cfg = default_config()
        router = CognitiveRouter(cfg)

        fast = router.route("check my battery", local_available=True, cloud_available=True, network_online=True)
        self.assertEqual(fast.tier, "tier_0_fast_path")
        self.assertEqual(fast.fast_path_intent["tool"], "get_battery_telemetry")

        cloud = router.route("architect a distributed plugin hub", local_available=True, cloud_available=True, network_online=True)
        self.assertEqual(cloud.tier, "tier_2_cloud")

        cfg["providers"]["routing_mode"] = "offline_only"
        offline = CognitiveRouter(cfg).route(
            "architect a distributed plugin hub",
            local_available=True,
            cloud_available=True,
            network_online=True,
        )
        self.assertEqual(offline.tier, "tier_1_local")

        calls = extract_hermes_tool_calls(
            'Executing <tool_call>{"name": "app_manage", "arguments": {"action": "list_processes"}}</tool_call>'
        )
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0].name, "app_manage")
        self.assertTrue(is_safe_loopback_endpoint("http://127.0.0.1:1234/v1"))
        self.assertFalse(is_safe_loopback_endpoint("http://169.254.169.254/latest/meta-data"))


if __name__ == "__main__":
    unittest.main()
