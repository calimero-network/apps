#!/usr/bin/env python3
"""End to end against a running devserver (or, with --cluster, against meroctl proxies):
customers through a public link, agents as members, privacy and identity verification, and what
cluster version 1.0.3 gives visitors as the devserver models it: the events addressed to them, presence both
ways, and byte bodies through a link that takes them, an existing link included.

    scripts/e2e.py [http://127.0.0.1:7878] [desk]           (a desk with no conversations yet)

Then the websites that show the widget from the desk's package (cluster version 1.0.13): the list
checked as a node checks it, the desk's well-known file, and the widget's frame on the desk's route
with `frame-ancestors` for those websites.

With VISITOR_FEATURES=0, against a devserver run with --no-visitor-features (a cluster below
1.0.3, so below 1.0.13 too), the last parts check that each of those is refused 409
FEATURE_NOT_ACTIVE instead.
"""
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "client"))
from mero_support import Agent, DeskError, Visitor, signed_identity  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import feature_checks  # noqa: E402

SERVER = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:7878"
DESK = sys.argv[2] if len(sys.argv) > 2 else "e2e"
SITE = __import__("os").environ.get("SITE", "http://127.0.0.1:8080")


def ok(msg):
    print(f"  \033[32mok\033[0m  {msg}")


def check(cond, msg):
    if not cond:
        print(f"  \033[31mFAIL\033[0m {msg}")
        sys.exit(1)
    ok(msg)


def refused(fn, code=None):
    try:
        fn()
    except DeskError as e:
        return code is None or e.code == code or str(e.status) == str(code)
    except urllib.error.HTTPError as e:
        return code is None or str(e.code) == str(code)
    return False


def post(path, body, account):
    req = urllib.request.Request(SERVER + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "Authorization": f"Bearer {account}"})
    return json.loads(urllib.request.urlopen(req).read())


print(f"desk {DESK} on {SERVER}")
ada, bob, cy = (Agent(SERVER, DESK, a) for a in ("ada", "bob", "cy"))
token = post(f"/apps/{DESK}/public-links", {}, "ada")["token"]
check(len(token) > 20, "an admin makes a public link for the website")
check(refused(lambda: post(f"/apps/{DESK}/public-links", {}, "bob")), "an agent who is not an admin cannot")

alice, eve = Visitor(SERVER, DESK, token), Visitor(SERVER, DESK, token)
info = alice.view("widgetInfo")
check(info["online"] is False and info["config"]["title"], "the widget loads its config; nobody is online yet")
bob.call("setAvailable", available=True)
check(alice.view("widgetInfo")["online"] is True, "an agent becomes available: the widget shows online")

cid = alice.call("start", kind="chat", subject="", body="My restore is stuck at 99%", name="Alice", email="alice@example.com")
inbox = bob.view("inbox", filter="open", cursor=None)
check(inbox["conversations"][0]["id"] == cid and inbox["conversations"][0]["assignee"] == "bob", "the chat reaches the inbox, assigned round robin to bob")
bob.call("reply", id=cid, body="Checking the server side now", note=False, status=None)
bob.call("reply", id=cid, body="Looks like a stuck lock; ask eng", note=True, status=None)
th = alice.view("myConversation", id=cid, after="0")
kinds = [m["kind"] for m in th["messages"]]
check(kinds == ["system", "customer", "agent"], "the customer sees the greeting, their message and the reply, never the internal note")
check(th["status"] == "pending" and th["agent"] == "bob", "a reply waits on the customer, and names the agent")
check(alice.view("myConversations")[0]["unread"] == "1", "the reply counts as unread")
alice.call("markRead", id=cid, seq=th["lastSeq"])
check(alice.view("myConversations")[0]["unread"] == "0", "marked read")
alice.call("send", id=cid, body="Thanks, still stuck")
check(bob.view("conversation", id=cid)["conversation"]["status"] == "open", "the customer's answer reopens it")

check(refused(lambda: eve.view("myConversation", id=cid, after="0"), "NoSuchConversation"), "another visitor cannot read it")
check(refused(lambda: eve.call("send", id=cid, body="hi"), "NoSuchConversation"), "nor write in it")
check(eve.view("myConversations") == [], "and sees no conversations of their own")
check(refused(lambda: eve.view("inbox", filter="all", cursor=None), 403), "a visitor cannot call agent methods (the node refuses)")
check(refused(lambda: Visitor(SERVER, DESK, "not-a-real-token-000000").view("widgetInfo"), 401), "a wrong public link is refused")

