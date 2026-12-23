"""A small Python client for the support desk (standard library only).

    Visitor(server, desk, link_token)   a website visitor through a public link: start, send, ...
    Agent(server, desk, account=None)   an agent: inbox, reply, update, ...

`server` is the devserver, or `meroctl proxy` on a cluster (which attests the node and seals every
request; an agent then needs no account here, the proxy holds the session). A visitor signs every
request itself (`Authorization: Bearer vis1...`), so it works through any proxy, or none.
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


def _post(url: str, body: dict, auth: str | None) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST", headers={"Content-Type": "application/json"})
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
        args = base64.urlsafe_b64encode(json.dumps({"name": name, "mime": mime}).encode()).decode().rstrip("=")
        req = urllib.request.Request(f"{self.base}/methods/uploadFile", data=data, method="POST",
                                     headers={"Content-Type": mime, "x-calimero-args": args})
        if self.auth():
            req.add_header("Authorization", self.auth())
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                out = json.loads(r.read())
        except urllib.error.HTTPError as e:
            raise DeskError(e.code, json.loads(e.read() or b"{}")) from None
        return (out.get("result") or out)["blob"]


class Visitor(_Client):
    """A visitor with its own Ed25519 key (random unless a 32-byte `seed` is given)."""

    def __init__(self, server: str, desk: str, token: str, seed: bytes | None = None):
        super().__init__(server, desk)
        self.token = token
        self.seed = seed or os.urandom(32)
        self.key = ed25519.public_key(self.seed).hex()
        self.link = ed25519.public_key(hashlib.sha256(b"calimero.public-link.v1\0" + token.encode()).digest()).hex()

    def send_file(self, conv: str, name: str, data: bytes, mime: str = "application/octet-stream", body: str = "") -> str:
        """Sends a large file (up to 10 MiB) to conversation `conv` in pieces, as the widget does:
        `beginUpload`, one `uploadPart` per piece, then `send` naming the upload. Answers the
        message's number."""
        import base64

        up = self.call("beginUpload", id=conv, name=name, mime=mime, size=str(len(data)))
        step = int(up["partBytes"])
        for k in range(int(up["parts"])):
            self.call("uploadPart", upload=up["upload"], k=str(k), data=base64.b64encode(data[k * step:(k + 1) * step]).decode())
        return self.call("send", id=conv, body=body, attachments=[], uploads=[up["upload"]])

    def auth(self):
        at = str(int(time.time()))
        msg = b"calimero.visitor.v1\0" + self.link.encode() + b"\0" + self.key.encode() + b"\0" + at.encode()
        return f"Bearer vis1.{self.token}.{self.key}.{at}.{ed25519.sign(self.seed, msg).hex()}"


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


def sign_identity(secret: str, user_id: str) -> str:
    """What the website's server computes: HMAC-SHA256(secret, userId), hex."""
    import hmac

    return hmac.new(secret.encode(), user_id.encode(), hashlib.sha256).hexdigest()
