"""Runs the backend: Telegram client + HTTP/WebSocket API in one asyncio loop.

`serve --hosted` (or TAPBACK_HOSTED=1) runs one server for many users instead: no terminal
login and no pairing code; each user signs in to Telegram from the phone screen.
"""

from __future__ import annotations

import argparse
import asyncio
import logging

import uvicorn

from . import config, session_store
from .app import TAGLINE, create_app
from .store import Store
from .tg import Telegram


def open_store(cfg: config.Config) -> Store:
    cfg.secrets_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    return Store(cfg.secrets_dir / "tapback.sqlite")


async def _serve(host: str, port: int) -> None:
    cfg = config.load()
    store = open_store(cfg)
    tg = Telegram(cfg)
    await tg.start()
    app = create_app(tg, store)
    tg.on_change(app.state.hub.broadcast)

    print(TAGLINE)
    print(f"Listening on http://{host}:{port}")
    print(f"Pairing code (valid 5 minutes): {store.new_pairing_code()}   New code: python -m tapback pair")
    server = uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="warning"))

    def shutdown() -> None:
        print("Logged out of Telegram and wiped the session. Run `python -m tapback login` to start again.")
        server.should_exit = True

    app.state.shutdown = shutdown
    try:
        await server.serve()
    finally:
        if tg.client.is_connected():
            await tg.stop()


async def _serve_hosted(cfg: config.Config, host: str, port: int) -> None:
    from .accounts import Accounts
    from .hosted import HostedTenants, create_hosted_app
    from .signin import SignIn

    assert cfg.data_dir is not None and cfg.master_key_file is not None
    new_key = not cfg.master_key_file.exists()
    accounts = Accounts(cfg.data_dir, session_store.master_key(cfg.master_key_file))
    tenants = HostedTenants(accounts, lambda account_id, session: Telegram(
        cfg, session=session, wipe=lambda: accounts.wipe_session(account_id)))
    app = create_hosted_app(accounts, tenants, SignIn(cfg.api_id, cfg.api_hash), cfg.max_accounts)

    print(TAGLINE)
    print(f"Hosted mode: {accounts.count()} of {cfg.max_accounts} accounts, data in {cfg.data_dir}")
    if new_key:
        print(f"Created the master key {cfg.master_key_file}. Back it up: without it no session can be read.")
    print(f"Listening on http://{host}:{port} (put TLS in front of it)")
    # proxy_headers off: the app trusts X-Forwarded-For itself, and only from 127.0.0.1 (hosted.client_ip).
    await uvicorn.Server(uvicorn.Config(app, host=host, port=port, log_level="warning", proxy_headers=False)).serve()


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m tapback serve")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--hosted", action="store_true", help="many users sign in from the phone (or TAPBACK_HOSTED=1)")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
    cfg = config.load()
    if args.hosted or cfg.hosted:
        logging.getLogger("telethon").setLevel(logging.WARNING)  # many clients: a line per connection otherwise
        asyncio.run(_serve_hosted(cfg, args.host, args.port))
    else:
        asyncio.run(_serve(args.host, args.port))


def pair_main() -> None:
    store = open_store(config.load())
    print(f"Pairing code (valid 5 minutes): {store.new_pairing_code()}")