tid = eve.call("start", kind="ticket", subject="Refund request", body="Please refund my last month", name="Eve", email="eve@example.com")
check(refused(lambda: eve.call("rate", id=tid, rating="good", comment=""), "NotSolved"), "a ticket cannot be rated before it is solved")
cy.call("reply", id=tid, body="Refunded!", note=False, status="solved")
eve.call("rate", id=tid, rating="good", comment="Thanks")
check(cy.view("conversation", id=tid)["conversation"]["rating"] == "2", "solved, then rated good by the customer")

# Identity verification: the website's backend signs the user's details with the desk's secret.
ada.call("setIdentitySecret", secret="demo-identity-secret-0123456789")
jane = Visitor(SERVER, DESK, token)
check(refused(lambda: jane.call("identify", **signed_identity("wrong-secret-000000000", "user-7", "Jane", "jane@x.io")), "BadIdentity"), "an identity signed with another secret is refused")
try:
    signed = json.loads(urllib.request.urlopen(f"{SITE}/api/identity?user=user-7&name=Jane+Cooper&email=jane%40x.io").read())
    signed["expires"] = str(signed["expires"])  # a u64 argument, as the widget sends it
    via = "the demo website's backend"
except urllib.error.URLError:
    signed = signed_identity("demo-identity-secret-0123456789", "user-7", "Jane Cooper", "jane@x.io")
    via = "a local signature"
me = jane.call("identify", **signed)
check(me["verified"] is True and me["userId"] == "user-7", f"a signed identity ({via}) verifies the customer")
check(refused(lambda: jane.call("identify", **{**signed, "name": "Someone Else"}), "BadIdentity"), "the name is part of what is signed")
check(refused(lambda: jane.call("identify", **signed_identity("demo-identity-secret-0123456789", "user-7", "Jane Cooper", "jane@x.io", ttl=-60)), "IdentityExpired"), "a signature past its expiry is refused")
check(refused(lambda: jane.call("identify", **signed_identity("demo-identity-secret-0123456789", "user-8", "Joe", "joe@x.io")), "OtherUser"), "a visitor key stays one user's")
jid = jane.call("start", kind="chat", subject="", body="Hello", name="", email="")
check(bob.view("conversation", id=jid)["conversation"]["verified"] is True, "agents see the verified customer")
check(bob.call("deleteConversation", id=jid) == {"done": True}, "an agent deletes a conversation")
check(refused(lambda: bob.view("conversation", id=jid), "NoSuchConversation") and jane.view("myConversations") == [], "it is gone for the agents and the customer")
check("demo-identity-secret" not in json.dumps(ada.view("settings")), "the identity secret is never read back")

hits = bob.view("search", text="restore")
check(hits and hits[0]["conversation"]["id"] == cid, "search finds the conversation by its messages")
bob.call("setTags", id=cid, tags=["restore", "Bug"])
check(bob.view("tagged", tag="bug")[0]["id"] == cid, "tags")
s = bob.view("stats", days=7)
check(s["counts"]["solved"] == 1 and s["rated"] == 1 and s["ratedGood"] == 1, "reports count solved conversations and satisfaction")
check(refused(lambda: bob.call("setIdentitySecret", secret="x" * 20), "Forbidden"), "only admins set the identity secret")

feature_checks.run(ada, bob, lambda: Visitor(SERVER, DESK, token), check, refused)


# -- cluster version 1.0.3 for visitors, as the devserver models it (or refuses it, as below 1.0.3)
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


# -- the websites that show the widget from the desk's package (cluster version 1.0.13), as the
# devserver models them, or refuses them below it (--no-visitor-features implies that too)
def page(path):
    """GET `path` of the server: the answer's content security policy and its JSON, if any."""
    with urllib.request.urlopen(SERVER + path, timeout=30) as r:
        body = r.read()
        csp = r.headers.get("Content-Security-Policy") or ""
    try:
        return csp, json.loads(body)
    except ValueError:
        return csp, None


def ancestors(csp):
    return next((d.strip() for d in csp.split(";") if d.strip().startswith("frame-ancestors")), "")


