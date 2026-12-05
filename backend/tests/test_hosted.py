"""Hosted mode: many accounts on one server. Fakes only; no real Telegram, no real secrets."""

import asyncio
import logging
import os
import stat
from types import SimpleNamespace

import pytest
from cryptography.exceptions import InvalidTag
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from telethon import errors

from tapback import session_store
from tapback.accounts import Accounts
from tapback.hosted import HostedTenants, create_hosted_app
from tapback.signin import PENDING_TTL_S, SignIn
from tapback.tg import SessionInvalid

MASTER = bytes(range(32))
PHONE, CODE, PASSWORD = "+447700900123", "24680", "correct horse battery"


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


class FakeTG:
    """One account's Telegram, with chats of its own."""

    def __init__(self, chats):
        self.chat_rows = chats
        self.calls = []
        self.started = self.stopped = False
        self.callback = None
        self.start_error = None

    async def start(self):
        if self.start_error:
            raise self.start_error
        self.started = True

    async def stop(self):
        self.stopped = True

    def on_change(self, cb):
        self.callback = cb

    async def chats(self, picked, prefs=None):
        self.calls.append("chats")
        return [dict(c, picked=c["id"] in picked, unread=1) for c in self.chat_rows]

    async def chat_kind(self, chat_id):
        return "user"

    async def card(self, chat_id):
        return {"type": "card", "chat": {"id": chat_id}, "msgs": [], "suggestions": [], "later": False}

    async def log_out(self):
        self.calls.append("logout")
        return True


A_CHATS = [{"id": "1", "title": "Alice's boss", "kind": "user"}]
B_CHATS = [{"id": "2", "title": "Bob's family", "kind": "group"}]


class World:
    """Fake Telethon for sign-in: one Telegram user per phone number."""

    def __init__(self):
        self.users = {PHONE: 111}
        self.passwords = {}
        self.send_error = None
        self.clients = []


class FakeClient:
    def __init__(self, world):
        self.world, self.phone = world, None
        self.connected = self.logged_out = False
        world.clients.append(self)
        n = len(world.clients)  # each sign-in makes a new session
        self.session = SimpleNamespace(save=lambda: f"session-{self.world.users[self.phone]}-{n}")

    async def connect(self):
        self.connected = True

    async def disconnect(self):
        self.connected = False

    async def send_code_request(self, phone):
        if self.world.send_error:
            raise self.world.send_error
        self.phone = phone
        return SimpleNamespace(phone_code_hash="hash")

    async def sign_in(self, phone=None, code=None, *, password=None, phone_code_hash=None):
        if code is not None:
            assert phone == self.phone and phone_code_hash == "hash"
            if code != CODE:
                raise errors.PhoneCodeInvalidError(request=None)
            if self.phone in self.world.passwords:
                raise errors.SessionPasswordNeededError(request=None)
        elif password != self.world.passwords.get(self.phone):
            raise errors.PasswordHashInvalidError(request=None)
        return SimpleNamespace(id=self.world.users[self.phone])

    async def log_out(self):
        self.logged_out = True
        return True


@pytest.fixture
def hosted(tmp_path):
    clock = Clock()
    accounts = Accounts(tmp_path / "data", MASTER)
    tgs = {}  # session string -> FakeTG (a tenant's client)

    def make(account_id, session):
        tg = FakeTG(A_CHATS if session.endswith("a") else B_CHATS)
        tgs[session] = tg
        return tg

    world = World()
    tenants = HostedTenants(accounts, make, clock=clock)
    signin = SignIn(1, "hash", client_factory=lambda: FakeClient(world), clock=clock)
    app = create_hosted_app(accounts, tenants, signin, max_accounts=3)

    def account(uid, session):
        aid = accounts.create(uid)
        accounts.save_session(aid, session)
        return aid, accounts.issue_device(aid)

    a_id, a_tok = account(1, "session-a")
    b_id, b_tok = account(2, "session-b")
    return SimpleNamespace(
        client=TestClient(app), app=app, accounts=accounts, tenants=tenants, signin=signin, tgs=tgs, world=world,
        clock=clock, a=(a_id, a_tok), b=(b_id, b_tok), tmp=tmp_path,
        h=lambda tok: {"Authorization": f"Bearer {tok}"},
    )


