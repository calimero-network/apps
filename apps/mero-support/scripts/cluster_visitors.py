#!/usr/bin/env python3
"""What cluster version 1.0.3 gives the desk's customers, on a REAL cluster of core 1.0.0-rc.48 or later (after
scripts/cluster-up.sh): the events the desk addresses to a visitor, presence both ways, and a
file as one byte body; that a link without `maxBodyBytes` still takes files in pieces, and gains
uploads in place once its manager sets them (`POST /apps/{app}/public-links/{link}`, with ada's
development passkey through `meroctl raw`, as the links themselves are made).

    scripts/cluster_visitors.py APP_ID BODIES_TOKEN PLAIN_TOKEN

BODIES_TOKEN is a public link made with `maxBodyBytes` (10 MiB), PLAIN_TOKEN one made without
([cluster.md](../docs/cluster.md), "Visitors on cluster version 1.0.3"). Agents go through their own
`meroctl proxy` (bob :7972, cy :7973); visitors sign every request themselves.
"""
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "client"))
from mero_support import Agent, DeskError, Visitor  # noqa: E402

APP, BODIES, PLAIN = sys.argv[1], sys.argv[2], sys.argv[3]
bob, cy = (Agent(f"http://127.0.0.1:{p}", APP) for p in (7972, 7973))
VIA = "http://127.0.0.1:7973"
# ada, the desk's owner, as cluster-up.sh signed her up: her meroctl home and development passkey.
ADA = Path(os.environ.get("SUPPORT_CLUSTER", Path.home() / ".support-on-calimero-cluster")) / "ada"


def as_ada(method, path, body=None):
    """`meroctl raw` as ada, with her development passkey for a step-up; answers the JSON reply."""
    cmd = ["meroctl", "--home", str(ADA), "raw", method, path] + ([json.dumps(body)] if body is not None else [])
    cmd += ["--dev-passkey", str(ADA / "dev-passkey.json")]
    out = subprocess.run(cmd, check=True, capture_output=True, text=True).stdout
    return json.loads(out or "{}")


def check(cond, msg):
    if not cond:
        print(f"  \033[31mFAIL\033[0m {msg}")
        sys.exit(1)
    print(f"  \033[32mok\033[0m  {msg}")


def listen(gen):
    """Collects what a stream yields, in a thread, until the stream ends."""
    got, err = [], []

    def run():
        try:
            for item in gen:
                got.append(item)
        except Exception as e:  # noqa: BLE001
            err.append(e)

    threading.Thread(target=run, daemon=True).start()
    return got, err


def wait_for(pred, secs=10):
    end = time.time() + secs
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.2)
    return pred()


print(f"desk {APP}")
bob.call("setAvailable", available=True)
bob.call("setMyName", name="Bob Stone")
alice, eve = Visitor(VIA, APP, BODIES), Visitor(VIA, APP, BODIES)
cid = alice.call("start", kind="chat", subject="", body="My restore stopped at 80%", name="Alice", email="")
eve.call("start", kind="chat", subject="", body="Hi", name="Eve", email="")

# -- events: the desk addresses its changes to the customer's key
heard, errs = listen(alice.events(timeout=30))
eve_heard, _ = listen(eve.events(timeout=30))
time.sleep(1)
check(not errs, "a visitor opens the event stream (visitors.events, cluster version 1.0.3)")
mine = lambda: [d.get("what") for n, d in heard if n == "Customer" and str(d.get("id")) == str(cid)]  # noqa: E731
before = len(mine())  # the stream may replay the customer's own first message
bob.call("reply", id=cid, body="internal: check the logs", note=True, status=None)
bob.call("reply", id=cid, body="Looking at it now", note=False, status=None)
bob.call("update", id=cid, status="pending", priority=None, assignee=None)
check(wait_for(lambda: mine()[before:] == ["message", "status"]), f"the customer hears the reply and the status live, never the note: {mine()[before:]}")
check(not any(n == "Customer" and str(d.get("id")) == str(cid) for n, d in eve_heard), "another visitor hears nothing of it")