site_origin = SITE.rstrip("/")
check(refused(lambda: bob.set_embed_sites(["https://shop.example.com"]), 403), "an agent who is not an admin cannot name the desk's websites")
if os.environ.get("VISITOR_FEATURES", "1") == "0":
    check(refused(lambda: ada.set_embed_sites([site_origin]), "FEATURE_NOT_ACTIVE"), "below 1.0.13 the desk's websites are refused (409)")
    check(ada.embed_sites() == {"sites": [], "allowEmbedding": True}, "and read back as none")
    check("embedSites" not in page(f"/app/{DESK}/.well-known/calimero.json")[1], "the desk's well-known file names no website")
    check(ancestors(page(f"/app/{DESK}/widget/frame.html")[0]) == "frame-ancestors 'self'", "no website frames the package's widget")
else:
    for bad, code in [("*", "BAD_EMBED_SITE"), ("http://shop.example.com", "BAD_EMBED_SITE"), ("https://shop.example.com:8443", "BAD_EMBED_SITE"),
                      ("https://shop.example.com/page", "BAD_EMBED_SITE")]:
        check(refused(lambda: ada.set_embed_sites([bad]), code), f"{bad} is refused ({code})")
    check(refused(lambda: ada.set_embed_sites([f"https://s{i}.example.com" for i in range(17)]), "TOO_MANY_EMBED_SITES"), "at most 16 websites")
    check(refused(lambda: ada.set_embed_sites(["https://a.example.com", "https://a.example.com"]), "BAD_EMBED_SITE"), "none twice")
    sites = [site_origin, "https://*.acme.example"]
    check(ada.set_embed_sites(sites)["sites"] == sites and ada.embed_sites() == {"sites": sites, "allowEmbedding": True},
          "an admin names the desk's websites (the demo website's loopback origin, a wildcard)")
    check(page(f"/app/{DESK}/.well-known/calimero.json")[1].get("embedSites") == sites and
          page(f"/app/{DESK}/.well-known/calimero.json")[1].get("app") == DESK, "the desk's well-known file lists them, with the desk")
    csp = page(f"/app/{DESK}/widget/frame.html")[0]
    check(ancestors(csp) == f"frame-ancestors 'self' {site_origin} https://*.acme.example" and "script-src 'self'" in csp,
          "the package's widget frame is served on the desk's route for those websites, under the node's policy")
    check(ancestors(page(f"/app/{DESK}/widget/widget.js")[0]) == ancestors(csp), "its loader too: the release marks widget/*")
    check(not page("/widget/frame.html")[0], "the widget's own host (the fallback) is unchanged")
    ada.set_embed_sites([])
    check("embedSites" not in page(f"/app/{DESK}/.well-known/calimero.json")[1] and ancestors(page(f"/app/{DESK}/widget/frame.html")[0]) == "frame-ancestors 'self'",
          "an empty list: no website frames it")

MIB = 1024 * 1024
links = ada.public_links()
plain = next(lk for lk in links if lk["link"] == alice.link)
check(plain["maxBodyBytes"] == 0 and "token" not in plain, "an admin lists the desk's links: one made without maxBodyBytes takes no bodies, and no token is shown")
check(refused(bob.public_links, 404), "an agent who is not an admin does not see them")
dana = Visitor(SERVER, DESK, token)
did = dana.call("start", kind="chat", subject="", body="Can I send you a log?", name="Dana", email="")

if os.environ.get("VISITOR_FEATURES", "1") == "0":
    check(refused(lambda: dana.upload_body(did, "a.log", b"x" * 1000), "FEATURE_NOT_ACTIVE"), "below 1.0.3 a visitor's byte body is refused (409)")
    check(refused(lambda: ada.create_link(label="w", maxBodyBytes=10 * MIB), "FEATURE_NOT_ACTIVE"), "below 1.0.3 a link with maxBodyBytes is refused (409)")
    check(refused(lambda: ada.set_link_bodies(alice.link, 10 * MIB), "FEATURE_NOT_ACTIVE"), "and so is giving an existing link uploads (409)")
    check(refused(lambda: next(dana.events(timeout=5)), "FEATURE_NOT_ACTIVE"), "a visitor's event stream is refused (409)")
    check(refused(lambda: dana.presence_publish({"conv": did, "typing": True}), "FEATURE_NOT_ACTIVE"), "and its presence (409)")
    check(refused(lambda: bob.presence_publish({"conv": did, "writing": "reply"}, to=[dana.key]), "FEATURE_NOT_ACTIVE"), "and an agent's presence addressed to it (409)")
    seq = dana.send_file(did, "trace.bin", bytes(range(256)) * 2048)
    check(dana.sent_as == "pieces", "so the customer's file goes in pieces")
    print("all passed")
    sys.exit(0)