def _ws(client, token):
    ws = client.websocket_connect("/ws").__enter__()
    ws.send_json({"type": "hello", "token": token})
    inbox = ws.receive_json()
    assert inbox["type"] == "inbox"
    return ws, inbox


# --- accounts and session encryption ------------------------------------------------

def test_sessions_are_encrypted_per_account_with_private_files(hosted):
    acc, (a_id, _), (b_id, _) = hosted.accounts, hosted.a, hosted.b
    assert acc.load_session(a_id) == "session-a" and acc.load_session(b_id) == "session-b"
    a_file = acc.dir(a_id) / "session.enc"
    assert b"session-a" not in a_file.read_bytes()
    with pytest.raises(InvalidTag):  # B's key can't open A's session
        session_store.decrypt_from(a_file, session_store.derive_key(MASTER, b_id))
    assert session_store.derive_key(MASTER, a_id) != session_store.derive_key(MASTER, b_id)
    assert stat.S_IMODE(os.stat(a_file).st_mode) == 0o600
    assert stat.S_IMODE(os.stat(acc.dir(a_id)).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(acc.data_dir).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(acc.data_dir / "accounts.sqlite").st_mode) == 0o600


def test_telegram_user_ids_are_stored_keyed_not_plain(hosted):
    acc = hosted.accounts
    aid = acc.create(987654321)
    assert acc.find(987654321) == aid and acc.find(987654322) is None
    assert b"987654321" not in (acc.data_dir / "accounts.sqlite").read_bytes()
    assert Accounts(hosted.tmp / "other", bytes(32)).find(987654321) is None  # another master key


def test_tokens_map_to_their_own_account(hosted):
    assert hosted.accounts.account_for(hosted.a[1]) == hosted.a[0]
    assert hosted.accounts.account_for(hosted.b[1]) == hosted.b[0]
    assert hosted.accounts.account_for("nope") is None and hosted.accounts.account_for(None) is None


# --- isolation over HTTP and WebSocket ---------------------------------------------------

def test_healthz_says_hosted_and_pair_is_gone(hosted):
    assert hosted.client.get("/healthz").json()["mode"] == "hosted"
    assert hosted.client.post("/pair", json={"code": "123456"}).status_code == 404


def test_http_endpoints_only_see_their_own_account(hosted):
    c, h = hosted.client, hosted.h
    a, b = h(hosted.a[1]), h(hosted.b[1])
    assert [x["id"] for x in c.get("/chats", headers=a).json()["chats"]] == ["1"]
    assert [x["id"] for x in c.get("/chats", headers=b).json()["chats"]] == ["2"]
    assert c.put("/settings", headers=a, json={"vip": ["dana"]}).json()["vip"] == ["dana"]
    assert c.get("/settings", headers=b).json()["vip"] == []
    assert c.put("/picked", headers=a, json={"chatIds": ["1", "2"]}).json()["picked"] == 1  # B's chat isn't A's
    assert c.put("/picked", headers=b, json={"chatIds": ["2"]}).json()["picked"] == 1
    store_a = hosted.tenants.live[hosted.a[0]].store
    store_b = hosted.tenants.live[hosted.b[0]].store
    assert store_a.picked() == ["1"] and store_b.picked() == ["2"]
    assert c.get("/chats").status_code == 401 and c.get("/chats", headers=h("nope")).status_code == 401


