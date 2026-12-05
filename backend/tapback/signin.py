"""Hosted mode: signing in to Telegram from the phone screen (phone -> code -> 2FA password).

Each sign-in gets its own Telethon client with an empty StringSession, kept in memory under a
random loginId for 5 minutes. The phone number stays in memory only as long as that (Telegram
needs it again with the code); phone numbers, codes and passwords are never stored or logged.

Abuse limits: 5 starts an hour per client IP and 50 a day for the whole server.
"""

from __future__ import annotations

import logging
import math
import re
import secrets
import time
from collections import deque
from dataclasses import dataclass
from typing import Any, Callable

from telethon import TelegramClient, errors
from telethon.sessions import StringSession

PENDING_TTL_S = 300
STARTS_PER_IP_PER_HOUR = 5
STARTS_PER_DAY = 50
MAX_CODE_TRIES = 5

_PHONE = re.compile(r"\+?\d{7,15}")
_CODE = re.compile(r"\d{4,8}")

log = logging.getLogger("tapback.signin")


class SignInError(Exception):
    """A failed step, with an HTTP status and a short message for the phone screen."""

    def __init__(self, status: int, human: str):
        super().__init__(human)
        self.status, self.human = status, human


@dataclass
class SignedIn:
    """Telegram accepted the sign-in. The caller owns `client` from here on (still connected)."""

    user_id: int
    session: str
    client: Any


@dataclass
class _Pending:
    client: Any
    phone: str  # memory only, for auth.signIn; gone when the login ends or expires
    phone_code_hash: str
    expires: float
    tries: int = 0
    need_password: bool = False
    busy: bool = False


def _human(exc: Exception) -> SignInError:
    """Telegram's errors as short messages. Only the error type is ever logged."""
    if isinstance(exc, errors.FloodWaitError):
        minutes = max(1, math.ceil(int(getattr(exc, "seconds", 60) or 60) / 60))
        return SignInError(429, f"Telegram asks you to wait {minutes} min before trying again.")
    if isinstance(exc, errors.PhoneNumberFloodError):
        return SignInError(429, "Telegram has sent this number too many codes. Try again later.")
    if isinstance(exc, errors.PhoneNumberInvalidError):
        return SignInError(400, "That phone number isn't valid. Use the international format, for example +44 7700 900123.")
    if isinstance(exc, errors.PhoneNumberBannedError):
        return SignInError(403, "Telegram doesn't allow this phone number.")
    if isinstance(exc, errors.PhoneNumberUnoccupiedError):
        return SignInError(400, "This number has no Telegram account. Sign up in the Telegram app first.")
    if isinstance(exc, errors.PhoneCodeInvalidError):
        return SignInError(400, "Wrong code. Check the code Telegram sent you and try again.")
    if isinstance(exc, (errors.PhoneCodeExpiredError, errors.PhoneCodeEmptyError)):
        return SignInError(410, "That code expired. Start again to get a new one.")
    if isinstance(exc, errors.PasswordHashInvalidError):
        return SignInError(400, "Wrong password. Try again.")
    if isinstance(exc, errors.RPCError):
        return SignInError(502, "Telegram didn't accept it. Try again.")
    return SignInError(503, "Can't reach Telegram right now. Try again in a minute.")