# An existing link gains uploads in place: the website keeps its embed code.
check(refused(lambda: dana.upload_body(did, "a.log", b"x" * 1000), "FORBIDDEN"), "a visitor's byte body through that link is refused (403 FORBIDDEN)")
check(refused(lambda: bob.set_link_bodies(alice.link, 10 * MIB), 403), "an agent who is not an admin cannot give a link uploads")
check(refused(lambda: ada.set_link_bodies("ab" * 32, 10 * MIB), 404), "a link that does not exist: 404")
check(refused(lambda: ada.set_link_bodies(alice.link, 16 * MIB + 1), 400), "at most 16 MiB")
ada.set_link_bodies(alice.link, 10 * MIB)
check(next(lk for lk in ada.public_links() if lk["link"] == alice.link)["maxBodyBytes"] == 10 * MIB, "an admin gives the existing link uploads up to 10 MiB")
big = bytes(range(256)) * 4096 * 3  # 3 MiB
seq = dana.send_file(did, "trace.bin", big, body="the trace")
check(dana.sent_as == "body" and bob.file("attachment", id=did, seq=seq, n="1") == big, "now a 3 MiB file goes through it as one byte body, and streams back whole")
small = Visitor(SERVER, DESK, ada.create_link(label="small", maxBodyBytes=1000))
sid = small.call("start", kind="chat", subject="", body="hi", name="Sid", email="")
check(refused(lambda: small.upload_body(sid, "b.bin", b"x" * 1001), 413), "past a link's own maxBodyBytes: 413")

# Events addressed to the customer's key.
fay, gil = Visitor(SERVER, DESK, token), Visitor(SERVER, DESK, token)
fid = fay.call("start", kind="chat", subject="", body="My restore stopped at 80%", name="Fay", email="")
gil.call("start", kind="chat", subject="", body="Hi", name="Gil", email="")
heard, errs = listen(fay.events(timeout=20))
gil_heard, _ = listen(gil.events(timeout=20))
time.sleep(1)
check(not errs, "a visitor opens its event stream")
mine = lambda: [d.get("what") for n, d in heard if n == "Customer" and str(d.get("id")) == str(fid)]  # noqa: E731
assignee = bob.view("conversation", id=fid)["conversation"]["assignee"] or "bob"
agent = Agent(SERVER, DESK, assignee)
agent.call("reply", id=fid, body="internal: check the logs", note=True, status=None)
agent.call("reply", id=fid, body="Looking at it now", note=False, status=None)
agent.call("update", id=fid, status="open", priority=None, assignee=None)
check(wait_for(lambda: mine() == ["message", "status"]), f"the customer hears the reply and the status live, never the note: {mine()}")
check(not any(n == "Customer" and str(d.get("id")) == str(fid) for n, d in gil_heard), "another visitor hears nothing of it")

# Presence both ways: the customer is seen typing; the agent's reply in progress reaches that customer only.
agents_see, _ = listen(bob.presence_stream(timeout=20))
fay_sees, ferr = listen(fay.presence_stream(timeout=20))
gil_sees, _ = listen(gil.presence_stream(timeout=20))
time.sleep(1)
check(not ferr, "a visitor opens the presence stream")
fay.presence_publish({"conv": fid, "typing": True})
entries = lambda got: [e for k, d in got for e in (d if isinstance(d, list) else [d]) if isinstance(e, dict)]  # noqa: E731
check(wait_for(lambda: any(e.get("account") == f"visitor:{fay.key}" and e.get("state") for e in entries(agents_see))),
      "agents see the customer's presence (visitor:<key>)")
check(not any(e.get("account", "").startswith("visitor:") for e in entries(gil_sees)), "no visitor sees another visitor")
bob.presence_publish({"conv": fid, "writing": "reply", "name": "Bob Stone"}, to=[fay.key])
check(wait_for(lambda: any(e.get("account") == "bob" and e.get("state") for e in entries(fay_sees))), "an agent addresses their presence to the customer (to), who sees it")
check(not any(e.get("account") == "bob" for e in entries(gil_sees)), "another visitor sees no agent")
bob.presence_publish({"conv": fid, "writing": None})
check(wait_for(lambda: any(e.get("account") == "bob" and e.get("state") is None for e in entries(fay_sees))), "an entry no longer addressed to the customer reaches it as the agent leaving")
check(refused(lambda: gil.presence_publish({"conv": fid, "typing": True}, to=[fay.key]), 400), "a visitor addresses no one (400)")
print("all passed")
