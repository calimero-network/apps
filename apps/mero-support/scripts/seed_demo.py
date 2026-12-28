#!/usr/bin/env python3
"""Fills a devserver desk with a realistic support day: a public link the demo website embeds,
the widget's look, identity verification, an available agent, and customers in every state.

    scripts/seed_demo.py [http://127.0.0.1:7878] [desk]
"""
import json
import os
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "client"))
from mero_support import Agent, DeskError, Visitor  # noqa: E402

SERVER = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:7878"
DESK = sys.argv[2] if len(sys.argv) > 2 else "acme"
SITE_SECRET = "demo-identity-secret-0123456789"  # the devserver's --site-secret default
SITE = os.environ.get("SITE", "http://127.0.0.1:8080")  # the demo website (--site-listen)


def post(path, body, account=None):
    req = urllib.request.Request(SERVER + path, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", **({"Authorization": f"Bearer {account}"} if account else {})})
    return json.loads(urllib.request.urlopen(req).read())


ada, bob, cy = (Agent(SERVER, DESK, a) for a in ("ada", "bob", "cy"))
# The widget sends a file up to 10 MiB as one byte body through a link that takes them; a
# devserver standing in for a cluster below 1.0.3 (--no-visitor-features) refuses that `409`.
try:
    link = ada.create_link(label="website", ratePerMinute=300, maxBodyBytes=10 * 1024 * 1024)
except DeskError as e:
    if e.status != 409:
        raise
    link = ada.create_link(label="website", ratePerMinute=300)
# The demo website shows the widget from the desk's package (cluster version 1.0.13): its origin is
# one of the desk's websites, and it loads the loader from the desk's route. Below 1.0.13
# (--no-embed-sites, --no-visitor-features) that is refused `409` and it loads the widget from its
# own host, /widget/, as before.
try:
    ada.set_embed_sites([SITE])
    frame = "package"
except DeskError as e:
    if e.status != 409:
        raise
    frame = "host"
post("/dev/embed", {"desk": DESK, "link": link, "frame": frame})
ada.call("setWidget", config={"title": "Acme Support", "greeting": "Hi there 👋 Ask us anything about your backups.",
                              "color": "#ff5a1f", "offlineMessage": "We're offline. Leave a message and we'll email you.", "requireEmail": False})
ada.call("setIdentitySecret", secret=SITE_SECRET)
ada.call("setMacro", name="Restore steps", text="To restore a folder: open the app, pick Restore, choose the date, then select the folder. Files appear within a few minutes.")
bob.call("setAvailable", available=True)
# Business hours (off: the demo is online whenever an agent is available). Admins turn them on in Settings.
ada.call("setHours", hours={"enabled": False, "utcOffsetMinutes": 60, "windows": [{"day": d, "open": 9 * 60, "close": 18 * 60} for d in range(5)]})

# The help center: articles the widget searches and suggests, and agents get as suggested answers.
ARTICLES = [
    ("Restores", "Restore a file or folder from an earlier date",
     "Open the Acme app and choose Restore. Pick the date you want to go back to, then select the files or folders.\n\n"
     "Restored files appear in a folder called Restored on your desktop within a few minutes. Large folders keep restoring in the background, even after a reboot."),
    ("Restores", "Why are some files missing from a restore?",
     "A restore only includes files that were backed up on that date. Files in excluded folders (Settings → Exclusions), "
     "files larger than your plan's limit, and files that were open and locked during the backup are skipped.\n\nCheck the backup log for skipped files."),
    ("Plans and billing", "How long do you keep deleted files and old versions?",
     "Personal keeps versions and deleted files for 30 days. Team keeps them for 90 days. Business plans choose their own retention, up to 7 years."),
    ("Plans and billing", "Change the VAT number on your invoices",
     "Go to Billing → Company details and enter the new VAT number. Future invoices use it at once; to reissue older invoices, contact us with their numbers."),
    ("Accounts", "Add a second admin to your account",
     "Team and Business plans can have several admins. Go to Settings → People, invite your colleague by email and choose the Admin role."),
    ("Troubleshooting", "Error E1042: backups failing on every computer",
     "E1042 means the backup agent could not renew its certificate. Update the agent to 6.2.2 or later, then restart it. "
     "If the error persists, sign out of the agent and sign in again."),
]
for cat, title, body in ARTICLES:
    bob.call("saveArticle", id=None, title=title, body=body, category=cat, published=True)
bob.call("saveArticle", id=None, title="Escalating a stuck restore (internal)", category="Restores", published=False,
         body="If a restore is stuck at the same percentage for over an hour, page the storage on-call with the customer's device id.")

v = lambda: Visitor(SERVER, DESK, link)  # noqa: E731

maria = v()
m = maria.call("start", kind="chat", subject="", body="I restored a folder from last week but some files are missing", name="Maria Lopez", email="maria@example.com")
bob.call("reply", id=m, body="Sorry about that, Maria! Were the missing files in a subfolder, or at the top level?", note=False, status=None)
maria.call("send", id=m, body="In a subfolder called 2024-invoices")

tom = v()
t = tom.call("start", kind="ticket", subject="Invoice shows the wrong VAT number", body="My company's VAT number changed in March; the last two invoices still show the old one.", name="Tom Becker", email="tom@becker-gmbh.example")
cy.call("reply", id=t, body="Updated! Both invoices are reissued with the new VAT number; you'll find them under Billing.", note=False, status="solved")
tom.call("rate", id=t, rating="good", comment="Fast and friendly, thanks")

priya = v()
p = priya.call("start", kind="chat", subject="", body="Backups have been failing since this morning with error E1042 on all our office machines", name="Priya Natarajan", email="priya@northwind.example")
cy.call("update", id=p, status=None, priority="urgent", assignee="cy")
cy.call("setTags", id=p, tags=["outage", "backup-agent"])
cy.call("reply", id=p, body="E1042 is the agent failing to renew its certificate. Probably the 6.2.1 rollout, checking with engineering.", note=True, status=None)

jane = Visitor(SERVER, DESK, link)
import hmac, hashlib  # noqa: E401,E402
jane.call("identify", userId="user-7", name="Jane Cooper", email="jane@acme-customer.example",
          hash=hmac.new(SITE_SECRET.encode(), b"user-7", hashlib.sha256).hexdigest())
jane.call("start", kind="ticket", subject="Can I add a second admin to my account?", body="Our IT lead should also be able to manage devices. How do I add them?", name="", email="jane@acme-customer.example")

ken = v()
k = ken.call("start", kind="chat", subject="", body="How long do you keep deleted files?", name="Ken Watanabe", email="")
bob.call("reply", id=k, body="We keep versions for 30 days on Personal and 90 days on Team plans.", note=False, status="solved")
ken.call("rate", id=k, rating="bad", comment="I hoped for longer on Personal")

print(f"seeded desk {DESK}: 5 conversations, {len(ARTICLES)} help-center articles, a public link, identity verification on")
print(f"  agents:       {SERVER}/app   (sign in as bob, cy or ada)")
print("  demo website: http://127.0.0.1:8080/  (the widget is the button in the corner)")