def test_websocket_hello_and_broadcast_stay_in_their_account(hosted):
    c, h = hosted.client, hosted.h
    c.put("/picked", headers=h(hosted.a[1]), json={"chatIds": ["1"]})
    c.put("/picked", headers=h(hosted.b[1]), json={"chatIds": ["2"]})
    ws_a, inbox_a = _ws(c, hosted.a[1])
    ws_b, inbox_b = _ws(c, hosted.b[1])
    assert [x["id"] for x in inbox_a["chats"]] == ["1"] and [x["id"] for x in inbox_b["chats"]] == ["2"]
    tg_a, tg_b = hosted.tgs["session-a"], hosted.tgs["session-b"]
    b_calls = len(tg_b.calls)
    c.put("/settings", headers=h(hosted.a[1]), json={"vip": ["dana"]})  # broadcasts to A
    assert [x["id"] for x in ws_a.receive_json()["chats"]] == ["1"]
    asyncio.run(tg_a.callback())  # a Telegram update on A's account
    assert [x["id"] for x in ws_a.receive_json()["chats"]] == ["1"]
    assert len(tg_b.calls) == b_calls  # B's inbox was never built: nothing went to B
    live = hosted.tenants.live
    assert not (live[hosted.a[0]].hub.sockets & live[hosted.b[0]].hub.sockets)
    ws_b.send_json({"type": "open_inbox"})
    assert [x["id"] for x in ws_b.receive_json()["chats"]] == ["2"]
    ws_a.close()
    ws_b.close()


def test_websocket_rejects_unknown_token(hosted):
    with hosted.client.websocket_connect("/ws") as ws:
        ws.send_json({"type": "hello", "token": "nope"})
        assert ws.receive_json()["code"] == "unpaired"
        with pytest.raises(WebSocketDisconnect):
            ws.receive_json()


def test_dictation_is_off(hosted):
    ws, _ = _ws(hosted.client, hosted.a[1])
    ws.send_json({"type": "audio_begin", "id": "d1"})
    err = ws.receive_json()
    assert err["code"] == "no_dictation" and err["for"] == "audio_begin"
    ws.send_bytes(b"\0" * 3200)
    ws.send_bytes(b"\0" * 3200)
    assert ws.receive_json()["for"] == "audio_frame"
    ws.send_json({"type": "audio_end"})
    assert ws.receive_json()["for"] == "audio_end"  # only one audio_frame error came before it
    ws.close()


def test_logout_deletes_only_that_account(hosted):
    c, h = hosted.client, hosted.h
    a_id, a_tok = hosted.a
    b_id, b_tok = hosted.b
    ws_a, _ = _ws(c, a_tok)
    ws_b, _ = _ws(c, b_tok)
    a_dir = hosted.accounts.dir(a_id)
    assert c.post("/logout", headers=h(a_tok)).json() == {"ok": True}
    assert "logout" in hosted.tgs["session-a"].calls and "logout" not in hosted.tgs["session-b"].calls
    assert not a_dir.exists() and hosted.accounts.dir(b_id).exists()
    assert not hosted.accounts.exists(a_id) and hosted.accounts.account_for(a_tok) is None
    with pytest.raises(WebSocketDisconnect) as closed:
        ws_a.receive_json()
    assert closed.value.code == 4401
    assert c.get("/chats", headers=h(a_tok)).status_code == 401
    ws_b.send_json({"type": "open_inbox"})  # B's socket and the server keep running
    assert ws_b.receive_json()["type"] == "inbox"
    assert c.get("/chats", headers=h(b_tok)).status_code == 200
    ws_b.close()
    # A restarted server over the same data dir still knows B, and not A.
    again = HostedTenants(Accounts(hosted.tmp / "data", MASTER), lambda aid, s: FakeTG(B_CHATS))
    client2 = TestClient(create_hosted_app(again.accounts, again, SignIn(1, "x")))
    assert client2.get("/chats", headers=h(b_tok)).status_code == 200
    assert client2.get("/chats", headers=h(a_tok)).status_code == 401


# --- tenant lifecycle ---------------------------------------------------------------------

def test_tenants_start_lazily_and_stop_when_idle(hosted):
    c, h = hosted.client, hosted.h
    assert hosted.tenants.live == {}
    c.get("/settings", headers=h(hosted.a[1]))
    assert set(hosted.tenants.live) == {hosted.a[0]}
    tg_a = hosted.tgs["session-a"]
    assert tg_a.started and tg_a.callback is not None
    ws_b, _ = _ws(c, hosted.b[1])
    hosted.clock.t += 901
    asyncio.run(hosted.tenants.sweep())
    assert tg_a.stopped and hosted.a[0] not in hosted.tenants.live
    assert hosted.b[0] in hosted.tenants.live  # an open socket keeps it running
    ws_b.close()


