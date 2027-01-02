"""A small Python client for the support desk (standard library only).

    Visitor(server, desk, link_token)   a website visitor through a public link: start, send, ...
    Agent(server, desk, account=None)   an agent: inbox, reply, update, ...

`server` is the devserver, or `meroctl proxy` on a cluster (which attests the node and seals every
request; an agent then needs no account here, the proxy holds the session). A visitor signs every
request itself (`Authorization: Bearer vis1...`), so it works through any proxy, or none.

From cluster version 1.0.3 a visitor also hears the events the desk addresses to it (`events`), takes part in
presence (`presence_publish`, `presence_stream`) and sends a file as one byte body
(`upload_body`); `send_file` falls back to pieces where the node refuses that, as an rc.47 node does
(https://calimero-network.github.io/core/protocol/organizations/#public-links). An agent who may
change the desk's access lists its public links (`public_links`) and changes what an existing one
takes (`set_link_bodies`; on a cluster that asks for a passkey, which `meroctl raw --dev-passkey`
gives: see scripts/cluster_visitors.py).
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ed25519  # noqa: E402


class DeskError(Exception):
    def __init__(self, status: int, body: dict | None):
        self.status = status
        self.code = (body or {}).get("details", {}).get("code") or (body or {}).get("error") or str(status)
        super().__init__(f"{status} {self.code}: {(body or {}).get('message', '')}")


def _post(url: str, body: dict | None, auth: str | None, method: str = "POST") -> dict:
    """POSTs `body` as JSON (or `method`; GETs when it is None) and answers the JSON reply."""
    if body is None:
        req = urllib.request.Request(url, method="GET")
    else:
        req = urllib.request.Request(url, data=json.dumps(body).encode(), method=method, headers={"Content-Type": "application/json"})
    if auth:
        req.add_header("Authorization", auth)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            raise DeskError(e.code, json.loads(e.read())) from None
        except ValueError:
            raise DeskError(e.code, None) from None


# Arguments a caller may leave out here; the desk itself takes every argument.
DEFAULTS = {"start": {"attachments": []}, "send": {"attachments": []}, "reply": {"attachments": []}}


def inline_file(name: str, data: bytes, mime: str = "application/octet-stream") -> dict:
    """A file a visitor attaches (inline, base64; 256 KiB in all per message)."""
    import base64

    return {"name": name, "mime": mime, "data": base64.b64encode(data).decode()}


class _Client:
    def __init__(self, server: str, desk: str):
        self.server = server.rstrip("/")
        self.desk = desk
        self.base = f"{self.server}/apps/{desk}"

    def auth(self) -> str | None:
        return None

    def call(self, method: str, **args):
        args = {**DEFAULTS.get(method, {}), **args}
        return _post(f"{self.base}/intents", {"method": method, "args": args}, self.auth())["result"]

    def view(self, method: str, **args):
        return _post(f"{self.base}/views", {"method": method, "args": args}, self.auth())["result"]

    def _stream(self, route: str, timeout: float):
        """A server-sent stream of the instance (`events`, `presence/stream`) as `(event, data)`
        pairs, until it ends or `timeout` seconds pass without a byte."""
        req = urllib.request.Request(f"{self.base}/{route}", headers={"Accept": "text/event-stream"})
        if self.auth():
            req.add_header("Authorization", self.auth())
        try:
            r = urllib.request.urlopen(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            try:
                raise DeskError(e.code, json.loads(e.read())) from None
            except ValueError:
                raise DeskError(e.code, None) from None
        with r:
            kind, data = "", ""
            try:
                for raw in r:
                    line = raw.decode().rstrip("\r\n")
                    if line.startswith("event:"):
                        kind = line[6:].strip()
                    elif line.startswith("data:"):
                        data += line[5:].strip()
                    elif not line and (kind or data):
                        try:
                            yield kind, json.loads(data)
                        except ValueError:
                            yield kind, data
                        kind, data = "", ""
            except TimeoutError:
                return

    def events(self, timeout: float = 10):
        """The instance's events this caller hears, as `(name, data)`: for a visitor, those the desk
        addresses to its key (cluster version 1.0.3 and a release that declares `visitors.events`)."""
        for kind, frame in self._stream("events", timeout):
            d = frame if isinstance(frame, dict) else {}
            yield d.get("event") or d.get("name") or kind, d.get("data", d.get("payload", d))

    def presence_stream(self, timeout: float = 10):
        """Presence as `(kind, data)`: a `snapshot` (a list), then a `presence` per change."""
        yield from self._stream("presence/stream", timeout)

    def presence_publish(self, state, seq: int | None = None, to: list[str] | None = None):
        """Publishes this caller's presence (any JSON; None leaves). `to`, from a member: the
        visitor keys the entry is addressed to (cluster version 1.0.3)."""
        body = {"seq": seq or time.time_ns() // 1000, "state": None if state is None else json.dumps(state).encode().hex()}
        if to:
            body["to"] = to
        return _post(f"{self.base}/presence", body, self.auth())

    def _body_call(self, method: str, args: dict, data: bytes, mime: str):
        """A call with `data` as its byte body (`POST /apps/{app}/methods/{method}`, the args as
        base64url JSON in `x-calimero-args`)."""
        header = base64.urlsafe_b64encode(json.dumps(args).encode()).decode().rstrip("=")
        req = urllib.request.Request(f"{self.base}/methods/{method}", data=data, method="POST",
                                     headers={"Content-Type": mime, "x-calimero-args": header})
        if self.auth():
            req.add_header("Authorization", self.auth())
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                out = json.loads(r.read())
        except urllib.error.HTTPError as e:
            try:
                raise DeskError(e.code, json.loads(e.read() or b"{}")) from None
            except ValueError:
                raise DeskError(e.code, None) from None
        return out.get("result", out)

    def file(self, method: str, **args) -> bytes:
        """The bytes a view answers as a stream (an attachment), checked (see `_unframe`)."""
        req = urllib.request.Request(f"{self.base}/views", data=json.dumps({"method": method, "args": args}).encode(),
                                     method="POST", headers={"Content-Type": "application/json"})
        if self.auth():
            req.add_header("Authorization", self.auth())
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return _unframe(r.headers.get("Content-Type", ""), r.read())
        except urllib.error.HTTPError as e:
            try:
                raise DeskError(e.code, json.loads(e.read())) from None
            except ValueError:
                raise DeskError(e.code, None) from None


class Agent(_Client):
    def __init__(self, server: str, desk: str, account: str | None = None):
        super().__init__(server, desk)
        self.account = account

    def auth(self):
        return f"Bearer {self.account}" if self.account else None

    def upload(self, data: bytes, mime: str = "application/octet-stream", name: str = "file") -> str:
        """Uploads a file for a reply: the byte body of `uploadFile` (`POST /apps/{app}/methods/
        uploadFile`, the args as base64url JSON in `x-calimero-args`). Answers its id."""
        return self._body_call("uploadFile", {"name": name, "mime": mime}, data, mime)["blob"]

    def public_links(self) -> list[dict]:
        """The desk's public links (`GET /apps/{app}/public-links`'s `items`: key, label,
        `maxBodyBytes`, ...; never a token), for whoever may change its access."""
        return _post(f"{self.base}/public-links", None, self.auth()).get("items", [])

    def create_link(self, **terms) -> str:
        """A new public link with `terms` (`label`, `ratePerMinute`, `maxBodyBytes`); answers its token."""
        return _post(f"{self.base}/public-links", terms, self.auth())["token"]

    def set_link_bodies(self, link: str, max_body_bytes: int) -> dict:
        """Sets the largest byte body a visitor may send through existing link `link` (its key):
        `POST /apps/{app}/public-links/{link}` (cluster version 1.0.3; `409 FEATURE_NOT_ACTIVE` below it)."""
        return _post(f"{self.base}/public-links/{link}", {"maxBodyBytes": max_body_bytes}, self.auth())

    def embed_sites(self) -> dict:
        """The websites that show the widget from the desk's package, and the organization's
        switch: `GET /apps/{app}/embed-sites` answers `{sites, allowEmbedding}`."""
        return _post(f"{self.base}/embed-sites", None, self.auth())

    def set_embed_sites(self, sites: list[str]) -> dict:
        """Replaces that list: `PUT /apps/{app}/embed-sites {sites}` (cluster version 1.0.13;
        `409 FEATURE_NOT_ACTIVE` below it). A node asks for the manager's passkey (`412`) first."""
        return _post(f"{self.base}/embed-sites", {"sites": sites}, self.auth(), method="PUT")


