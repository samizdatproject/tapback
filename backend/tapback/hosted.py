"""Hosted mode: one public server, many users, each signed in to their own Telegram.

Every device token belongs to one account, and every request and WebSocket resolves its
tenant (that account's Telegram client, Store and Hub) from the token, so nothing is shared
between accounts. A tenant starts on its first request and stops after 15 minutes with no
open sockets. Dictation is off: no audio is accepted or transcribed.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from typing import Callable

from fastapi import Depends, FastAPI, HTTPException, Request
from pydantic import BaseModel

from .accounts import Accounts
from .app import LOGOUT_UNCONFIRMED, Hub, Telegram, Tenant, TenantUnavailable, base_app, close_sockets
from .signin import SignedIn, SignIn, SignInError
from .tg import SessionInvalid

IDLE_S = 900
SWEEP_EVERY_S = 60
FULL = "TapBack is full right now, so no new accounts can join. Nothing was kept. Try again later."

log = logging.getLogger("tapback.hosted")

MakeTelegram = Callable[[str, str], Telegram]  # (account id, session string) -> a client, not started yet


class HostedTenants:
    def __init__(self, accounts: Accounts, make_telegram: MakeTelegram, idle_s: float = IDLE_S,
                 clock: Callable[[], float] = time.monotonic):
        self.accounts, self._make, self.idle_s, self._clock = accounts, make_telegram, idle_s, clock
        self.live: dict[str, Tenant] = {}
        self._last: dict[str, float] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def _lock(self, account_id: str) -> asyncio.Lock:
        return self._locks.setdefault(account_id, asyncio.Lock())

    async def resolve(self, token: str | None) -> Tenant | None:
        account_id = self.accounts.account_for(token)
        if account_id is None:
            return None
        await self.sweep()
        return await self.get(account_id)

    async def get(self, account_id: str) -> Tenant | None:
        """The account's running tenant, started if needed. None if its session is gone."""
        async with self._lock(account_id):
            tenant = self.live.get(account_id)
            if tenant is None:
                tenant = await self._start(account_id)
                if tenant is None:
                    return None
            self._last[account_id] = self._clock()
            return tenant

    async def _start(self, account_id: str) -> Tenant | None:
        session = self.accounts.load_session(account_id) if self.accounts.exists(account_id) else None
        if session is None:
            self.accounts.delete(account_id)
            return None
        tg = self._make(account_id, session)
        try:
            await tg.start()
        except SessionInvalid:  # ended from Telegram's side (Settings > Devices): sign in again
            log.info("an account's session was revoked; deleted it")
            self.accounts.delete(account_id)
            return None
        except Exception as exc:
            log.warning("account start failed: %s", type(exc).__name__)
            with contextlib.suppress(Exception):
                await tg.stop()
            raise TenantUnavailable() from None
        hub = Hub(tg, self.accounts.store(account_id), None)  # transcribe None: no dictation here
        tg.on_change(hub.broadcast)  # this account's updates reach this account's sockets only
        tenant = Tenant(hub, account_id)
        self.live[account_id] = tenant
        log.info("account started (%d running)", len(self.live))
        return tenant

    def released(self, tenant: Tenant) -> None:
        self._last[tenant.account_id] = self._clock()

    async def _stop_locked(self, account_id: str, close_code: int | None) -> None:
        tenant = self.live.pop(account_id, None)
        self._last.pop(account_id, None)
        if tenant is None:
            return
        if close_code is not None:
            for ws in list(tenant.hub.sockets):
                with contextlib.suppress(Exception):
                    await ws.close(code=close_code)
            tenant.hub.sockets.clear()
        with contextlib.suppress(Exception):
            await tenant.tg.stop()
        tenant.store.close()

    async def sweep(self) -> None:
        """Stops tenants with no open sockets and no request for IDLE_S."""
        for account_id in list(self.live):
            async with self._lock(account_id):
                tenant = self.live.get(account_id)
                idle = self._clock() - self._last.get(account_id, self._clock())
                if tenant is not None and not tenant.hub.sockets and idle >= self.idle_s:
                    await self._stop_locked(account_id, None)
                    log.info("idle account stopped (%d running)", len(self.live))

    async def replace_session(self, account_id: str, session: str) -> None:
        """Signed in again: stop the tenant on the old session (its sockets reconnect to the new one)."""
        async with self._lock(account_id):
            await self._stop_locked(account_id, 1012)
            self.accounts.save_session(account_id, session)

    async def forget(self, account_id: str) -> None:
        """Logout: close this account's sockets, stop it and delete everything it had."""
        async with self._lock(account_id):
            tenant = self.live.get(account_id)
            if tenant is not None:
                await close_sockets(tenant.hub)
            await self._stop_locked(account_id, None)
            self.accounts.delete(account_id)
        self._locks.pop(account_id, None)

    async def stop_all(self) -> None:
        for account_id in list(self.live):
            async with self._lock(account_id):
                await self._stop_locked(account_id, None)