def test_revoked_session_signs_the_account_out(hosted):
    c, h = hosted.client, hosted.h
    original = hosted.tenants._make

    def revoked(aid, session):
        tg = original(aid, session)
        tg.start_error = SessionInvalid("revoked")
        return tg

    hosted.tenants._make = revoked
    assert c.get("/chats", headers=h(hosted.a[1])).status_code == 401
    assert not hosted.accounts.exists(hosted.a[0])


def test_telegram_unreachable_is_503_not_signed_out(hosted):
    original = hosted.tenants._make

    def offline(aid, session):
        tg = original(aid, session)
        tg.start_error = OSError("down")
        return tg

    hosted.tenants._make = offline
    assert hosted.client.get("/chats", headers=hosted.h(hosted.a[1])).status_code == 503
    assert hosted.accounts.exists(hosted.a[0])


# --- sign-in --------------------------------------------------------------------------

def test_signin_with_code(hosted):
    c = hosted.client
    login = c.post("/signin/start", json={"phone": "+44 7700 900123"}).json()["loginId"]
    assert c.post("/signin/code", json={"loginId": login, "code": "11111"}).status_code == 400  # wrong, retry allowed
    token = c.post("/signin/code", json={"loginId": login, "code": CODE}).json()["token"]
    aid = hosted.accounts.account_for(token)
    assert hosted.accounts.load_session(aid) == "session-111-1"
    assert not hosted.world.clients[0].connected  # one client per session: the sign-in one is gone
    assert c.get("/settings", headers=hosted.h(token)).status_code == 200
    assert c.post("/signin/code", json={"loginId": login, "code": CODE}).status_code == 410  # single use


def test_signin_with_two_step_password(hosted):
    c = hosted.client
    hosted.world.passwords[PHONE] = PASSWORD
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    assert c.post("/signin/password", json={"loginId": login, "password": PASSWORD}).status_code == 409  # code first
    assert c.post("/signin/code", json={"loginId": login, "code": CODE}).json() == {"needPassword": True}
    bad = c.post("/signin/password", json={"loginId": login, "password": "wrong"})
    assert bad.status_code == 400 and bad.json()["detail"] == "Wrong password. Try again."
    token = c.post("/signin/password", json={"loginId": login, "password": PASSWORD}).json()["token"]
    assert hosted.accounts.account_for(token) is not None


def test_expired_login_is_gone_and_its_client_disconnected(hosted):
    c = hosted.client
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    hosted.clock.t += PENDING_TTL_S + 1
    r = c.post("/signin/code", json={"loginId": login, "code": CODE})
    assert r.status_code == 410 and "expired" in r.json()["detail"]
    assert not hosted.world.clients[0].connected
    assert c.post("/signin/code", json={"loginId": "made-up", "code": CODE}).status_code == 410


def test_signing_in_again_reuses_the_account_and_replaces_its_session(hosted):
    c = hosted.client
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    first = c.post("/signin/code", json={"loginId": login, "code": CODE}).json()["token"]
    aid = hosted.accounts.account_for(first)
    c.get("/chats", headers=hosted.h(first))
    old_tg = hosted.tenants.live[aid].tg
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    second = c.post("/signin/code", json={"loginId": login, "code": CODE}).json()["token"]
    assert hosted.accounts.account_for(second) == aid and hosted.accounts.count() == 3
    assert hosted.accounts.load_session(aid) == "session-111-2"
    assert old_tg.stopped and aid not in hosted.tenants.live  # restarts on the new session
    assert c.get("/chats", headers=hosted.h(first)).status_code == 200  # same user: earlier devices still work


