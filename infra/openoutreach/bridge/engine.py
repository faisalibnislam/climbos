"""The climbOS side of OpenOutSend: everything the bridge asks of it.

OpenOutSend (https://github.com/eracle/OpenOutSend, Apache-2.0) is the sending half
of OpenOutreach. It has no daemon, no web surface and no API of its own: it is a CLI
over a Django store, driven by JSON Lines on stdin and by environment variables. This
module drives the same functions its CLI calls (`ingest`, `check_ready`,
`run_send_pass`, `suppress_email`) from one long-lived process, under one lock,
because OpenOutSend's rule is one job per database at a time.

One bridge serves every climbOS workspace that uses managed sending ("climbOS
managed sending"). The platform runs it; customers never see it:

- **A pool of mailboxes.** OpenOutSend already treats every `Mailbox` row in a store
  as one pool: its planner gives a first email to the free box with the most
  headroom and keeps every later step on the box the thread started from
  (openoutsend/planner.py). The platform admin manages the pool in the climbOS admin
  console; the worker hands the boxes over with `PUT /v1/mailboxes` and the bridge
  connects each with `Mailbox.objects.create_verified` (an SMTP login, as
  OpenOutSend's own onboarding does).
- **Per-box caps from climbOS.** OpenOutSend measures a warm-safe daily capacity per
  box from its Sent folder (emails/warmth.py). climbOS adds the admin's cap and its
  warm-up stage on top: `Mailbox.capacity` is wrapped so a box never makes more first
  contacts in a day than the smaller of the two. A box climbOS didn't list (retired,
  or never configured) gets a cap of 0, so it never starts a new thread.
- **Namespaced per workspace.** Each batch is its own sequence folder named
  `climbos-<workspace id>--<batch id>`. Every route that touches leads takes the
  workspace id and only reads or stops deals in that workspace's folders, so a bug
  or a guessed id in one workspace can't reach another's people.
- **The workspace's name on every message.** The From header becomes
  "<sender name> via climbOS" <pool box address>: `_build_message` is wrapped to add
  the display name the batch was pushed with (kept in `climbos.json` in its folder).
- **Suppression is platform-wide.** OpenOutSend's suppression list is per store, and
  here one store is the whole platform, so an opt-out or a bounce from any managed
  email stops all managed email to that address. climbOS mirrors it into its
  platform-wide suppression list. A workspace's own do-not-contact list only stops
  that workspace's people (never `suppress_email`), so one business's list doesn't
  silence another's outreach.

What climbOS changes about a stock install, on purpose:

- **Messages are written and approved in climbOS.** Each batch becomes a sequence
  folder of `.email.j2` steps that only print fields climbOS rendered
  (`climbos_subject`, `climbos_body_N`), so OpenOutSend sends exactly the approved
  text and never calls a language model for it.
- **Replies are held** (`OUTSEND_REPLIES=hold`): OpenOutSend reads them, stops that
  person's remaining steps and leaves the answer to the business; climbOS shows the
  reply in the workspace and notifies its editors.
- **Its own follow-ups are off** (`OUTSEND_FOLLOW_UPS=off`): follow-ups are the
  approved steps, nothing else.
- **The mailbox transport only** (`OUTSEND_TRANSPORT=mailbox`): Resend bans cold
  outreach, so the Resend transport is refused.
- **A worded "stop" in a reply suppresses the address** after every pass. Upstream
  leaves worded opt-outs to its model, which is off here.

The wrappers couple this file to OpenOutSend internals (`Mailbox.capacity`,
`emails.sender._build_message`); that is why the version is pinned exactly in the
Dockerfile. Each wrapper checks the function exists and the health route reports
which are active, so an upgrade that renames one shows up as a health warning in
the admin console instead of silently sending without a cap or a display name.
"""
from __future__ import annotations

import importlib.metadata
import io
import json
import logging
import os
import re
import threading
from email.utils import formataddr, parseaddr
from pathlib import Path

log = logging.getLogger("climbos-bridge")