# -- presence: the customer is seen typing; the agent's reply-in-progress reaches that customer only
agents_see, _ = listen(bob.presence_stream(timeout=20))
alice_sees, aerr = listen(alice.presence_stream(timeout=20))
eve_sees, _ = listen(eve.presence_stream(timeout=20))
time.sleep(1)
check(not aerr, "a visitor opens the presence stream (visitors.presence)")
alice.presence_publish({"conv": cid, "typing": True})
entries = lambda got: [e for k, d in got for e in (d if isinstance(d, list) else [d]) if isinstance(e, dict)]  # noqa: E731
check(wait_for(lambda: any(e.get("account") == f"visitor:{alice.key}" and e.get("state") for e in entries(agents_see))),
      "agents see the customer's presence (visitor:<key>)")
try:
    bob.presence_publish({"conv": cid, "writing": "reply", "name": "Bob Stone"}, to=[alice.key])
    addressed = True
except DeskError as e:
    addressed = False
    print(f"      ({e})")
check(addressed, "an agent addresses their presence to the customer (to)")
check(wait_for(lambda: any(e.get("state") for e in entries(alice_sees))), "the customer sees it: the agent is typing")
check(not any(e.get("state") for e in entries(eve_sees)), "another visitor sees no one")
try:
    eve.presence_publish({"conv": cid, "typing": True}, to=[alice.key])
    visitor_addressed = True
except DeskError as e:
    visitor_addressed = e.status != 400
check(not visitor_addressed, "a visitor addresses no one (400)")

# -- a file as one byte body, through a link that takes them; in pieces through one that does not
big = bytes(range(256)) * 4096 * 3  # 3 MiB
seq = alice.send_file(cid, "trace.bin", big, "application/octet-stream", body="the trace")
check(alice.sent_as == "body", "a customer sends a 3 MiB file as one byte body (uploadBody, maxBodyBytes)")
check(bob.file("attachment", id=cid, seq=seq, n="1") == big, "the agent streams it back whole")
check(alice.file("myAttachment", id=cid, seq=seq, n="1") == big, "and so does the customer (bytes egress on)")
try:
    alice.upload_body(cid, "huge.bin", b"\0" * (10 * 1024 * 1024 + 1))
    over = None
except DeskError as e:
    over = e.status
check(over == 413, f"over the method's 10 MiB: 413 ({over})")
dana = Visitor(VIA, APP, PLAIN)
did = dana.call("start", kind="chat", subject="", body="hello", name="Dana", email="")
try:
    dana.upload_body(did, "a.bin", b"x" * 1000)
    plain = None
except DeskError as e:
    plain = f"{e.status} {e.code}"
check(plain == "403 FORBIDDEN", f"a link without maxBodyBytes takes no body ({plain})")
seq = dana.send_file(did, "trace.bin", big[: 1024 * 1024])
check(dana.sent_as == "pieces" and bob.file("attachment", id=did, seq=seq, n="1") == big[: 1024 * 1024],
      "so the file goes in pieces, as before")

# -- the same link gains uploads in place: the website keeps its embed code
listed = lambda: {lk["link"]: lk for lk in as_ada("get", f"/apps/{APP}/public-links")["items"]}  # noqa: E731
check(listed()[dana.link]["maxBodyBytes"] == 0, "the owner's list of links shows that one takes no bodies")
as_ada("post", f"/apps/{APP}/public-links/{dana.link}", {"maxBodyBytes": 10 * 1024 * 1024})
check(listed()[dana.link]["maxBodyBytes"] == 10 * 1024 * 1024, "the owner gives the existing link uploads (SetPublicLinkBodies, a passkey step-up)")
seq = dana.send_file(did, "trace.bin", big)
check(dana.sent_as == "body" and bob.file("attachment", id=did, seq=seq, n="1") == big,
      "now the 3 MiB file goes through the same link as one byte body")
print("\033[32mevery visitor check passed\033[0m")