def test_telegram_errors_become_short_messages(hosted):
    c = hosted.client
    assert c.post("/signin/start", json={"phone": "call me"}).status_code == 400
    hosted.world.send_error = errors.PhoneNumberInvalidError(request=None)
    r = c.post("/signin/start", json={"phone": "+999123456789"})
    assert r.status_code == 400 and "international format" in r.json()["detail"]
    hosted.world.send_error = errors.FloodWaitError(request=None, capture=125)
    r = c.post("/signin/start", json={"phone": PHONE})
    assert r.status_code == 429 and "3 min" in r.json()["detail"]
    assert all(not cl.connected for cl in hosted.world.clients)


def test_wrong_codes_end_the_login_after_five(hosted):
    c = hosted.client
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    codes = [c.post("/signin/code", json={"loginId": login, "code": "11111"}).status_code for _ in range(5)]
    assert codes == [400, 400, 400, 400, 429]
    assert c.post("/signin/code", json={"loginId": login, "code": CODE}).status_code == 410


def test_starts_are_limited_per_ip_and_x_forwarded_for_only_from_nginx(hosted):
    c = hosted.client  # direct peer "testclient": X-Forwarded-For is ignored
    for i in range(5):
        assert c.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": f"10.0.0.{i}"}).status_code == 200
    r = c.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "10.0.0.99"})
    assert r.status_code == 429 and "hour" in r.json()["detail"]
    nginx = TestClient(hosted.app, client=("127.0.0.1", 50000))
    assert nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "1.2.3.4"}).status_code == 200
    for _ in range(4):  # a spoofed first entry doesn't make a new client: nginx's last entry counts
        nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "6.6.6.6, 1.2.3.4"})
    assert nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "1.2.3.4"}).status_code == 429
    assert nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "5.6.7.8"}).status_code == 200
    hosted.clock.t += 3601
    assert c.post("/signin/start", json={"phone": PHONE}).status_code == 200  # an hour later


def test_starts_are_limited_per_day_for_the_whole_server(hosted):
    nginx = TestClient(hosted.app, client=("127.0.0.1", 50000))
    for i in range(50):
        assert nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": f"10.1.{i}.1"}).status_code == 200
    r = nginx.post("/signin/start", json={"phone": PHONE}, headers={"X-Forwarded-For": "10.2.0.1"})
    assert r.status_code == 429 and "today" in r.json()["detail"]


def test_account_cap_refuses_new_users_but_not_existing_ones(hosted):
    c = hosted.client
    hosted.accounts.create(3)  # 3 of 3
    hosted.world.users["+15550001111"] = 444
    login = c.post("/signin/start", json={"phone": "+15550001111"}).json()["loginId"]
    r = c.post("/signin/code", json={"loginId": login, "code": CODE})
    assert r.status_code == 403 and "full" in r.json()["detail"]
    assert hosted.world.clients[-1].logged_out  # the session Telegram just made isn't left behind
    assert hosted.accounts.count() == 3
    hosted.world.users[PHONE] = 1  # account A's Telegram user signs in again
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    token = c.post("/signin/code", json={"loginId": login, "code": CODE}).json()["token"]
    assert hosted.accounts.account_for(token) == hosted.a[0]


def test_phone_code_and_password_never_reach_the_logs(hosted, caplog):
    caplog.set_level(logging.DEBUG)
    c = hosted.client
    hosted.world.passwords[PHONE] = PASSWORD
    hosted.world.send_error = RuntimeError(f"cannot reach Telegram for {PHONE}")
    assert c.post("/signin/start", json={"phone": PHONE}).status_code == 503
    hosted.world.send_error = None
    login = c.post("/signin/start", json={"phone": PHONE}).json()["loginId"]
    c.post("/signin/code", json={"loginId": login, "code": "13579"})
    c.post("/signin/code", json={"loginId": login, "code": CODE})
    c.post("/signin/password", json={"loginId": login, "password": "wrong " + PASSWORD})
    token = c.post("/signin/password", json={"loginId": login, "password": PASSWORD}).json()["token"]
    assert token
    logged = caplog.text
    assert "sign-in" in logged  # something was logged
    for secret in (PHONE, PHONE[1:], "7700900123", CODE, "13579", PASSWORD, token, login):
        assert secret not in logged
