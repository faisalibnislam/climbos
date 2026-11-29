"""climbOS bridge: a small authenticated HTTP API in front of OpenOutSend.

OpenOutreach has no API, daemon or web surface of its own (by design: it is a CLI
that runs a bounded job and exits). climbOS's worker needs to hand it approved
people and read back what happened, so this sidecar runs in the same container,
holds the store's lock, and calls the functions OpenOutSend's own CLI calls
(engine.py). Python standard library only, so the only third-party code in the
image is OpenOutSend's own pinned dependency tree.

One bridge serves every workspace on climbOS managed sending, with a pool of
mailboxes the platform admin manages. Every lead route names its workspace, and
the engine only touches that workspace's sequence folders.

Every /v1 route needs `Authorization: Bearer $BRIDGE_TOKEN` (compared in constant
time). /healthz answers without it and says nothing but "ok", for Fly's checks.
The app has no public ports: only the climbOS worker reaches it, over Fly's
private network. Nothing logged here contains an address, a message, a mailbox
password or the token.

    GET  /healthz                                         liveness, no auth
    GET  /v1/health                                       can it send? each pool box's cap and use today
    PUT  /v1/mailboxes                                    {mailboxes:[{address, cap, display?, password?, smtp_*?, imap_*?}]}
    POST /v1/workspaces/<ws>/batches/<batch>/leads        {from_name, follow_up_days, leads:[...]} → stored/suppressed/skipped
    POST /v1/workspaces/<ws>/stop                         {leads:[{lead_id, email, batch_id, suppress}], reason}
    POST /v1/workspaces/<ws>/results                      {lead_ids:[...]} → each one's state
    GET  /v1/workspaces/<ws>/hold                         → {workspace_id, held, reason, since}
    POST /v1/workspaces/<ws>/hold                         {reason?} → stops every send for that workspace until released
    DELETE /v1/workspaces/<ws>/hold                       → resumes exactly the deals the hold stopped
    POST /v1/send                                         one OpenOutSend pass for the whole pool
"""
from __future__ import annotations

import hmac
import json
import logging
import os
import re
import socket
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from engine import UUID, BridgeError, clean_display

log = logging.getLogger("climbos-bridge")

MAX_BODY = 4 * 1024 * 1024
MAX_LEADS = 500
MAX_BOXES = 200
UUID_PART = r"[0-9a-f-]{36}"
LEADS_PATH = re.compile(rf"^/v1/workspaces/({UUID_PART})/batches/({UUID_PART})/leads$")
STOP_PATH = re.compile(rf"^/v1/workspaces/({UUID_PART})/stop$")
RESULTS_PATH = re.compile(rf"^/v1/workspaces/({UUID_PART})/results$")
HOLD_PATH = re.compile(rf"^/v1/workspaces/({UUID_PART})/hold$")
ADDRESS = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
HOST = re.compile(r"^[A-Za-z0-9.-]{1,253}$")


def _str(value, name: str, limit: int, required: bool = True) -> str | None:
    if value is None or value == "":
        if required:
            raise BridgeError(f"{name} is required")
        return None
    if not isinstance(value, str) or len(value) > limit:
        raise BridgeError(f"{name} must be text of at most {limit} characters")
    return value


def _uuid(value: str, name: str) -> str:
    if not UUID.match(value or ""):
        raise BridgeError(f"{name} must be a UUID")
    return value


def _port(value, name: str) -> int | None:
    if value is None:
        return None
    if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 65535:
        raise BridgeError(f"{name} must be a port number")
    return value


def validate_mailboxes(body: dict) -> list[dict]:
    boxes = body.get("mailboxes")
    if not isinstance(boxes, list) or len(boxes) > MAX_BOXES:
        raise BridgeError(f"mailboxes must be a list of at most {MAX_BOXES}")
    clean, seen = [], set()
    for box in boxes:
        if not isinstance(box, dict):
            raise BridgeError("each mailbox must be an object")
        address = _str(box.get("address"), "address", 320).strip().lower()
        if not ADDRESS.match(address):
            raise BridgeError("address is not an email address")
        if address in seen:
            raise BridgeError("each address may appear once")
        seen.add(address)
        cap = box.get("cap")
        if not isinstance(cap, int) or isinstance(cap, bool) or not 0 <= cap <= 500:
            raise BridgeError("cap must be a whole number from 0 to 500")
        item = {"address": address, "cap": cap, "display": clean_display(_str(box.get("display"), "display", 160, required=False))}
        password = _str(box.get("password"), "password", 256, required=False)
        if password:
            item["password"] = password
        for k in ("smtp_host", "imap_host"):
            host = _str(box.get(k), k, 253, required=False)
            if host:
                if not HOST.match(host):
                    raise BridgeError(f"{k} is not a host name")
                item[k] = host
        for k in ("smtp_port", "imap_port"):
            port = _port(box.get(k), k)
            if port:
                item[k] = port
        clean.append(item)
    return clean