class Visitor(_Client):
    """A visitor with its own Ed25519 key (random unless a 32-byte `seed` is given)."""

    def __init__(self, server: str, desk: str, token: str, seed: bytes | None = None):
        super().__init__(server, desk)
        self.token = token
        self.seed = seed or os.urandom(32)
        self.key = ed25519.public_key(self.seed).hex()
        self.link = ed25519.public_key(hashlib.sha256(b"calimero.public-link.v1\0" + token.encode()).digest()).hex()

    def upload_body(self, conv: str, name: str, data: bytes, mime: str = "application/octet-stream") -> str:
        """Sends a file (up to 10 MiB) as one byte body (`uploadBody`, cluster version 1.0.3, through a link
        whose owner set `maxBodyBytes`). Answers the upload `send` names."""
        return self._body_call("uploadBody", {"id": conv, "name": name, "mime": mime}, data, mime)["upload"]

    def upload_pieces(self, conv: str, name: str, data: bytes, mime: str = "application/octet-stream") -> str:
        """Sends a file (up to 10 MiB) in pieces: `beginUpload`, one `uploadPart` per piece.
        Answers the upload `send` names."""
        up = self.call("beginUpload", id=conv, name=name, mime=mime, size=str(len(data)))
        step = int(up["partBytes"])
        for k in range(int(up["parts"])):
            self.call("uploadPart", upload=up["upload"], k=str(k), data=base64.b64encode(data[k * step:(k + 1) * step]).decode())
        return up["upload"]

    def send_file(self, conv: str, name: str, data: bytes, mime: str = "application/octet-stream", body: str = "",
                  pieces: bool = False) -> str:
        """Sends a large file (up to 10 MiB) to conversation `conv`, as the widget does: as one
        byte body where the node takes it, else (or with `pieces`) in pieces; then `send` names
        the upload. Answers the message's number; `self.sent_as` says which way it went."""
        up = None
        if not pieces:
            try:
                up, self.sent_as = self.upload_body(conv, name, data, mime), "body"
            except DeskError as e:
                if not body_refused(e):
                    raise
        if up is None:
            up, self.sent_as = self.upload_pieces(conv, name, data, mime), "pieces"
        return self.call("send", id=conv, body=body, attachments=[], uploads=[up])

    def auth(self):
        at = str(int(time.time()))
        msg = b"calimero.visitor.v1\0" + self.link.encode() + b"\0" + self.key.encode() + b"\0" + at.encode()
        return f"Bearer vis1.{self.token}.{self.key}.{at}.{ed25519.sign(self.seed, msg).hex()}"


