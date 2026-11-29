"""The climbOS side of OpenOutSend: everything the bridge asks of it.

OpenOutSend (https://github.com/eracle/OpenOutSend, Apache-2.0) is the sending half
of OpenOutreach. It has no daemon, no web surface and no API of its own: it is a CLI
over a Django store, driven by JSON Lines on stdin and by environment variables. This
module drives the same functions its CLI calls (`ingest`, `check_ready`,
`run_send_pass`, `suppress_email`) from one long-lived process, under one lock,
because OpenOutSend's rule is one job per database at a time.

What climbOS changes about a stock install, on purpose:

- **Messages are written and approved in climbOS.** Each batch becomes a sequence
  folder of `.email.j2` steps that only print fields climbOS rendered
  (`climbos_subject`, `climbos_body_N`), so OpenOutSend sends exactly the approved
  text and never calls a language model for it.
- **Replies are held** (`OUTSEND_REPLIES=hold`): OpenOutSend reads them, stops that
  person's remaining steps and leaves the answer to the owner, in their own mailbox.
- **Its own follow-ups are off** (`OUTSEND_FOLLOW_UPS=off`): follow-ups are the
  approved steps, nothing else.
- **The mailbox transport only** (`OUTSEND_TRANSPORT=mailbox`): Resend bans cold
  outreach, so the Resend transport is refused.
- **A worded "stop" in a reply suppresses the address** after every pass. Upstream
  leaves worded opt-outs to its model, which is off here.
"""
from __future__ import annotations

import importlib.metadata
import io
import json
import os
import re
import threading
from pathlib import Path

FORCED_ENV = {
    "OUTSEND_TRANSPORT": "mailbox",
    "OUTSEND_REPLIES": "hold",
    "OUTSEND_FOLLOW_UPS": "off",
}

# OpenOutSend requires these to describe what a message is written from. climbOS
# writes the messages itself, so they are only labels here.
DEFAULT_ENV = {
    "OUTSEND_PRODUCT_DOCS": "Messages are written and approved in climbOS; this install sends them as written.",
    "OUTSEND_CAMPAIGN_TARGET": "The business contacts the workspace owner approved in climbOS.",
}

PREFIX = "climbos-"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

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


def folder_name(batch_id: str) -> str:
    if not UUID.match(batch_id):
        raise BridgeError("batch id must be a UUID")
    return PREFIX + batch_id


def step_files(follow_up_days: list[int]) -> dict[str, str]:
    """The sequence folder for one batch: an opener and one file per follow-up."""
    files = {"E0-opener.email.j2": "Subject: {{ climbos_subject }}\n\n{{ climbos_body_0 }}\n"}
    for n, days in enumerate(follow_up_days, start=1):
        files[f"E{n}-{days}d-follow-up.email.j2"] = "{{ climbos_body_%d }}\n" % n
    return files


class OutsendEngine:
    """OpenOutSend, behind a lock."""

    def __init__(self, home: str | Path):
        self.home = Path(home)
        self.lock = threading.Lock()
        self._booted = False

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
        import django

        django.setup()
        from django.core.management import call_command

        call_command("migrate", verbosity=0)
        self._booted = True
        self._register_folders()

    def _sequences_dir(self) -> Path:
        from openoutsend.core.sequences import operator_dir

        path = operator_dir()
        path.mkdir(parents=True, exist_ok=True)
        return path

    def _register_folders(self) -> None:
        """Name every batch folder once in this process (`sequences.key`), as `--sequence` would."""
        from openoutsend.core.sequences import key

        for folder in sorted(self._sequences_dir().glob(PREFIX + "*")):
            if folder.is_dir():
                key(str(folder))

    def _done(self) -> None:
        from django.db import close_old_connections

        close_old_connections()

    # ── health ────────────────────────────────────────────────

    def health(self) -> dict:
        from openoutsend.emails.models import Mailbox
        from openoutsend.errors import OutsendError
        from openoutsend.first_run import check_ready

        with self.lock:
            try:
                ready, missing, message = True, [], None
                try:
                    # No model: climbOS writes every message, so its key is never needed.
                    check_ready(agent_draft_active=True)
                except OutsendError as exc:
                    ready, message = False, str(exc)[:300]
                    found = re.search(r"set (.+)$", message)
                    if found:
                        missing = [v.strip() for v in found.group(1).split(",") if v.strip().startswith("OUTSEND_")]
                box = Mailbox.objects.first()
                return {
                    "ok": True,
                    "ready": ready,
                    "missing": missing,
                    "message": None if ready else message,
                    "mailbox": str(box) if box else None,
                    "versions": {
                        "openoutsend": _version("openoutsend"),
                        "openoutreach_commit": os.environ.get("OPENOUTREACH_COMMIT", ""),
                        "bridge": os.environ.get("BRIDGE_VERSION", "1"),
                    },
                }
            finally:
                self._done()

    # ── push ──────────────────────────────────────────────────

    def push(self, batch_id: str, follow_up_days: list[int], leads: list[dict]) -> dict:
        from openoutsend.core.sequences import key
        from openoutsend.leads.ingest import ingest
        from openoutsend.leads.models import Deal, DealState, Outcome

        name = folder_name(batch_id)
        with self.lock:
            try:
                folder = self._sequences_dir() / name
                wanted = step_files(follow_up_days)
                if folder.exists():
                    have = {p.name: p.read_text() for p in folder.glob("*.j2")}
                    if have != wanted:
                        raise BridgeError("this batch already has different steps", 409)
                else:
                    tmp = folder.with_name(name + ".tmp")
                    tmp.mkdir(parents=True, exist_ok=True)
                    for fname, body in wanted.items():
                        (tmp / fname).write_text(body)
                    tmp.rename(folder)
                sequence = key(str(folder))

                lines = []
                for lead in leads:
                    record = {k: lead[k] for k in ("lead_id", "email", "first_name", "last_name", "company", "title", "website", "linkedin_url") if lead.get(k)}
                    record["climbos_subject"] = lead["climbos_subject"]
                    for n, body in enumerate(lead["climbos_bodies"]):
                        record[f"climbos_body_{n}"] = body
                    record["climbos_batch"] = batch_id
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

    def stop(self, leads: list[dict], reason: str) -> dict:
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
                    folder = self._sequences_dir() / folder_name(batch_id)
                    if folder.is_dir():
                        lines = "\n".join(json.dumps({"lead_id": l["lead_id"], "stop": True}) for l in group) + "\n"
                        ingest(io.StringIO(lines), sequence=key(str(folder)))
                    for lead in group:
                        # Suppression is permanent in OpenOutSend; only for people on climbOS's do-not-contact list.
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

    def results(self, lead_ids: list[str]) -> list[dict]:
        from openoutsend.emails.models import Direction, Kind, Message
        from openoutsend.leads.models import Deal
        from openoutsend.leads.suppression import is_suppressed

        with self.lock:
            try:
                out = []
                deals = Deal.objects.filter(lead__lead_id__in=lead_ids, sequence__startswith=PREFIX).select_related("lead")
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
                    out.append({
                        "lead_id": deal.lead.lead_id,
                        "state": str(deal.state),
                        "outcome": str(deal.outcome) or None,
                        "stop": bool(deal.stop),
                        "emailed_at": _iso(deal.email_sent_at),
                        "replied_at": _iso((first.received_at or first.recorded_at) if first else None),
                        "stop_requested": stop_requested,
                        "reply_excerpt": new_text(first.body_text)[:500] if first else None,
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