def validate_push(body: dict) -> tuple[str, list[int], list[dict]]:
    from_name = clean_display(_str(body.get("from_name"), "from_name", 160))
    if not from_name:
        raise BridgeError("from_name is required")
    days = body.get("follow_up_days")
    if not isinstance(days, list) or len(days) > 2 or not all(isinstance(d, int) and not isinstance(d, bool) and 1 <= d <= 30 for d in days):
        raise BridgeError("follow_up_days must be up to two whole numbers from 1 to 30")
    leads = body.get("leads")
    if not isinstance(leads, list) or not 1 <= len(leads) <= MAX_LEADS:
        raise BridgeError(f"leads must be a list of 1 to {MAX_LEADS}")
    clean = []
    for lead in leads:
        if not isinstance(lead, dict):
            raise BridgeError("each lead must be an object")
        lead_id = _uuid(_str(lead.get("lead_id"), "lead_id", 36), "lead_id")
        email = _str(lead.get("email"), "email", 320)
        if "@" not in email or any(c.isspace() for c in email):
            raise BridgeError("email is not an address")
        subject = _str(lead.get("climbos_subject"), "climbos_subject", 300)
        if "\n" in subject or "\r" in subject:
            raise BridgeError("climbos_subject must be one line")
        bodies = lead.get("climbos_bodies")
        if not isinstance(bodies, list) or len(bodies) != len(days) + 1:
            raise BridgeError("climbos_bodies must have one body per step")
        for b in bodies:
            _str(b, "climbos_bodies[]", 12000)
        item = {"lead_id": lead_id, "email": email.strip().lower(), "climbos_subject": subject, "climbos_bodies": bodies}
        for k, limit in (("first_name", 100), ("last_name", 100), ("company", 200), ("title", 200), ("website", 500), ("linkedin_url", 500)):
            v = _str(lead.get(k), k, limit, required=False)
            if v:
                item[k] = v
        clean.append(item)
    return from_name, days, clean


def validate_stop(body: dict) -> tuple[list[dict], str]:
    leads = body.get("leads")
    if not isinstance(leads, list) or not 1 <= len(leads) <= MAX_LEADS:
        raise BridgeError(f"leads must be a list of 1 to {MAX_LEADS}")
    clean = []
    for lead in leads:
        if not isinstance(lead, dict):
            raise BridgeError("each lead must be an object")
        lead_id = _str(lead.get("lead_id"), "lead_id", 36)
        batch_id = _str(lead.get("batch_id"), "batch_id", 36)
        if not UUID.match(lead_id) or not UUID.match(batch_id):
            raise BridgeError("lead_id and batch_id must be UUIDs")
        clean.append({"lead_id": lead_id, "batch_id": batch_id, "email": _str(lead.get("email"), "email", 320, required=False), "suppress": lead.get("suppress") is True})
    reason = _str(body.get("reason"), "reason", 200, required=False) or "stopped by climbOS"
    return clean, reason


def validate_hold(body: dict) -> str:
    reason = _str(body.get("reason"), "reason", 200, required=False) or "held by climbOS"
    return clean_display(reason) or "held by climbOS"


def validate_results(body: dict) -> list[str]:
    ids = body.get("lead_ids")
    if not isinstance(ids, list) or len(ids) > MAX_LEADS or not all(isinstance(i, str) and UUID.match(i) for i in ids):
        raise BridgeError(f"lead_ids must be a list of at most {MAX_LEADS} UUIDs")
    return ids


