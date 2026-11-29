"""Tests for the bridge's HTTP layer and the pure parts of engine.py.

Standard library only; OpenOutSend is replaced by a fake engine, so this runs
anywhere: `python3 -m unittest discover -s infra/openoutreach/bridge`.
"""
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from engine import (
    BridgeError,
    asked_to_stop,
    clean_display,
    effective_cap,
    folder_name,
    from_header,
    new_text,
    parse_folder,
    read_pool,
    step_files,
    workspace_prefix,
    write_pool,
)
from server import make_handler

TOKEN = "t" * 40
WS = "99999999-8888-4777-8666-555555555555"
OTHER_WS = "12121212-3434-4565-8787-909090909090"
BATCH = "11111111-2222-4333-8444-555555555555"
LEAD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"


class FakeEngine:
    def __init__(self):
        self.calls = []

    def health(self):
        self.calls.append("health")
        return {"ok": True, "ready": True, "mailboxes": []}

    def set_mailboxes(self, boxes):
        self.calls.append(("mailboxes", boxes))
        return {"mailboxes": [{"address": b["address"], "connected": True, "error": None} for b in boxes]}

    def push(self, ws, batch_id, from_name, days, leads):
        self.calls.append(("push", ws, batch_id, from_name, days, leads))
        return {"stored": [l["lead_id"] for l in leads], "suppressed": [], "skipped": []}

    def stop(self, ws, leads, reason):
        self.calls.append(("stop", ws, leads, reason))
        return {"stopped": len(leads)}

    def send(self):
        self.calls.append("send")
        return {"opened": 1}

    def results(self, ws, ids):
        self.calls.append(("results", ws, ids))
        return [{"lead_id": i, "state": "Emailed"} for i in ids]


