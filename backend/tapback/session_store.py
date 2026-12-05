"""The Telegram session string is stored only encrypted (AES-256-GCM).

The key lives in a separate file (mode 600) next to the session. Losing either file
means logging in again; it never means a readable session on disk.

Hosted mode keeps one session per account, each under its own key derived from a master
key with HKDF-SHA256 (info = the account id), so no per-account key file exists.
"""

from __future__ import annotations

import os
import secrets
from pathlib import Path

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

_AAD = b"tapback-session-v1"


def _write_private(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    tmp = path.with_suffix(path.suffix + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    os.replace(tmp, path)


def _key(key_file: Path, create: bool) -> bytes:
    if key_file.is_file():
        key = key_file.read_bytes()
        if len(key) != 32:
            raise SystemExit(f"{key_file} is not a 32-byte key")
        return key
    if not create:
        raise SystemExit(f"No session key at {key_file}. Run: python -m tapback login")
    key = AESGCM.generate_key(bit_length=256)
    _write_private(key_file, key)
    return key


def derive_key(master: bytes, info: str) -> bytes:
    """A 32-byte key for one purpose (an account id), derived from the master key."""
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=info.encode()).derive(master)


def master_key(key_file: Path) -> bytes:
    """The hosted master key; created (mode 600) on first use."""
    return _key(key_file, create=True)


def encrypt_to(session_file: Path, key: bytes, session_string: str) -> None:
    nonce = secrets.token_bytes(12)
    _write_private(session_file, nonce + AESGCM(key).encrypt(nonce, session_string.encode(), _AAD))


def decrypt_from(session_file: Path, key: bytes) -> str:
    blob = session_file.read_bytes()
    return AESGCM(key).decrypt(blob[:12], blob[12:], _AAD).decode()


def save(session_file: Path, key_file: Path, session_string: str) -> None:
    encrypt_to(session_file, _key(key_file, create=True), session_string)


def load(session_file: Path, key_file: Path) -> str:
    if not session_file.is_file():
        raise SystemExit(f"No session at {session_file}. Run: python -m tapback login")
    return decrypt_from(session_file, _key(key_file, create=False))


def wipe(session_file: Path, key_file: Path) -> None:
    for path in (session_file, key_file):
        if path.exists():
            path.unlink()
