"""Hosted mode: the account registry and each account's files.

DATA_DIR/accounts.sqlite holds accounts (an opaque random id, when it was created, and an
HMAC of the Telegram user id so signing in again reuses the account) and devices (SHA-256 of
the device token -> account id). No phone number, name or message text is stored.

DATA_DIR/accounts/<id>/ holds that account's Store and its Telegram session, encrypted with
AES-256-GCM under a key derived from the master key (HKDF-SHA256, info = the account id).
Directories are 0700 and files 0600.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time
from pathlib import Path

from . import session_store
from .store import Store

_ID = re.compile(r"[A-Za-z0-9_-]{16,64}")


def _h(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


class Accounts:
    def __init__(self, data_dir: Path | str, master_key: bytes, clock=time.time):
        if len(master_key) != 32:
            raise ValueError("the master key must be 32 bytes")
        self._master = master_key
        self._user_key = session_store.derive_key(master_key, "tapback-telegram-user-id")
        self._clock = clock
        self._lock = threading.Lock()
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.data_dir, 0o700)
        (self.data_dir / "accounts").mkdir(exist_ok=True, mode=0o700)
        path = self.data_dir / "accounts.sqlite"
        path.touch(mode=0o600, exist_ok=True)
        os.chmod(path, 0o600)
        self._db = sqlite3.connect(str(path), check_same_thread=False, isolation_level=None)
        self._db.executescript(
            """
            CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, created REAL NOT NULL,
                tg_user TEXT NOT NULL UNIQUE);
            CREATE TABLE IF NOT EXISTS devices (token_hash TEXT PRIMARY KEY,
                account_id TEXT NOT NULL REFERENCES accounts(id), created REAL NOT NULL);
            """
        )

    def _user_hash(self, tg_user_id: int) -> str:
        # Keyed, so the registry can't be matched against a list of Telegram user ids.
        return hmac.new(self._user_key, str(int(tg_user_id)).encode(), hashlib.sha256).hexdigest()

    # accounts -----------------------------------------------------------------------
    def count(self) -> int:
        with self._lock:
            return self._db.execute("SELECT COUNT(*) FROM accounts").fetchone()[0]

    def find(self, tg_user_id: int) -> str | None:
        with self._lock:
            row = self._db.execute("SELECT id FROM accounts WHERE tg_user = ?", (self._user_hash(tg_user_id),)).fetchone()
        return row[0] if row else None

    def create(self, tg_user_id: int) -> str:
        account_id = secrets.token_urlsafe(18)
        with self._lock:
            self._db.execute("INSERT INTO accounts(id, created, tg_user) VALUES (?, ?, ?)",
                             (account_id, self._clock(), self._user_hash(tg_user_id)))
        self.dir(account_id).mkdir(mode=0o700)
        return account_id

    def exists(self, account_id: str) -> bool:
        with self._lock:
            return self._db.execute("SELECT 1 FROM accounts WHERE id = ?", (account_id,)).fetchone() is not None

    def delete(self, account_id: str) -> None:
        """Forgets the account, its devices and every file it had."""
        with self._lock:
            self._db.execute("BEGIN")
            self._db.execute("DELETE FROM devices WHERE account_id = ?", (account_id,))
            self._db.execute("DELETE FROM accounts WHERE id = ?", (account_id,))
            self._db.execute("COMMIT")
        shutil.rmtree(self.dir(account_id), ignore_errors=True)

    def dir(self, account_id: str) -> Path:
        if not _ID.fullmatch(account_id):
            raise ValueError("bad account id")
        return self.data_dir / "accounts" / account_id

    def store(self, account_id: str) -> Store:
        return Store(self.dir(account_id) / "tapback.sqlite")

    # sessions -----------------------------------------------------------------------
    def _session_file(self, account_id: str) -> Path:
        return self.dir(account_id) / "session.enc"

    def save_session(self, account_id: str, session_string: str) -> None:
        key = session_store.derive_key(self._master, account_id)
        session_store.encrypt_to(self._session_file(account_id), key, session_string)

    def load_session(self, account_id: str) -> str | None:
        path = self._session_file(account_id)
        if not path.is_file():
            return None
        return session_store.decrypt_from(path, session_store.derive_key(self._master, account_id))

    def wipe_session(self, account_id: str) -> None:
        self._session_file(account_id).unlink(missing_ok=True)

    # devices ------------------------------------------------------------------------
    def issue_device(self, account_id: str) -> str:
        token = secrets.token_urlsafe(32)
        with self._lock:
            self._db.execute("INSERT INTO devices(token_hash, account_id, created) VALUES (?, ?, ?)",
                             (_h(token), account_id, self._clock()))
        return token

    def account_for(self, token: str | None) -> str | None:
        if not token:
            return None
        with self._lock:
            row = self._db.execute("SELECT account_id FROM devices WHERE token_hash = ?", (_h(token),)).fetchone()
        return row[0] if row else None