FORCED_ENV = {
    "OUTSEND_TRANSPORT": "mailbox",
    "OUTSEND_REPLIES": "hold",
    "OUTSEND_FOLLOW_UPS": "off",
}

# OpenOutSend requires these to describe what a message is written from. climbOS
# writes the messages itself, so they are only labels here. The operator is the
# platform: every message carries the workspace's own name in its From header and
# its own postal address in the footer.
DEFAULT_ENV = {
    "OUTSEND_PRODUCT_DOCS": "Messages are written and approved in climbOS; this install sends them as written.",
    "OUTSEND_CAMPAIGN_TARGET": "The business contacts each workspace owner approved in climbOS.",
    "OUTSEND_OPERATOR_NAME": "climbOS",
}

PREFIX = "climbos-"
SEPARATOR = "--"
UUID_RE = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
UUID = re.compile(rf"^{UUID_RE}$")
FOLDER = re.compile(rf"^{PREFIX}({UUID_RE}){SEPARATOR}({UUID_RE})$")
META_FILE = "climbos.json"
POOL_FILE = "climbos-pool.json"

# A worded opt-out in the new part of a reply. Errs towards stopping: a false match
# costs one lead, a missed one is mail to somebody who asked not to get it.
STOP_WORDS = re.compile(
    r"\b(stop|unsubscribe|remove me|opt(?:\s|-)?out|take me off|"
    r"(?:do not|don'?t) (?:contact|email|e-mail|message) me|no more emails?)\b",
    re.IGNORECASE,
)
QUOTE_START = re.compile(r"^(>|On .+wrote:$|-----Original Message-----|From: )", re.IGNORECASE)