class StartBody(BaseModel):
    phone: str


class CodeBody(BaseModel):
    loginId: str
    code: str


class PasswordBody(BaseModel):
    loginId: str
    password: str


def client_ip(request: Request) -> str:
    """nginx on the same machine appends the real client to X-Forwarded-For; only then is it
    trusted, and only its last entry (anything before it is whatever the client sent)."""
    peer = request.client.host if request.client else ""
    if peer in ("127.0.0.1", "::1"):
        forwarded = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
        if forwarded:
            return forwarded
    return peer


async def _log_out_quietly(client) -> None:
    """Ends a session Telegram just created that TapBack won't keep, so none is left behind."""
    try:
        await client.log_out()
    except Exception as exc:
        log.warning("sign-in logout failed: %s", type(exc).__name__)
    with contextlib.suppress(Exception):
        await client.disconnect()


def create_hosted_app(accounts: Accounts, tenants: HostedTenants, signin: SignIn, max_accounts: int = 50) -> FastAPI:
    @contextlib.asynccontextmanager
    async def lifespan(_app: FastAPI):
        async def sweeper() -> None:
            while True:
                await asyncio.sleep(SWEEP_EVERY_S)
                try:
                    await tenants.sweep()
                    await signin.sweep()
                except Exception as exc:
                    log.warning("sweep failed: %s", type(exc).__name__)

        task = asyncio.create_task(sweeper())
        try:
            yield
        finally:
            task.cancel()
            await tenants.stop_all()
            await signin.close_all()

    app, device = base_app(tenants, "hosted", lifespan)
    app.state.tenants, app.state.signin = tenants, signin

    async def finish(done: SignedIn) -> dict:
        # No await between the cap check and create(), so two sign-ins can't both take the last place.
        account_id = accounts.find(done.user_id)
        if account_id is None and accounts.count() >= max_accounts:
            log.info("sign-in refused: account cap reached")
            await _log_out_quietly(done.client)
            raise HTTPException(status_code=403, detail=FULL)
        created = account_id is None
        if account_id is None:
            account_id = accounts.create(done.user_id)
        # Only one client may use a session at a time: the sign-in client goes before the tenant starts.
        with contextlib.suppress(Exception):
            await done.client.disconnect()
        try:
            if created:
                accounts.save_session(account_id, done.session)
            else:
                await tenants.replace_session(account_id, done.session)
        except Exception as exc:
            log.warning("saving a session failed: %s", type(exc).__name__)
            if created:
                accounts.delete(account_id)
            raise HTTPException(status_code=500, detail="Couldn't save the sign-in. Try again.")
        log.info("signed in: %s account", "new" if created else "existing")
        return {"token": accounts.issue_device(account_id)}

    def failed(exc: SignInError) -> HTTPException:
        return HTTPException(status_code=exc.status, detail=exc.human)

    @app.post("/signin/start")
    async def signin_start(body: StartBody, request: Request) -> dict:
        try:
            return {"loginId": await signin.start(body.phone, client_ip(request))}
        except SignInError as exc:
            raise failed(exc)

    @app.post("/signin/code")
    async def signin_code(body: CodeBody) -> dict:
        try:
            done = await signin.code(body.loginId, body.code)
        except SignInError as exc:
            raise failed(exc)
        return {"needPassword": True} if done is None else await finish(done)

    @app.post("/signin/password")
    async def signin_password(body: PasswordBody) -> dict:
        try:
            done = await signin.password(body.loginId, body.password)
        except SignInError as exc:
            raise failed(exc)
        return await finish(done)

    @app.post("/logout")
    async def logout(t: Tenant = Depends(device)) -> dict:
        """Log out & delete my data: ends this account's Telegram session and deletes everything
        TapBack kept for it. Other accounts, and the server, keep running."""
        try:
            telegram_ok = await t.tg.log_out()
        except Exception as exc:
            log.warning("telegram logout failed: %s", type(exc).__name__)
            telegram_ok = False
        await tenants.forget(t.account_id)
        log.info("account deleted (telegram logout %s)", "ok" if telegram_ok else "FAILED")
        if not telegram_ok:
            raise HTTPException(status_code=502, detail=LOGOUT_UNCONFIRMED)
        return {"ok": True}

    return app
