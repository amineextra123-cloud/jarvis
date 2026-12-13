"""Google Drive Sync Engine & Encrypted Vault Snapshot helpers for JARVIS MARK LVI."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from typing import Any

DRIVE_API_BASE = "https://www.googleapis.com/drive/v3"
DRIVE_UPLOAD_BASE = "https://www.googleapis.com/upload/drive/v3"
SNAPSHOT_FILENAME = "jarvis-cloud-vault.json"


def _derive_key_material(passphrase: str, salt: bytes) -> tuple[bytes, bytes]:
    master = hashlib.pbkdf2_hmac("sha256", passphrase.encode("utf-8"), salt, 120_000, dklen=64)
    return master[:32], master[32:]


def _keystream(enc_key: bytes, nonce: bytes, length: int) -> bytes:
    blocks = bytearray()
    counter = 0
    while len(blocks) < length:
        blocks.extend(hashlib.sha256(enc_key + nonce + counter.to_bytes(4, "big")).digest())
        counter += 1
    return bytes(blocks[:length])


def encrypt_vault_payload(bundle: dict[str, Any], passphrase: str) -> dict[str, str]:
    """Encrypt a JSON sync bundle with PBKDF2-HMAC-SHA256 + AEAD-style Encrypt-then-MAC."""
    if not passphrase:
        raise ValueError("Passphrase is required for vault encryption.")
    plaintext = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    salt = os.urandom(16)
    nonce = os.urandom(16)

    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # type: ignore

        enc_key, _ = _derive_key_material(passphrase, salt)
        aesgcm = AESGCM(enc_key)
        ct = aesgcm.encrypt(nonce[:12], plaintext, None)
        return {
            "encrypted": "true",
            "alg": "PBKDF2-AES256-GCM",
            "salt": base64.b64encode(salt).decode("ascii"),
            "nonce": base64.b64encode(nonce[:12]).decode("ascii"),
            "ciphertext": base64.b64encode(ct).decode("ascii"),
        }
    except ImportError:
        enc_key, mac_key = _derive_key_material(passphrase, salt)
        stream = _keystream(enc_key, nonce, len(plaintext))
        ct = bytes(a ^ b for a, b in zip(plaintext, stream))
        tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
        return {
            "encrypted": "true",
            "alg": "PBKDF2-CTR-HMAC-SHA256",
            "salt": base64.b64encode(salt).decode("ascii"),
            "nonce": base64.b64encode(nonce).decode("ascii"),
            "ciphertext": base64.b64encode(ct).decode("ascii"),
            "tag": base64.b64encode(tag).decode("ascii"),
        }


def decrypt_vault_payload(envelope: dict[str, str], passphrase: str) -> dict[str, Any]:
    """Decrypt a vault snapshot produced by encrypt_vault_payload."""
    alg = envelope.get("alg", "")
    salt = base64.b64decode(envelope["salt"])
    nonce = base64.b64decode(envelope["nonce"])
    ct = base64.b64decode(envelope["ciphertext"])

    if alg == "PBKDF2-AES256-GCM":
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # type: ignore

        enc_key, _ = _derive_key_material(passphrase, salt)
        pt = AESGCM(enc_key).decrypt(nonce, ct, None)
        return json.loads(pt.decode("utf-8"))

    if alg == "PBKDF2-CTR-HMAC-SHA256":
        enc_key, mac_key = _derive_key_material(passphrase, salt)
        expected_tag = hmac.new(mac_key, nonce + ct, hashlib.sha256).digest()
        actual_tag = base64.b64decode(envelope.get("tag", ""))
        if not hmac.compare_digest(expected_tag, actual_tag):
            raise ValueError("Vault integrity check failed (wrong passphrase or corrupted snapshot).")
        stream = _keystream(enc_key, nonce, len(ct))
        pt = bytes(a ^ b for a, b in zip(ct, stream))
        return json.loads(pt.decode("utf-8"))

    raise ValueError(f"Unsupported vault algorithm: {alg}")


@dataclass
class SyncSnapshotResult:
    status: str
    folder_id: str
    file_id: str
    encrypted: bool
    bytes_transferred: int


class GoogleDriveSyncEngine:
    """Google Drive REST v3 sync engine using Bearer OAuth access tokens (SSRF-pinned)."""

    def __init__(self, access_token: str, folder_name: str = "JARVIS_Conversations") -> None:
        if not access_token or not access_token.strip():
            raise ValueError("OAuth access token is required for Google Drive sync.")
        self.access_token = access_token.strip()
        self.folder_name = folder_name.strip() or "JARVIS_Conversations"

    def _request_json(
        self,
        url: str,
        method: str = "GET",
        body: bytes | None = None,
        content_type: str = "application/json",
    ) -> dict[str, Any]:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme != "https" or parsed.hostname not in ("www.googleapis.com", "oauth2.googleapis.com"):
            raise ValueError(f"Disallowed Google Drive endpoint host: {url}")

        req = urllib.request.Request(
            url,
            data=body,
            method=method,
            headers={
                "Authorization": f"Bearer {self.access_token}",
                "Content-Type": content_type,
                "User-Agent": "JARVIS-MARK-LVI-Sync/1.0",
            },
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}

    def ensure_folder(self) -> str:
        safe_name = self.folder_name.replace("'", "")
        q = urllib.parse.quote(
            f"name='{safe_name}' and mimeType='application/vnd.google-apps.folder' and trashed=false"
        )
        found = self._request_json(f"{DRIVE_API_BASE}/files?q={q}&fields=files(id,name)")
        files = found.get("files") or []
        if files:
            return str(files[0]["id"])

        created = self._request_json(
            f"{DRIVE_API_BASE}/files",
            method="POST",
            body=json.dumps(
                {
                    "name": self.folder_name,
                    "mimeType": "application/vnd.google-apps.folder",
                }
            ).encode("utf-8"),
        )
        return str(created["id"])

    def find_snapshot_file(self, folder_id: str, filename: str = SNAPSHOT_FILENAME) -> str | None:
        q = urllib.parse.quote(f"name='{filename}' and '{folder_id}' in parents and trashed=false")
        found = self._request_json(f"{DRIVE_API_BASE}/files?q={q}&fields=files(id,name,modifiedTime)")
        files = found.get("files") or []
        return str(files[0]["id"]) if files else None

    def upload_bundle(
        self,
        bundle: dict[str, Any],
        encrypt_passphrase: str | None = None,
    ) -> SyncSnapshotResult:
        folder_id = self.ensure_folder()
        existing_id = self.find_snapshot_file(folder_id)

        payload_obj: dict[str, Any] = (
            encrypt_vault_payload(bundle, encrypt_passphrase) if encrypt_passphrase else bundle
        )
        payload_bytes = json.dumps(payload_obj, ensure_ascii=False).encode("utf-8")

        boundary = "jarvis_drive_sync_boundary"
        meta = {"name": SNAPSHOT_FILENAME}
        if not existing_id:
            meta["parents"] = [folder_id]

        multipart = (
            f"--{boundary}\r\n"
            "Content-Type: application/json; charset=UTF-8\r\n\r\n"
            f"{json.dumps(meta)}\r\n"
            f"--{boundary}\r\n"
            "Content-Type: application/json\r\n\r\n"
        ).encode("utf-8") + payload_bytes + f"\r\n--{boundary}--\r\n".encode("utf-8")

        if existing_id:
            url = f"{DRIVE_UPLOAD_BASE}/files/{existing_id}?uploadType=multipart"
            method = "PATCH"
        else:
            url = f"{DRIVE_UPLOAD_BASE}/files?uploadType=multipart"
            method = "POST"

        res = self._request_json(
            url,
            method=method,
            body=multipart,
            content_type=f"multipart/related; boundary={boundary}",
        )
        return SyncSnapshotResult(
            status="uploaded",
            folder_id=folder_id,
            file_id=str(res.get("id") or existing_id or ""),
            encrypted=bool(encrypt_passphrase),
            bytes_transferred=len(payload_bytes),
        )
