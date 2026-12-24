#!/usr/bin/env python3
"""The demo company website on its own origin, for a cluster (the devserver has its own):
serves demo-site/, /embed.json (where the widget comes from) and /api/identity, the site's
backend signing a signed-in user's id with the desk's identity secret.

    scripts/site_server.py PORT SUPPORT_ORIGIN APP_ID PUBLIC_LINK_TOKEN [SECRET]
"""
import hashlib
import hmac
import http.server
import json
import sys
import urllib.parse
from pathlib import Path

PORT, ORIGIN, APP, TOKEN = int(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
SECRET = sys.argv[5] if len(sys.argv) > 5 else "demo-identity-secret-0123456789"
ROOT = Path(__file__).resolve().parent.parent / "demo-site"


class Site(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def log_message(self, *a):
        pass

    def send_json(self, body):
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path == "/embed.json":
            return self.send_json({"server": ORIGIN, "desk": APP, "link": TOKEN})
        if url.path == "/api/identity":
            q = dict(urllib.parse.parse_qsl(url.query))
            user = q.get("user", "")
            mac = hmac.new(SECRET.encode(), user.encode(), hashlib.sha256).hexdigest()
            return self.send_json({"userId": user, "name": q.get("name", ""), "email": q.get("email", ""), "hash": mac})
        return super().do_GET()


http.server.ThreadingHTTPServer(("127.0.0.1", PORT), Site).serve_forever()
