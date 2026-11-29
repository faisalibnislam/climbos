"""Tests for the bridge's HTTP layer and the pure parts of engine.py.

Standard library only; OpenOutSend is replaced by a fake engine, so this runs
anywhere: `python3 -m unittest discover -s infra/openoutreach/bridge`.
"""
import json
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer

from engine import asked_to_stop, folder_name, new_text, step_files, BridgeError
from server import make_handler

TOKEN = "t" * 40
BATCH = "11111111-2222-4333-8444-555555555555"
LEAD = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"


class FakeEngine:
    def __init__(self):
        self.calls = []

    def health(self):
        self.calls.append("health")
        return {"ok": True, "ready": True, "missing": []}

    def push(self, batch_id, days, leads):
        self.calls.append(("push", batch_id, days, leads))
        return {"stored": [l["lead_id"] for l in leads], "suppressed": [], "skipped": []}

    def stop(self, leads, reason):
        self.calls.append(("stop", leads, reason))
        return {"stopped": len(leads)}

    def send(self):
        self.calls.append("send")
        return {"opened": 1}

    def results(self, ids):
        self.calls.append(("results", ids))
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

    def test_healthz_needs_no_token_and_says_nothing(self):
        self.assertEqual(self.call("GET", "/healthz", token=None), (200, {"ok": True}))
        self.assertEqual(self.engine.calls, [])

    def test_every_v1_route_needs_the_token(self):
        for method, path in [("GET", "/v1/health"), ("POST", "/v1/send"), ("POST", "/v1/results"), ("POST", f"/v1/batches/{BATCH}/leads")]:
            self.assertEqual(self.call(method, path, {} if method == "POST" else None, token=None)[0], 401)
            self.assertEqual(self.call(method, path, {} if method == "POST" else None, token="x" * 40)[0], 401)
        self.assertEqual(self.engine.calls, [])

    def test_push_validates_and_normalises(self):
        status, body = self.call("POST", f"/v1/batches/{BATCH}/leads", {"follow_up_days": [3], "leads": [self.lead()]})
        self.assertEqual((status, body["stored"]), (200, [LEAD]))
        _, batch, days, leads = self.engine.calls[-1]
        self.assertEqual((batch, days, leads[0]["email"]), (BATCH, [3], "ann@smile.co.uk"))
        bad = [
            {"follow_up_days": [0], "leads": [self.lead()]},
            {"follow_up_days": [3, 4, 5], "leads": [self.lead()]},
            {"follow_up_days": [3], "leads": [self.lead(climbos_bodies=["only one"])]},
            {"follow_up_days": [3], "leads": [self.lead(climbos_subject="two\nlines")]},
            {"follow_up_days": [3], "leads": [self.lead(lead_id="not-a-uuid")]},
            {"follow_up_days": [3], "leads": [self.lead(email="nobody")]},
            {"follow_up_days": [3], "leads": []},
        ]
        for b in bad:
            self.assertEqual(self.call("POST", f"/v1/batches/{BATCH}/leads", b)[0], 400, b)
        self.assertEqual(self.call("POST", "/v1/batches/nope/leads", {})[0], 404)

    def test_stop_send_results(self):
        self.assertEqual(self.call("POST", "/v1/stop", {"leads": [{"lead_id": LEAD, "batch_id": BATCH, "email": "a@b.co", "suppress": True}]}), (200, {"stopped": 1}))
        self.assertEqual(self.engine.calls[-1][1][0]["suppress"], True)
        self.assertEqual(self.call("POST", "/v1/send", {}), (200, {"opened": 1}))
        self.assertEqual(self.call("POST", "/v1/results", {"lead_ids": [LEAD]})[1]["leads"][0]["lead_id"], LEAD)
        self.assertEqual(self.call("POST", "/v1/results", {"lead_ids": ["x"]})[0], 400)


class EngineHelpersTest(unittest.TestCase):
    def test_worded_stop_in_the_new_text_only(self):
        self.assertTrue(asked_to_stop("Please remove me from your list"))
        self.assertTrue(asked_to_stop("STOP"))
        self.assertTrue(asked_to_stop("Don't email me again."))
        self.assertFalse(asked_to_stop("Sounds good, can we talk Tuesday?\n\nOn Mon, Ann wrote:\n> reply stop to opt out"))
        self.assertEqual(new_text("Yes\n> quoted"), "Yes")

    def test_sequence_folder(self):
        self.assertEqual(folder_name(BATCH), "climbos-" + BATCH)
        with self.assertRaises(BridgeError):
            folder_name("../etc")
        files = step_files([3, 5])
        self.assertEqual(sorted(files), ["E0-opener.email.j2", "E1-3d-follow-up.email.j2", "E2-5d-follow-up.email.j2"])
        self.assertTrue(files["E0-opener.email.j2"].startswith("Subject: {{ climbos_subject }}\n\n"))


if __name__ == "__main__":
    unittest.main()