class BridgeHTTPTest(unittest.TestCase):
    def setUp(self):
        self.engine = FakeEngine()
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.engine, TOKEN))
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def call(self, method, path, body=None, token=TOKEN):
        req = urllib.request.Request(self.base + path, method=method, data=None if body is None else json.dumps(body).encode())
        if token:
            req.add_header("Authorization", f"Bearer {token}")
        req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=5) as res:
                return res.status, json.loads(res.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def lead(self, **over):
        return {"lead_id": LEAD, "email": "Ann@Smile.co.uk", "climbos_subject": "Hi", "climbos_bodies": ["a", "b"], "first_name": "Ann", **over}

    def push_path(self, ws=WS, batch=BATCH):
        return f"/v1/workspaces/{ws}/batches/{batch}/leads"

    def test_healthz_needs_no_token_and_says_nothing(self):
        self.assertEqual(self.call("GET", "/healthz", token=None), (200, {"ok": True}))
        self.assertEqual(self.engine.calls, [])

    def test_every_v1_route_needs_the_token(self):
        routes = [
            ("GET", "/v1/health"),
            ("PUT", "/v1/mailboxes"),
            ("POST", "/v1/send"),
            ("POST", f"/v1/workspaces/{WS}/results"),
            ("POST", f"/v1/workspaces/{WS}/stop"),
            ("POST", self.push_path()),
        ]
        for method, path in routes:
            body = None if method == "GET" else {}
            self.assertEqual(self.call(method, path, body, token=None)[0], 401, path)
            self.assertEqual(self.call(method, path, body, token="x" * 40)[0], 401, path)
        self.assertEqual(self.engine.calls, [])

    def test_push_validates_and_normalises_and_names_the_workspace(self):
        body = {"from_name": "Ann at Acme via climbOS", "follow_up_days": [3], "leads": [self.lead()]}
        status, result = self.call("POST", self.push_path(), body)
        self.assertEqual((status, result["stored"]), (200, [LEAD]))
        _, ws, batch, from_name, days, leads = self.engine.calls[-1]
        self.assertEqual((ws, batch, from_name, days, leads[0]["email"]), (WS, BATCH, "Ann at Acme via climbOS", [3], "ann@smile.co.uk"))
        bad = [
            {"follow_up_days": [3], "leads": [self.lead()]},  # no sender name
            {"from_name": "A", "follow_up_days": [0], "leads": [self.lead()]},
            {"from_name": "A", "follow_up_days": [3, 4, 5], "leads": [self.lead()]},
            {"from_name": "A", "follow_up_days": [3], "leads": [self.lead(climbos_bodies=["only one"])]},
            {"from_name": "A", "follow_up_days": [3], "leads": [self.lead(climbos_subject="two\nlines")]},
            {"from_name": "A", "follow_up_days": [3], "leads": [self.lead(lead_id="not-a-uuid")]},
            {"from_name": "A", "follow_up_days": [3], "leads": [self.lead(email="nobody")]},
            {"from_name": "A", "follow_up_days": [3], "leads": []},
        ]
        for b in bad:
            self.assertEqual(self.call("POST", self.push_path(), b)[0], 400, b)
        self.assertEqual(self.call("POST", "/v1/batches/" + BATCH + "/leads", body)[0], 404)  # the single-tenant route is gone
        self.assertEqual(self.call("POST", self.push_path(ws="0" * 36), body)[0], 400)

    def test_mailboxes_validate_and_never_echo_passwords(self):
        boxes = [
            {"address": "Ann@Send.Climbos.app", "cap": 20, "display": "climbOS outreach", "password": "app-password-1234"},
            {"address": "bo@send.climbos.app", "cap": 0},
        ]
        status, result = self.call("PUT", "/v1/mailboxes", {"mailboxes": boxes})
        self.assertEqual(status, 200)
        self.assertNotIn("app-password", json.dumps(result))
        _, given = self.engine.calls[-1]
        self.assertEqual(given[0]["address"], "ann@send.climbos.app")
        self.assertEqual(given[0]["password"], "app-password-1234")
        self.assertNotIn("password", given[1])
        bad = [
            {"mailboxes": [{"address": "nope", "cap": 1}]},
            {"mailboxes": [{"address": "a@b.co", "cap": -1}]},
            {"mailboxes": [{"address": "a@b.co", "cap": True}]},
            {"mailboxes": [{"address": "a@b.co", "cap": 1}, {"address": "A@b.co", "cap": 2}]},
            {"mailboxes": [{"address": "a@b.co", "cap": 1, "smtp_host": "smtp.example.com/evil"}]},
            {"mailboxes": [{"address": "a@b.co", "cap": 1, "smtp_port": 70000}]},
            {"mailboxes": "a@b.co"},
        ]
        for b in bad:
            self.assertEqual(self.call("PUT", "/v1/mailboxes", b)[0], 400, b)
        self.assertEqual(self.call("POST", "/v1/mailboxes", {"mailboxes": []})[0], 404)

    def test_stop_send_results_are_per_workspace(self):
        stop = {"leads": [{"lead_id": LEAD, "batch_id": BATCH, "email": "a@b.co", "suppress": True}]}
        self.assertEqual(self.call("POST", f"/v1/workspaces/{WS}/stop", stop), (200, {"stopped": 1}))
        self.assertEqual(self.engine.calls[-1][1], WS)
        self.assertEqual(self.engine.calls[-1][2][0]["suppress"], True)
        self.assertEqual(self.call("POST", "/v1/send", {}), (200, {"opened": 1}))
        status, body = self.call("POST", f"/v1/workspaces/{OTHER_WS}/results", {"lead_ids": [LEAD]})
        self.assertEqual((status, body["leads"][0]["lead_id"]), (200, LEAD))
        self.assertEqual(self.engine.calls[-1][1], OTHER_WS)
        self.assertEqual(self.call("POST", f"/v1/workspaces/{WS}/results", {"lead_ids": ["x"]})[0], 400)
        self.assertEqual(self.call("POST", "/v1/results", {"lead_ids": [LEAD]})[0], 404)


class EngineHelpersTest(unittest.TestCase):
    def test_worded_stop_in_the_new_text_only(self):
        self.assertTrue(asked_to_stop("Please remove me from your list"))
        self.assertTrue(asked_to_stop("STOP"))
        self.assertTrue(asked_to_stop("Don't email me again."))
        self.assertFalse(asked_to_stop("Sounds good, can we talk Tuesday?\n\nOn Mon, Ann wrote:\n> reply stop to opt out"))
        self.assertEqual(new_text("Yes\n> quoted"), "Yes")

    def test_sequence_folders_are_namespaced_per_workspace(self):
        name = folder_name(WS, BATCH)
        self.assertEqual(name, f"climbos-{WS}--{BATCH}")
        self.assertEqual(parse_folder(name), (WS, BATCH))
        self.assertIsNone(parse_folder("climbos-" + BATCH))
        self.assertIsNone(parse_folder("cold"))
        self.assertTrue(name.startswith(workspace_prefix(WS)))
        self.assertFalse(name.startswith(workspace_prefix(OTHER_WS)))
        for bad in (("../etc", BATCH), (WS, "../etc"), ("", BATCH)):
            with self.assertRaises(BridgeError):
                folder_name(*bad)
        with self.assertRaises(BridgeError):
            workspace_prefix("climbos")
        files = step_files([3, 5])
        self.assertEqual(sorted(files), ["E0-opener.email.j2", "E1-3d-follow-up.email.j2", "E2-5d-follow-up.email.j2"])
        self.assertTrue(files["E0-opener.email.j2"].startswith("Subject: {{ climbos_subject }}\n\n"))

    def test_display_names(self):
        self.assertEqual(from_header("Ann at Acme via climbOS", "box@send.climbos.app"), "Ann at Acme via climbOS <box@send.climbos.app>")
        self.assertEqual(from_header('Smith, "Ann"', "box@send.climbos.app"), '"Smith, \\"Ann\\"" <box@send.climbos.app>')
        self.assertEqual(from_header("", "box@send.climbos.app"), "box@send.climbos.app")
        self.assertEqual(clean_display("Ann\r\nBcc: x@y.z"), "Ann Bcc: x@y.z")
        self.assertEqual(len(clean_display("a" * 500)), 160)

    def test_caps_fail_closed(self):
        self.assertEqual(effective_cap(40, 20), 20)
        self.assertEqual(effective_cap(5, 20), 5)
        self.assertEqual(effective_cap(40, 0), 0)
        self.assertEqual(effective_cap(40, None), 0)

    def test_pool_file_round_trip(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "climbos-pool.json"
            self.assertEqual(read_pool(path), {})
            write_pool(path, {"a@b.co": {"cap": 10, "display": "climbOS"}})
            self.assertEqual(read_pool(path), {"a@b.co": {"cap": 10, "display": "climbOS"}})
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            path.write_text('{"boxes": {"A@B.co": {"cap": true}, "c@d.co": {"cap": 3}}}')
            self.assertEqual(read_pool(path), {"c@d.co": {"cap": 3, "display": ""}})
            path.write_text("not json")
            self.assertEqual(read_pool(path), {})


if __name__ == "__main__":
    unittest.main()