class SignIn:
    def __init__(self, api_id: int, api_hash: str, *, client_factory: Callable[[], Any] | None = None,
                 clock: Callable[[], float] = time.monotonic):
        # flood_sleep_threshold=0: a flood wait comes back as a message, never as a hung request.
        self._factory = client_factory or (lambda: TelegramClient(StringSession(), api_id, api_hash,
                                                                  flood_sleep_threshold=0))
        self._clock = clock
        self._pending: dict[str, _Pending] = {}
        self._by_ip: dict[str, deque[float]] = {}
        self._all: deque[float] = deque()

    # limits ---------------------------------------------------------------------------
    def _limit(self, ip: str) -> None:
        now = self._clock()
        while self._all and now - self._all[0] > 86400:
            self._all.popleft()
        for key in [k for k, q in self._by_ip.items() if not q or now - q[-1] > 3600]:
            del self._by_ip[key]
        mine = self._by_ip.setdefault(ip, deque())
        while mine and now - mine[0] > 3600:
            mine.popleft()
        if len(mine) >= STARTS_PER_IP_PER_HOUR:
            raise SignInError(429, "Too many sign-in attempts from your network. Try again in an hour.")
        if len(self._all) >= STARTS_PER_DAY:
            raise SignInError(429, "TapBack has had too many sign-ins today. Try again tomorrow.")
        mine.append(now)
        self._all.append(now)

    # pending logins -------------------------------------------------------------------
    async def _drop(self, login_id: str) -> None:
        pending = self._pending.pop(login_id, None)
        if pending is not None:
            try:
                await pending.client.disconnect()
            except Exception as exc:
                log.warning("sign-in client disconnect failed: %s", type(exc).__name__)

    async def sweep(self) -> None:
        """Ends sign-ins older than 5 minutes and disconnects their clients."""
        now = self._clock()
        for login_id in [k for k, p in self._pending.items() if p.expires <= now and not p.busy]:
            await self._drop(login_id)

    async def close_all(self) -> None:
        for login_id in list(self._pending):
            await self._drop(login_id)

    def _get(self, login_id: str) -> _Pending:
        pending = self._pending.get(str(login_id or ""))
        if pending is None or pending.expires <= self._clock():
            raise SignInError(410, "This sign-in expired. Start again.")
        if pending.busy:
            raise SignInError(409, "Still checking the last one. Wait a moment.")
        return pending

    # steps ----------------------------------------------------------------------------
    async def start(self, phone: str, ip: str) -> str:
        """Sends the login code. Returns the loginId for the next step."""
        await self.sweep()
        phone = re.sub(r"[\s().-]", "", str(phone or ""))
        if not _PHONE.fullmatch(phone):
            raise SignInError(400, "Type your phone number in international format, for example +44 7700 900123.")
        self._limit(ip)
        client = self._factory()
        try:
            await client.connect()
            sent = await client.send_code_request(phone)
        except Exception as exc:
            log.warning("sign-in: sending the code failed: %s", type(exc).__name__)
            try:
                await client.disconnect()
            except Exception:
                pass
            raise _human(exc) from None
        login_id = secrets.token_urlsafe(24)
        self._pending[login_id] = _Pending(client, phone, sent.phone_code_hash, self._clock() + PENDING_TTL_S)
        log.info("sign-in: code sent")
        return login_id

    async def code(self, login_id: str, code: str) -> SignedIn | None:
        """Checks the code. None means Telegram wants the two-step verification password next."""
        await self.sweep()
        pending = self._get(login_id)
        code = re.sub(r"[\s-]", "", str(code or ""))
        if not _CODE.fullmatch(code):
            raise SignInError(400, "The code is the digits Telegram sent you.")
        if pending.need_password:
            raise SignInError(409, "Type your two-step verification password instead.")
        pending.busy = True
        try:
            user = await pending.client.sign_in(phone=pending.phone, code=code, phone_code_hash=pending.phone_code_hash)
        except errors.SessionPasswordNeededError:
            pending.need_password = True
            log.info("sign-in: code accepted, password needed")
            return None
        except Exception as exc:
            log.warning("sign-in: code step failed: %s", type(exc).__name__)
            failure = _human(exc)
            pending.tries += 1
            if failure.status != 400 or pending.tries >= MAX_CODE_TRIES:
                pending.busy = False
                await self._drop(login_id)
                if failure.status == 400:
                    failure = SignInError(429, "Too many wrong codes. Start again.")
            raise failure from None
        finally:
            pending.busy = False
        return self._done(login_id, user)

    async def password(self, login_id: str, password: str) -> SignedIn:
        await self.sweep()
        pending = self._get(login_id)
        if not pending.need_password:
            raise SignInError(409, "Type the code first.")
        if not isinstance(password, str) or not password or len(password) > 256:
            raise SignInError(400, "Type your two-step verification password.")
        pending.busy = True
        try:
            user = await pending.client.sign_in(password=password)
        except Exception as exc:
            log.warning("sign-in: password step failed: %s", type(exc).__name__)
            failure = _human(exc)
            pending.tries += 1
            if failure.status != 400 or pending.tries >= MAX_CODE_TRIES:
                pending.busy = False
                await self._drop(login_id)
                if failure.status == 400:
                    failure = SignInError(429, "Too many wrong passwords. Start again.")
            raise failure from None
        finally:
            pending.busy = False
        return self._done(login_id, user)

    def _done(self, login_id: str, user: Any) -> SignedIn:
        pending = self._pending.pop(login_id)
        log.info("sign-in: signed in")
        return SignedIn(user_id=int(user.id), session=pending.client.session.save(), client=pending.client)