class BridgeError(Exception):
    """A request the bridge refuses; `status` is the HTTP status to answer with."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


# ── pure helpers (tested without OpenOutSend) ─────────────────


def new_text(body: str) -> str:
    """The part of a reply above the quoted original."""
    lines = []
    for line in (body or "").splitlines():
        if QUOTE_START.match(line.strip()):
            break
        lines.append(line)
    return "\n".join(lines)[:2000]


def asked_to_stop(body: str) -> bool:
    return bool(STOP_WORDS.search(new_text(body)))


def folder_name(workspace_id: str, batch_id: str) -> str:
    """The sequence folder for one batch of one workspace."""
    if not UUID.match(workspace_id or "") or not UUID.match(batch_id or ""):
        raise BridgeError("workspace and batch ids must be UUIDs")
    return f"{PREFIX}{workspace_id}{SEPARATOR}{batch_id}"


def parse_folder(name: str) -> tuple[str, str] | None:
    """(workspace id, batch id) for a climbOS folder name, or None."""
    m = FOLDER.match(name or "")
    return (m.group(1), m.group(2)) if m else None


def workspace_prefix(workspace_id: str) -> str:
    if not UUID.match(workspace_id or ""):
        raise BridgeError("workspace id must be a UUID")
    return f"{PREFIX}{workspace_id}{SEPARATOR}"


def step_files(follow_up_days: list[int]) -> dict[str, str]:
    """The sequence folder for one batch: an opener and one file per follow-up."""
    files = {"E0-opener.email.j2": "Subject: {{ climbos_subject }}\n\n{{ climbos_body_0 }}\n"}
    for n, days in enumerate(follow_up_days, start=1):
        files[f"E{n}-{days}d-follow-up.email.j2"] = "{{ climbos_body_%d }}\n" % n
    return files


def clean_display(name: str | None) -> str:
    """One line, no control characters, at most 160 characters."""
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", name or "").strip()
    return re.sub(r"\s+", " ", text)[:160]


def from_header(display: str | None, address: str) -> str:
    """`"Ann at Acme via climbOS" <box@send.climbos.app>`, or the bare address."""
    shown = clean_display(display)
    return formataddr((shown, address)) if shown else address


def effective_cap(measured: int, cap: int | None) -> int:
    """First contacts a box may make today: OpenOutSend's measured warm capacity, never above climbOS's cap.

    A box climbOS didn't list has no cap entry and gets 0 (fail closed).
    """
    if cap is None:
        return 0
    return max(0, min(int(measured), int(cap)))


def read_pool(path: Path) -> dict[str, dict]:
    """address → {"cap": int, "display": str}; empty when the file is missing or unreadable."""
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    boxes = data.get("boxes") if isinstance(data, dict) else None
    if not isinstance(boxes, dict):
        return {}
    out = {}
    for address, conf in boxes.items():
        if isinstance(address, str) and isinstance(conf, dict) and isinstance(conf.get("cap"), int) and not isinstance(conf.get("cap"), bool):
            out[address.lower()] = {"cap": max(0, conf["cap"]), "display": clean_display(conf.get("display"))}
    return out


def write_pool(path: Path, boxes: dict[str, dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps({"boxes": boxes}, sort_keys=True))
    os.chmod(tmp, 0o600)
    tmp.replace(path)


# ── the engine ────────────────────────────────────────────────


class OutsendEngine:
    """OpenOutSend, behind a lock, shared by every managed workspace."""

    def __init__(self, home: str | Path):
        self.home = Path(home)
        self.lock = threading.Lock()
        self.pool_path = self.home.parent / POOL_FILE
        self.pool: dict[str, dict] = {}
        self.patches: dict[str, bool] = {"capacity": False, "display_name": False}

    # ── start-up ──────────────────────────────────────────────

    def boot(self) -> None:
        if os.environ.get("OUTSEND_TRANSPORT", "mailbox").strip().lower() not in ("", "mailbox"):
            raise SystemExit("OUTSEND_TRANSPORT must be 'mailbox': Resend bans cold outreach, so climbOS never sends it through Resend.")
        os.environ.update(FORCED_ENV)
        os.environ.setdefault("OUTSEND_HOME", str(self.home))
        for k, v in DEFAULT_ENV.items():
            if not os.environ.get(k):
                os.environ[k] = v
        os.environ.setdefault("DJANGO_SETTINGS_MODULE", "openoutsend.settings")
        self.home.mkdir(parents=True, exist_ok=True)
        import django

        django.setup()
        from django.core.management import call_command

        call_command("migrate", verbosity=0)
        self.pool = read_pool(self.pool_path)
        self._install_patches()
        self._register_folders()

    def _install_patches(self) -> None:
        """Caps per box, and the workspace's display name on From. See the module docstring."""
        from openoutsend.emails.models import Mailbox

        engine = self
        original_capacity = getattr(Mailbox, "capacity", None)
        if callable(original_capacity):
            def capacity(box, *args, **kwargs):
                measured = original_capacity(box, *args, **kwargs)
                conf = engine.pool.get((box.from_address or box.username or "").lower())
                return effective_cap(measured, conf["cap"] if conf else None)

            Mailbox.capacity = capacity
            self.patches["capacity"] = True
        else:
            log.warning("Mailbox.capacity not found: climbOS caps are not applied (check the OpenOutSend version)")

        try:
            from openoutsend.emails import sender
        except ImportError:
            sender = None
        original_build = getattr(sender, "_build_message", None) if sender else None
        if callable(original_build):
            def build_message(mailbox, to_address, *args, **kwargs):
                message = original_build(mailbox, to_address, *args, **kwargs)
                display = engine._display_for(to_address) or engine.pool.get((mailbox.from_address or "").lower(), {}).get("display")
                if display and message.get("From"):
                    _, address = parseaddr(str(message["From"]))
                    del message["From"]
                    message["From"] = from_header(display, address or mailbox.from_address)
                return message

            sender._build_message = build_message
            self.patches["display_name"] = True
        else:
            log.warning("emails.sender._build_message not found: From shows the bare pool address")

    def _display_for(self, to_address: str) -> str | None:
        """The display name of the newest climbOS deal mailing *to_address*.

        climbOS lets only one workspace at a time run managed outreach to an address,
        so there is one open deal per address in practice.
        """
        from openoutsend.leads.models import Deal

        deal = (
            Deal.objects.filter(sequence__startswith=PREFIX, lead__email__iexact=to_address)
            .order_by("-updated_at")
            .first()
        )
        if deal is None:
            return None
        meta = self._read_meta(deal.sequence)
        return meta.get("from_name") if meta else None

    def _sequences_dir(self) -> Path:
        from openoutsend.core.sequences import operator_dir

        path = operator_dir()
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _read_meta(self, folder: str) -> dict | None:
        try:
            return json.loads((self._sequences_dir() / folder / META_FILE).read_text())
        except (OSError, ValueError):
            return None

    def _register_folders(self) -> None:
        """Name every batch folder once in this process (`sequences.key`), as `--sequence` would."""
        from openoutsend.core.sequences import key

        for folder in sorted(self._sequences_dir().glob(PREFIX + "*")):
            if folder.is_dir() and parse_folder(folder.name):
                key(str(folder))

    def _done(self) -> None:
        from django.db import close_old_connections

        close_old_connections()

    # ── the pool ──────────────────────────────────────────────

    def set_mailboxes(self, boxes: list[dict]) -> dict:
        """Connect new or changed boxes (SMTP login), and record every box's cap.

        Boxes left out keep their row (open threads still need it for later steps,
        and OpenOutSend keeps a thread on its box) but get no cap, so they never
        open a new thread.
        """
        from openoutsend.emails.models import Mailbox

        with self.lock:
            try:
                results = []
                for box in boxes:
                    address = box["address"]
                    error = None
                    if box.get("password"):
                        row, reason = Mailbox.objects.create_verified(
                            from_address=address,
                            password=box["password"],
                            host=box.get("smtp_host") or "smtp.gmail.com",
                            port=box.get("smtp_port") or 587,
                            imap_host=box.get("imap_host") or "imap.gmail.com",
                            imap_port=box.get("imap_port") or 993,
                        )
                        if row is None:
                            error = (reason or "the SMTP login was refused")[:300]
                        else:
                            # climbOS adds the workspace's own sign-off; the box adds none.
                            row.signature = ""
                            row.save(update_fields=["signature"])
                    connected = Mailbox.objects.filter(username=address).exists()
                    results.append({"address": address, "connected": connected, "error": error})
                self.pool = {b["address"]: {"cap": int(b["cap"]), "display": clean_display(b.get("display"))} for b in boxes}
                write_pool(self.pool_path, self.pool)
                return {"mailboxes": results}
            finally:
                self._done()

    # ── health ────────────────────────────────────────────────

    def health(self) -> dict:
        from openoutsend.emails.models import Mailbox
        from openoutsend.errors import OutsendError
        from openoutsend.first_run import check_ready

        with self.lock:
            try:
                boxes = list(Mailbox.objects.all())
                ready, message = True, None
                if not boxes:
                    ready, message = False, "No pool mailbox is connected yet."
                else:
                    try:
                        # No model: climbOS writes every message, so its key is never needed.
                        check_ready(agent_draft_active=True)
                    except OutsendError as exc:
                        ready, message = False, str(exc)[:300]
                report = []
                for box in boxes:
                    address = (box.from_address or box.username or "").lower()
                    conf = self.pool.get(address)
                    entry = {"address": address, "cap": conf["cap"] if conf else 0}
                    try:
                        entry.update({
                            "measured_limit": int(box.daily_limit),
                            "sent_today": int(box.sent_today()),
                            "headroom": int(box.headroom_today()),
                            "paused_by_provider": bool(box.paused_today()),
                            "next_send_at": _iso(box.next_send_at),
                        })
                    except Exception as exc:  # one box's counters failing must not hide the rest
                        entry["error"] = type(exc).__name__
                    report.append(entry)
                if ready and not any(b.get("cap", 0) > 0 for b in report):
                    message = "Every pool mailbox is paused or retired."
                return {
                    "ok": True,
                    "ready": ready,
                    "message": message,
                    "mailboxes": report,
                    "patches": dict(self.patches),
                    "versions": {
                        "openoutsend": _version("openoutsend"),
                        "openoutreach_commit": os.environ.get("OPENOUTREACH_COMMIT", ""),
                        "bridge": os.environ.get("BRIDGE_VERSION", "2"),
                    },
                }
            finally:
                self._done()

    # ── push ──────────────────────────────────────────────────

    def push(self, workspace_id: str, batch_id: str, from_name: str, follow_up_days: list[int], leads: list[dict]) -> dict:
        from openoutsend.core.sequences import key
        from openoutsend.leads.ingest import ingest
        from openoutsend.leads.models import Deal, DealState, Outcome

        name = folder_name(workspace_id, batch_id)
        with self.lock:
            try:
                root = self._sequences_dir()
                for other in root.glob(f"{PREFIX}*{SEPARATOR}{batch_id}"):
                    if other.name != name:
                        raise BridgeError("this batch belongs to another workspace", 409)
                folder = root / name
                wanted = step_files(follow_up_days)
                meta = {"workspace_id": workspace_id, "batch_id": batch_id, "from_name": clean_display(from_name)}
                if folder.exists():
                    have = {p.name: p.read_text() for p in folder.glob("*.j2")}
                    if have != wanted:
                        raise BridgeError("this batch already has different steps", 409)
                    if self._read_meta(name) != meta:
                        raise BridgeError("this batch already has a different sender name", 409)
                else:
                    tmp = folder.with_name(name + ".tmp")
                    tmp.mkdir(parents=True, exist_ok=True)
                    for fname, body in wanted.items():
                        (tmp / fname).write_text(body)
                    (tmp / META_FILE).write_text(json.dumps(meta))
                    tmp.rename(folder)
                sequence = key(str(folder))

                lines = []
                for lead in leads:
                    record = {k: lead[k] for k in ("lead_id", "email", "first_name", "last_name", "company", "title", "website", "linkedin_url") if lead.get(k)}
                    record["climbos_subject"] = lead["climbos_subject"]
                    for n, body in enumerate(lead["climbos_bodies"]):
                        record[f"climbos_body_{n}"] = body
                    record["climbos_batch"] = batch_id
                    record["climbos_workspace"] = workspace_id
                    lines.append(json.dumps(record))
                ingest(io.StringIO("\n".join(lines) + "\n"), sequence=sequence)

                ids = [lead["lead_id"] for lead in leads]
                deals = {d.lead.lead_id: d for d in Deal.objects.filter(lead__lead_id__in=ids, sequence=sequence).select_related("lead")}
                stored, suppressed, skipped = [], [], []
                for lead_id in ids:
                    deal = deals.get(lead_id)
                    if deal is None:
                        skipped.append({"lead_id": lead_id, "reason": "rejected_by_openoutsend"})
                    elif deal.state == DealState.COMPLETED and deal.outcome == Outcome.UNSUBSCRIBED:
                        suppressed.append(lead_id)
                    else:
                        stored.append(lead_id)
                return {"stored": stored, "suppressed": suppressed, "skipped": skipped}
            finally:
                self._done()

    # ── stop ──────────────────────────────────────────────────

    def stop(self, workspace_id: str, leads: list[dict], reason: str) -> dict:
        from openoutsend.core.sequences import key
        from openoutsend.leads.ingest import ingest
        from openoutsend.leads.suppression import suppress_email

        with self.lock:
            try:
                by_batch: dict[str, list[dict]] = {}
                for lead in leads:
                    by_batch.setdefault(lead["batch_id"], []).append(lead)
                stopped = 0
                for batch_id, group in by_batch.items():
                    # Only this workspace's folder: a batch id from another workspace stops nothing.
                    folder = self._sequences_dir() / folder_name(workspace_id, batch_id)
                    if not folder.is_dir():
                        continue
                    lines = "\n".join(json.dumps({"lead_id": l["lead_id"], "stop": True}) for l in group) + "\n"
                    ingest(io.StringIO(lines), sequence=key(str(folder)))
                    for lead in group:
                        # Permanent and platform-wide: only for climbOS's platform suppression list.
                        if lead.get("suppress") and lead.get("email"):
                            suppress_email(lead["email"], reason=reason[:200])
                        stopped += 1
                return {"stopped": stopped}
            finally:
                self._done()

    # ── send ──────────────────────────────────────────────────

    def send(self) -> dict:
        from openoutsend.core.agent_draft import OFF
        from openoutsend.first_run import check_ready
        from openoutsend.send_pass import run_send_pass

        with self.lock:
            try:
                self._register_folders()
                check_ready(agent_draft_active=True)
                result = run_send_pass(None, narrate=False, agent_draft=OFF, sequence=None)
                stops = self._honour_worded_stops()
                return {
                    "read": result.mirrored,
                    "opened": result.opened,
                    "later_steps": result.stepped,
                    "gave_up": result.gave_up,
                    "undeliverable": result.undeliverable,
                    "failed": result.failed,
                    "worded_stops": stops,
                    "holding": (result.holding or "")[:300],
                }
            finally:
                self._done()

    def _honour_worded_stops(self) -> int:
        from openoutsend.emails.models import Direction, Kind, Message
        from openoutsend.leads.models import Deal
        from openoutsend.leads.suppression import is_suppressed, suppress_email

        n = 0
        deals = Deal.objects.filter(sequence__startswith=PREFIX, thread__isnull=False).select_related("lead")
        for deal in deals.iterator():
            if not deal.lead.email or is_suppressed(deal.lead.email):
                continue
            replies = Message.objects.filter(thread_id=deal.thread_id, direction=Direction.INBOUND, kind=Kind.HUMAN_REPLY)
            if any(asked_to_stop(m.body_text) for m in replies):
                suppress_email(deal.lead.email, reason="asked to stop in a reply (climbOS bridge)")
                n += 1
        return n

    # ── results ───────────────────────────────────────────────

    def results(self, workspace_id: str, lead_ids: list[str]) -> list[dict]:
        from openoutsend.emails.models import Direction, Kind, Message
        from openoutsend.leads.models import Deal
        from openoutsend.leads.suppression import is_suppressed

        prefix = workspace_prefix(workspace_id)
        with self.lock:
            try:
                out = []
                deals = Deal.objects.filter(lead__lead_id__in=lead_ids, sequence__startswith=prefix).select_related("lead", "mailbox")
                for deal in deals:
                    replies = []
                    opted_out = False
                    if deal.thread_id:
                        replies = list(
                            Message.objects.filter(thread_id=deal.thread_id, direction=Direction.INBOUND, kind=Kind.HUMAN_REPLY)
                            .order_by("received_at", "recorded_at")
                        )
                        opted_out = Message.objects.filter(thread_id=deal.thread_id, kind=Kind.OPT_OUT).exists()
                    first = replies[0] if replies else None
                    stop_requested = opted_out or any(asked_to_stop(m.body_text) for m in replies) or (
                        bool(replies) and is_suppressed(deal.lead.email)
                    )
                    box = deal.mailbox if deal.mailbox_id else None
                    out.append({
                        "lead_id": deal.lead.lead_id,
                        "state": str(deal.state),
                        "outcome": str(deal.outcome) or None,
                        "stop": bool(deal.stop),
                        "emailed_at": _iso(deal.email_sent_at),
                        "replied_at": _iso((first.received_at or first.recorded_at) if first else None),
                        "stop_requested": stop_requested,
                        "reply_excerpt": new_text(first.body_text)[:500] if first else None,
                        "mailbox": (box.from_address or "").lower() or None if box else None,
                    })
                return out
            finally:
                self._done()


def _iso(value) -> str | None:
    return value.isoformat() if value else None


def _version(dist: str) -> str:
    try:
        return importlib.metadata.version(dist)
    except importlib.metadata.PackageNotFoundError:
        return ""