def make_handler(engine, token: str):
    expected = f"Bearer {token}".encode()

    class Handler(BaseHTTPRequestHandler):
        server_version = "climbos-bridge"
        sys_version = ""

        def log_message(self, fmt, *args):  # the default logs client addresses and paths to stderr; keep it short
            path = self.path.split("?")[0]
            # Workspace and batch ids are shortened; nothing else in a path is personal.
            log.info("%s %s", self.command, re.sub(r"([0-9a-f]{8})-[0-9a-f-]{27}", r"\1", path))

        def _send(self, status: int, payload: dict) -> None:
            data = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _authorised(self) -> bool:
            given = (self.headers.get("Authorization") or "").encode()
            return hmac.compare_digest(given, expected)

        def _body(self) -> dict:
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                raise BridgeError("request too large", 413)
            raw = self.rfile.read(length) if length else b"{}"
            try:
                body = json.loads(raw or b"{}")
            except ValueError:
                raise BridgeError("body must be JSON")
            if not isinstance(body, dict):
                raise BridgeError("body must be a JSON object")
            return body

        def _route(self, method: str) -> None:
            path = self.path.split("?")[0]
            if method == "GET" and path == "/healthz":
                return self._send(200, {"ok": True})
            if not path.startswith("/v1/"):
                return self._send(404, {"error": "not found"})
            if not self._authorised():
                return self._send(401, {"error": "unauthorised"})
            try:
                if method == "GET" and path == "/v1/health":
                    return self._send(200, engine.health())
                if method == "PUT" and path == "/v1/mailboxes":
                    boxes = validate_mailboxes(self._body())
                    result = engine.set_mailboxes(boxes)
                    log.info("mailboxes listed=%d with_password=%d", len(boxes), sum(1 for b in boxes if "password" in b))
                    return self._send(200, result)
                m = HOLD_PATH.match(path)
                if m:
                    ws = _uuid(m.group(1), "workspace id")
                    if method == "GET":
                        return self._send(200, engine.hold_state(ws))
                    if method == "DELETE":
                        result = engine.release(ws)
                        log.info("hold released ws=%s resumed=%s", ws[:8], result.get("resumed_deals"))
                        return self._send(200, result)
                    if method == "POST":
                        result = engine.hold(ws, validate_hold(self._body()))
                        log.info("hold ws=%s stopped=%s", ws[:8], result.get("stopped_deals"))
                        return self._send(200, result)
                    return self._send(405, {"error": "method not allowed"})
                if method != "POST":
                    return self._send(405, {"error": "method not allowed"})
                body = self._body()
                m = LEADS_PATH.match(path)
                if m:
                    ws, batch = _uuid(m.group(1), "workspace id"), _uuid(m.group(2), "batch id")
                    from_name, days, leads = validate_push(body)
                    result = engine.push(ws, batch, from_name, days, leads)
                    log.info("push ws=%s batch=%s leads=%d stored=%d", ws[:8], batch[:8], len(leads), len(result["stored"]))
                    return self._send(200, result)
                m = STOP_PATH.match(path)
                if m:
                    leads, reason = validate_stop(body)
                    return self._send(200, engine.stop(_uuid(m.group(1), "workspace id"), leads, reason))
                m = RESULTS_PATH.match(path)
                if m:
                    return self._send(200, {"leads": engine.results(_uuid(m.group(1), "workspace id"), validate_results(body))})
                if path == "/v1/send":
                    result = engine.send()
                    log.info("send opened=%s steps=%s read=%s", result.get("opened"), result.get("later_steps"), result.get("read"))
                    return self._send(200, result)
                return self._send(404, {"error": "not found"})
            except BridgeError as exc:
                return self._send(exc.status, {"error": str(exc)})
            except Exception as exc:  # OpenOutSend's own errors carry no personal data; tracebacks might
                log.error("request failed: %s", type(exc).__name__)
                message = str(exc) if type(exc).__name__ in ("OutsendError", "SequenceError") else "internal error"
                return self._send(500, {"error": message[:300]})

        def do_GET(self):
            self._route("GET")

        def do_POST(self):
            self._route("POST")

        def do_PUT(self):
            self._route("PUT")

        def do_DELETE(self):
            self._route("DELETE")

    return Handler


def main() -> None:
    logging.basicConfig(stream=sys.stderr, level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    token = os.environ.get("BRIDGE_TOKEN", "").strip()
    if len(token) < 32:
        raise SystemExit("Set BRIDGE_TOKEN to at least 32 random characters (openssl rand -hex 32).")
    from engine import OutsendEngine

    engine = OutsendEngine(os.environ.get("OUTSEND_HOME", "/data/openoutsend"))
    engine.boot()
    host = os.environ.get("BRIDGE_HOST", "::")
    port = int(os.environ.get("PORT", "8080"))

    class Server(ThreadingHTTPServer):
        # Fly's private network (6PN) is IPv6; "::" also accepts IPv4 on a dual-stack host.
        address_family = socket.AF_INET6 if ":" in host else socket.AF_INET
        daemon_threads = True

    server = Server((host, port), make_handler(engine, token))
    log.info("listening on [%s]:%d", host, port)
    server.serve_forever()


if __name__ == "__main__":
    main()
