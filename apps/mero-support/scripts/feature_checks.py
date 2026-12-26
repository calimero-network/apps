"""The checks for business hours, the knowledge base and suggested answers, attachments and
typing, shared by e2e.py (devserver) and cluster_e2e.py (a real cluster).

`ada` is an admin and `bob` an agent (mero_support.Agent); `visitor()` makes a new visitor."""
import time

from mero_support import inline_file

PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 4


def run(ada, bob, visitor, check, refused, egress=True):
    now = int(time.time() * 1000)
    # -- the knowledge base and suggested answers
    art = bob.call("saveArticle", id=None, title="Restore files from a snapshot",
                   body="Open Backups, pick a snapshot by date and press Restore. Restores of large folders resume after a reboot.",
                   category="Restores", published=True)
    draft = bob.call("saveArticle", id=None, title="Escalating stuck restores", body="Internal: page the storage on-call for restores stuck over an hour.",
                     category="Restores", published=False)
    v = visitor()
    titles = [a["title"] for a in v.view("kbList")]
    check(titles == ["Restore files from a snapshot"], "the help center lists published articles only")
    check(v.view("kbSearch", text="snaps")[0]["id"] == art, "the help center searches as you type")
    check(v.view("kbSuggest", text="How do I restore a folder from last week's snapshot?")[0]["id"] == art,
          "what a customer is writing finds the article before they send it (deflection)")
    check(refused(lambda: v.view("kbArticle", id=draft), "NoSuchArticle"), "a draft is not served to customers")
    v.call("kbFeedback", id=art, helpful=True)
    check(bob.view("articleById", id=art)["helpful"] == "1", "a customer marks the article helpful")
    cid = v.call("start", kind="chat", subject="", body="My restore of a big folder stopped", name="Dana", email="")
    sug = bob.view("suggest", id=cid)
    check({s["article"]["id"] for s in sug} >= {art, draft}, "agents get suggested answers from the conversation, drafts included")

    # -- attachments
    v.call("send", id=cid, body="", attachments=[inline_file("screen.png", PNG, "image/png")])
    th = bob.view("conversation", id=cid)
    last = th["messages"][-1]
    check(last["attachments"][0]["name"] == "screen.png" and last["attachments"][0]["image"], "a customer attaches a screenshot inline")
    check(bob.file("attachment", id=cid, seq=last["seq"], n="1") == PNG, "the agent streams it back intact")
    check(refused(lambda: v.call("send", id=cid, body="", attachments=[inline_file("big.bin", b"x" * 300_000)]), "TooLarge"),
          "the widget's inline files are capped (256 KiB a message)")
    pdf = b"%PDF-1.7\n" + b"restore guide " * 2000
    blob = bob.upload(pdf, "application/pdf", "restore-guide.pdf")
    seq = bob.call("reply", id=cid, body="Here's our restore guide", note=False, status=None,
                   attachments=[{"blob": blob, "name": ""}])
    m = v.view("myConversation", id=cid, after="0")["messages"][-1]
    check(m["attachments"][0]["name"] == "restore-guide.pdf", "an agent uploads a file (a byte body) and attaches it")
    if egress:
        check(v.file("myAttachment", id=cid, seq=seq, n="1") == pdf, "the customer downloads it (bytes egress on)")
    else:
        check(refused(lambda: v.file("myAttachment", id=cid, seq=seq, n="1"), 404), "with bytes egress off, the customer cannot download it (404)")
    big = bytes(range(256)) * 4096  # 1 MiB: four pieces
    seq = v.send_file(cid, "trace.bin", big, pieces=True)
    check(bob.file("attachment", id=cid, seq=seq, n="1") == big, "a customer sends a 1 MiB file in pieces; the agent streams it back whole")
    other = visitor()
    check(refused(lambda: other.view("myConversation", id=cid, after="0"), "NoSuchConversation"), "another visitor cannot see it")

    # -- typing (each side sees the other; clients judge `until` by their own clock)
    v.call("typing", id=cid)
    t = bob.view("conversation", id=cid)["typing"]
    check(t and t[0]["name"] == "Dana" and int(t[0]["until"]) > now, "the agent sees the customer typing")
    bob.call("setMyName", name="Bob Stone")
    bob.call("typing", id=cid)
    check((v.view("myConversation", id=cid, after="0")["agentTyping"] or {}).get("name") == "Bob Stone",
          "the customer sees the agent typing, by the agent's display name")
    bob.call("reply", id=cid, body="Restarted it for you", note=False, status=None)
    check(v.view("myConversation", id=cid, after="0")["agentTyping"] is None, "the reply ends it")

    # -- business hours (the widget sends its own clock)
    bob.call("setAvailable", available=True)
    closed = {"enabled": True, "utcOffsetMinutes": 0, "windows": [{"day": d, "open": 0, "close": 1} for d in range(7)]}
    check(refused(lambda: bob.call("setHours", hours=closed)), "only an admin sets business hours")
    ada.call("setHours", hours=closed)
    i = v.view("widgetInfo", at=str(now))
    check(i["online"] is False and i["inHours"] is False and int(i["nextOpen"]) > now,
          "outside business hours the widget is offline, though an agent is available, and says when it opens")
    ada.call("setHours", hours={**closed, "enabled": False})
    check(v.view("widgetInfo", at=str(now))["online"] is True, "hours off: online again")
