"""climbOS bridge: a small authenticated HTTP API in front of OpenOutSend.

OpenOutreach has no API, daemon or web surface of its own (by design: it is a CLI
that runs a bounded job and exits). climbOS's worker needs to hand it approved
people and read back what happened, so this sidecar runs in the same container,
holds the store's lock, and calls the functions OpenOutSend's own CLI calls
(engine.py). Python standard library only, so the only third-party code in the
image is OpenOutSend's own pinned dependency tree.

Every /v1 route needs `Authorization: Bearer $BRIDGE_TOKEN` (compared in constant
time). /healthz answers without it and says nothing but "ok", for Fly's checks.
The app has no public ports: only the climbOS worker reaches it, over Fly's
private network. Nothing logged here contains an address, a message or the token.

    GET  /healthz                       liveness, no auth
    GET  /v1/health                     can it send? which variables are missing?
    POST /v1/batches/<uuid>/leads       {follow_up_days, leads:[...]} → stored/suppressed/skipped
    POST /v1/stop                       {leads:[{lead_id, email, batch_id, suppress}], reason}
    POST /v1/send                       one OpenOutSend pass: read mail, send what is due
    POST /v1/results                    {lead_ids:[...]} → each one's state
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

from engine import UUID, BridgeError

log = logging.getLogger("climbos-bridge")

MAX_BODY = 4 * 1024 * 1024
MAX_LEADS = 500
LEADS_PATH = re.compile(r"^/v1/batches/([0-9a-f-]{36})/leads$")


def _str(value, name: str, limit: int, required: bool = True) -> str | None:
    if value is None or value == "":
        if required:
            raise BridgeError(f"{name} is required")
        return None
    if not isinstance(value, str) or len(value) > limit:
        raise BridgeError(f"{name} must be text of at most {limit} characters")
    return value


def validate_push(body: dict) -> tuple[list[int], list[dict]]:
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
        lead_id = _str(lead.get("lead_id"), "lead_id", 36)
        if not UUID.match(lead_id):
            raise BridgeError("lead_id must be a UUID")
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
    return days, clean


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
            log.info("%s %s", self.command, self.path.split("?")[0])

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
                if method != "POST":
                    return self._send(405, {"error": "method not allowed"})
                body = self._body()
                m = LEADS_PATH.match(path)
                if m:
                    days, leads = validate_push(body)
                    result = engine.push(m.group(1), days, leads)
                    log.info("push batch=%s leads=%d stored=%d", m.group(1)[:8], len(leads), len(result["stored"]))
                    return self._send(200, result)
                if path == "/v1/stop":
                    leads, reason = validate_stop(body)
                    return self._send(200, engine.stop(leads, reason))
                if path == "/v1/send":
                    result = engine.send()
                    log.info("send opened=%s steps=%s read=%s", result.get("opened"), result.get("later_steps"), result.get("read"))
                    return self._send(200, result)
                if path == "/v1/results":
                    return self._send(200, {"leads": engine.results(validate_results(body))})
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
