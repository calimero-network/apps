#!/usr/bin/env python3
"""The support desk on a REAL cluster (after scripts/cluster-up.sh): agents through their own
`meroctl proxy` (ada :7971, bob :7972, cy :7973), customers as visitors through a public link made
on the node with ada's passkey, signing every request themselves.

    scripts/cluster_e2e.py APP_ID PUBLIC_LINK_TOKEN
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "client"))
from mero_support import Agent, DeskError, Visitor, sign_identity  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
import feature_checks  # noqa: E402

APP, TOKEN = sys.argv[1], sys.argv[2]
ada, bob, cy = (Agent(f"http://127.0.0.1:{p}", APP) for p in (7971, 7972, 7973))
VIA = "http://127.0.0.1:7972"  # visitors' requests carry their own credential; any proxy passes it through


def check(cond, msg):
    if not cond:
        print(f"  \033[31mFAIL\033[0m {msg}")
        sys.exit(1)
    print(f"  \033[32mok\033[0m  {msg}")


def refused(fn, code=None):
    try:
        fn()
    except DeskError as e:
        return code is None or e.code == code or str(e.status) == str(code)
    return False


print(f"desk {APP}")
alice, eve = Visitor(VIA, APP, TOKEN), Visitor(VIA, APP, TOKEN)
check(alice.view("widgetInfo")["config"]["title"] == "Support", "a visitor loads the widget through the public link")
bob.call("setAvailable", available=True)
cid = alice.call("start", kind="chat", subject="", body="Is my data encrypted at rest?", name="Alice", email="alice@example.com")
inbox = bob.view("inbox", filter="open", cursor=None)
check(inbox["conversations"][0]["id"] == cid and inbox["conversations"][0]["assignee"], "the chat reaches the agents' inbox and is assigned")
bob.call("reply", id=cid, body="Yes: sealed under the cluster's key, inside attested nodes.", note=False, status=None)
bob.call("reply", id=cid, body="internal: link the security page", note=True, status=None)
th = alice.view("myConversation", id=cid, after="0")
check([m["kind"] for m in th["messages"]] == ["system", "customer", "agent"], "the customer sees the reply and never the note")
check(refused(lambda: eve.view("myConversation", id=cid, after="0"), "NoSuchConversation"), "another visitor cannot read it")
check(refused(lambda: eve.view("inbox", filter="all", cursor=None), 403), "the node keeps visitors to the desk's public methods")
check(refused(lambda: Visitor(VIA, APP, "x" * 40).view("widgetInfo"), 401), "a wrong public link is refused by the node")
check(refused(lambda: Agent(VIA, APP, "bob").view("inbox", filter="all", cursor=None), 401), "a devserver-style token is refused (the proxy passes it through)")

bob.call("reply", id=cid, body="Anything else?", note=False, status="solved")
alice.call("rate", id=cid, rating="good", comment="clear answer")
check(bob.view("conversation", id=cid)["conversation"]["rating"] == "2", "solved and rated")

ada.call("setIdentitySecret", secret="cluster-identity-secret-01")
jane = Visitor(VIA, APP, TOKEN)
me = jane.call("identify", userId="u-1", name="Jane", email="jane@x.io", hash=sign_identity("cluster-identity-secret-01", "u-1"))
check(me["verified"] is True, "identity verification on the node")
check(refused(lambda: bob.call("setIdentitySecret", secret="y" * 20), "Forbidden"), "only an admin sets the secret")

hits = bob.view("search", text="encrypted")
check(hits and hits[0]["conversation"]["id"] == cid, "search, with the desk's own index")

# Business hours, the knowledge base, attachments (inline files, uploads, streamed downloads), typing.
feature_checks.run(ada, bob, lambda: Visitor(VIA, APP, TOKEN), check, refused)

# A flood of new conversations, each from a fresh visitor key: the node's per-visitor limits
# cannot see it (keys are free to make), and a public method's declared `rate` is not enforced
# by this node release, so the desk caps new conversations per minute itself.
codes = []
for i in range(40):
    try:
        Visitor(VIA, APP, TOKEN).call("start", kind="chat", subject="", body=f"flood {i}", name="", email="")
        codes.append("ok")
    except DeskError as e:
        codes.append(e.code)
        if e.code == "Busy":
            break
check("Busy" in codes and codes.count("ok") <= 30, f"a flood from fresh keys hits the desk's per-minute cap ({codes.count('ok')} accepted, then Busy)")
s = cy.view("stats", days=7)
check(s["rated"] == 1 and s["counts"]["solved"] == 1, "reports")
print("all passed")
