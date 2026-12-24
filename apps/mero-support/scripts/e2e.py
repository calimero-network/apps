#!/usr/bin/env python3
"""End to end against a running devserver (or, with --cluster, against meroctl proxies):
customers through a public link, agents as members, privacy and identity verification.

    scripts/e2e.py [http://127.0.0.1:7878] [desk]           (a desk with no conversations yet)
"""
import json
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "client"))
from mero_support import Agent, DeskError, Visitor, sign_identity  # noqa: E402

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

# Identity verification: the website's backend signs the user's id with the desk's secret.
ada.call("setIdentitySecret", secret="demo-identity-secret-0123456789")
jane = Visitor(SERVER, DESK, token)
check(refused(lambda: jane.call("identify", userId="user-7", name="Jane", email="jane@x.io", hash=sign_identity("wrong-secret-000000000", "user-7")), "BadIdentity"), "a forged identity is refused")
try:
    signed = json.loads(urllib.request.urlopen(f"{SITE}/api/identity?user=user-7&name=Jane+Cooper&email=jane%40x.io").read())
    via = "the demo website's backend"
except urllib.error.URLError:
    signed = {"userId": "user-7", "name": "Jane Cooper", "email": "jane@x.io", "hash": sign_identity("demo-identity-secret-0123456789", "user-7")}
    via = "a local signature"
me = jane.call("identify", **signed)
check(me["verified"] is True and me["userId"] == "user-7", f"a signed identity ({via}) verifies the customer")
jid = jane.call("start", kind="chat", subject="", body="Hello", name="", email="")
check(bob.view("conversation", id=jid)["conversation"]["verified"] is True, "agents see the verified customer")
check("demo-identity-secret" not in json.dumps(ada.view("settings")), "the identity secret is never read back")

hits = bob.view("search", text="restore")
check(hits and hits[0]["conversation"]["id"] == cid, "search finds the conversation by its messages")
bob.call("setTags", id=cid, tags=["restore", "Bug"])
check(bob.view("tagged", tag="bug")[0]["id"] == cid, "tags")
s = bob.view("stats", days=7)
check(s["counts"]["solved"] == 1 and s["rated"] == 1 and s["ratedGood"] == 1, "reports count solved conversations and satisfaction")
check(refused(lambda: bob.call("setIdentitySecret", secret="x" * 20), "Forbidden"), "only admins set the identity secret")

feature_checks.run(ada, bob, lambda: Visitor(SERVER, DESK, token), check, refused)
print("all passed")