def body_refused(e: DeskError) -> bool:
    """Whether the node refused a visitor's byte body for want of the feature (a cluster below
    1.0.3, a release or link that takes none, an earlier desk) or over the link's limit: the
    file then goes in pieces."""
    return e.code in ("FEATURE_NOT_ACTIVE", "VISITOR_ONLY", "FORBIDDEN", "NO_BODY_EXPECTED", "UnknownMethod") or e.status in (404, 413)


STREAM_TYPE = "application/vnd.calimero.stream"


def _unframe(content_type: str, body: bytes) -> bytes:
    """A streamed view's bytes. A node answers `application/vnd.calimero.stream`: a 4-byte
    big-endian length, that many bytes of JSON record ({size, pieces}), the bytes, then a 32-byte
    trailer, their SHA-256 (https://calimero-network.github.io/core/protocol/blobs/#byte-streams-of-views);
    `meroctl proxy` passes it on as it is. The devserver sends the bytes raw."""
    if not content_type.startswith(STREAM_TYPE):
        return body
    n = int.from_bytes(body[:4], "big")
    record = json.loads(body[4:4 + n])
    data, trailer = body[4 + n:-32], body[-32:]
    if len(data) != record["size"] or hashlib.sha256(data).digest() != trailer:
        raise DeskError(502, {"error": "STREAM_CORRUPT", "message": "the stream's length or trailer does not match"})
    return data


def sign_identity(secret: str, user_id: str, name: str, email: str, expires: int) -> str:
    """What the website's server computes: HMAC-SHA256(secret, the user's id, name and email and
    the expiry in Unix seconds, one per line), hex."""
    import hmac

    text = "\n".join([user_id, name, email, str(expires)])
    return hmac.new(secret.encode(), text.encode(), hashlib.sha256).hexdigest()


def signed_identity(secret: str, user_id: str, name: str, email: str, ttl: int = 600) -> dict:
    """What the website's server hands the page, and `identify` takes."""
    expires = int(time.time()) + ttl
    return {"userId": user_id, "name": name, "email": email, "expires": str(expires),
            "hash": sign_identity(secret, user_id, name, email, expires)}
