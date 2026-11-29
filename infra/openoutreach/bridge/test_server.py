"""Tests for the bridge's HTTP layer and the pure parts of engine.py.

Standard library only; OpenOutSend is replaced by a fake engine, so this runs
anywhere: `python3 -m unittest discover -s infra/openoutreach/bridge`.
"""
import json
import sys
import tempfile
import threading
import types
import unittest
from unittest import mock
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from engine import (
    BridgeError,
    HoldStore,
    OutsendEngine,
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

    def hold(self, ws, reason):
        self.calls.append(("hold", ws, reason))
        return {"workspace_id": ws, "held": True, "reason": reason, "since": "2026-11-29T00:00:00+00:00", "stopped_deals": 2}

    def release(self, ws):
        self.calls.append(("release", ws))
        return {"workspace_id": ws, "held": False, "resumed_deals": 2}

    def hold_state(self, ws):
        self.calls.append(("hold_state", ws))
        return {"workspace_id": ws, "held": False, "reason": None, "since": None}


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
            ("GET", f"/v1/workspaces/{WS}/hold"),
            ("POST", f"/v1/workspaces/{WS}/hold"),
            ("DELETE", f"/v1/workspaces/{WS}/hold"),
        ]
        for method, path in routes:
            body = None if method in ("GET", "DELETE") else {}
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

    def test_hold_routes(self):
        status, body = self.call("POST", f"/v1/workspaces/{WS}/hold", {"reason": "Outreach paused\r\nin climbOS"})
        self.assertEqual((status, body["held"], body["stopped_deals"]), (200, True, 2))
        self.assertEqual(self.engine.calls[-1], ("hold", WS, "Outreach paused in climbOS"))
        self.assertEqual(self.call("POST", f"/v1/workspaces/{WS}/hold", {})[0], 200)
        self.assertEqual(self.engine.calls[-1], ("hold", WS, "held by climbOS"))
        self.assertEqual(self.call("GET", f"/v1/workspaces/{WS}/hold")[1]["workspace_id"], WS)
        self.assertEqual(self.call("DELETE", f"/v1/workspaces/{WS}/hold"), (200, {"workspace_id": WS, "held": False, "resumed_deals": 2}))
        self.assertEqual(self.engine.calls[-1], ("release", WS))
        n = len(self.engine.calls)
        self.assertEqual(self.call("POST", f"/v1/workspaces/{WS}/hold", {"reason": "x" * 201})[0], 400)
        self.assertEqual(self.call("POST", f"/v1/workspaces/{'0' * 36}/hold", {})[0], 400)
        self.assertEqual(self.call("PUT", f"/v1/workspaces/{WS}/hold", {})[0], 405)
        self.assertEqual(self.call("DELETE", "/v1/send")[0], 405)
        self.assertEqual(len(self.engine.calls), n)


# ── the real engine against a fake OpenOutSend ───────────────


class FakeQuerySet:
    def __init__(self, items):
        self.items = list(items)

    @staticmethod
    def _match(item, lookup, value):
        parts = lookup.split("__")
        op = parts[-1] if parts[-1] in ("startswith", "in", "iexact") else "exact"
        if op != "exact":
            parts = parts[:-1]
        v = item
        for part in parts:
            v = getattr(v, part)
        if op == "startswith":
            return str(v).startswith(value)
        if op == "in":
            return v in list(value)
        if op == "iexact":
            return str(v).lower() == str(value).lower()
        return v == value

    def filter(self, **kw):
        return FakeQuerySet(i for i in self.items if all(self._match(i, k, v) for k, v in kw.items()))

    def values_list(self, field, flat=False):
        return [getattr(i, field) for i in self.items]

    def update(self, **kw):
        for i in self.items:
            for k, v in kw.items():
                setattr(i, k, v)
        return len(self.items)

    def order_by(self, field):
        name = field.lstrip("-")
        return FakeQuerySet(sorted(self.items, key=lambda i: getattr(i, name), reverse=field.startswith("-")))

    def first(self):
        return self.items[0] if self.items else None


class FakeDeal:
    store: list = []

    class objects:
        @staticmethod
        def filter(**kw):
            return FakeQuerySet(FakeDeal.store).filter(**kw)

    def __init__(self, id, ws, lead_id, email, stop=False, batch=BATCH):
        self.id, self.stop, self.updated_at = id, stop, id
        self.sequence = folder_name(ws, batch)
        self.lead = types.SimpleNamespace(lead_id=lead_id, email=email)


def fake_openoutsend(sequences_dir: Path, passes: list):
    def ingest(stream, sequence):
        for line in stream.getvalue().splitlines():
            rec = json.loads(line)
            for d in FakeDeal.store:
                if d.sequence == sequence and d.lead.lead_id == rec["lead_id"] and rec.get("stop"):
                    d.stop = True

    def run_send_pass(*args, **kwargs):
        # What a real pass could send: every deal without the stop flag.
        passes.append(sorted(d.id for d in FakeDeal.store if not d.stop))
        return types.SimpleNamespace(mirrored=0, opened=0, stepped=0, gave_up=0, undeliverable=0, failed=0, holding="")

    def mod(name, **attrs):
        m = types.ModuleType(name)
        m.__dict__.update(attrs)
        return m

    return {
        "django": mod("django"),
        "django.db": mod("django.db", close_old_connections=lambda: None),
        "openoutsend": mod("openoutsend"),
        "openoutsend.core": mod("openoutsend.core"),
        "openoutsend.core.sequences": mod("openoutsend.core.sequences", key=lambda path: Path(path).name, operator_dir=lambda: sequences_dir),
        "openoutsend.core.agent_draft": mod("openoutsend.core.agent_draft", OFF="off"),
        "openoutsend.first_run": mod("openoutsend.first_run", check_ready=lambda **kw: None),
        "openoutsend.send_pass": mod("openoutsend.send_pass", run_send_pass=run_send_pass),
        "openoutsend.leads": mod("openoutsend.leads"),
        "openoutsend.leads.models": mod("openoutsend.leads.models", Deal=FakeDeal, DealState=None, Outcome=None),
        "openoutsend.leads.ingest": mod("openoutsend.leads.ingest", ingest=ingest),
        "openoutsend.leads.suppression": mod("openoutsend.leads.suppression", suppress_email=lambda *a, **k: None, is_suppressed=lambda e: False),
    }


LEAD2 = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee"
LEAD3 = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee"


class EngineHoldTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        seq = root / "home" / "sequences"
        seq.mkdir(parents=True)
        (seq / folder_name(WS, BATCH)).mkdir()
        self.passes = []
        self.modules = mock.patch.dict(sys.modules, fake_openoutsend(seq, self.passes))
        self.modules.start()
        FakeDeal.store = [
            FakeDeal(1, WS, LEAD, "ann@a.co"),
            FakeDeal(2, WS, LEAD2, "bo@a.co"),
            FakeDeal(3, WS, LEAD3, "cy@a.co", stop=True),  # stopped for real before any hold
            FakeDeal(4, OTHER_WS, LEAD, "dee@b.co"),
        ]
        self.engine = OutsendEngine(root / "home")
        self.engine._honour_worded_stops = lambda: 0

    def tearDown(self):
        self.modules.stop()
        self.tmp.cleanup()

    def stopped(self):
        return {d.id: d.stop for d in FakeDeal.store}

    def test_hold_blocks_sends_for_that_workspace_only(self):
        r = self.engine.hold(WS, "Outreach paused in climbOS")
        self.assertEqual((r["held"], r["stopped_deals"]), (True, 2))
        self.assertEqual(self.stopped(), {1: True, 2: True, 3: True, 4: False})
        # A deal that reached the store after the hold is stopped before the pass runs.
        FakeDeal.store.append(FakeDeal(5, WS, "dddddddd-bbbb-4ccc-8ddd-eeeeeeeeeeee", "ed@a.co"))
        out = self.engine.send()
        self.assertEqual(self.passes, [[4]])
        self.assertEqual((out["held_workspaces"], out["newly_held_deals"]), (1, 1))
        with self.assertRaises(BridgeError) as e:
            self.engine.push(WS, BATCH, "Ann", [], [{"lead_id": LEAD, "email": "ann@a.co", "climbos_subject": "Hi", "climbos_bodies": ["a"]}])
        self.assertEqual(e.exception.status, 409)
        self.assertEqual(self.engine._held_workspace_for("ann@a.co"), WS)
        self.assertIsNone(self.engine._held_workspace_for("dee@b.co"))

    def test_release_resumes_only_what_the_hold_stopped(self):
        self.engine.hold(WS, "paused")
        # Stopped for real while held (a cancelled batch): stays stopped after release.
        self.engine.stop(WS, [{"lead_id": LEAD2, "batch_id": BATCH, "email": "bo@a.co", "suppress": False}], "cancelled")
        r = self.engine.release(WS)
        self.assertEqual((r["held"], r["resumed_deals"]), (False, 1))
        self.assertEqual(self.stopped(), {1: False, 2: True, 3: True, 4: False})
        self.engine.send()
        self.assertEqual(self.passes, [[1, 4]])
        self.assertEqual(self.engine.hold_state(WS)["held"], False)

    def test_hold_and_release_are_idempotent_and_persisted(self):
        first = self.engine.hold(WS, "paused")
        again = self.engine.hold(WS, "approval no longer matches")
        self.assertEqual(again["since"], first["since"])
        self.assertEqual(again["stopped_deals"], 0)
        state = self.engine.hold_state(WS)
        self.assertEqual((state["held"], state["reason"]), (True, "approval no longer matches"))
        # A restarted bridge reads the hold back.
        reread = HoldStore(self.engine.holds.path)
        self.assertEqual(reread.get(WS)["deals"], [1, 2])
        self.assertEqual(self.engine.holds.path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.engine.release(WS)["resumed_deals"], 2)
        self.assertEqual(self.engine.release(WS), {"workspace_id": WS, "held": False, "resumed_deals": 0})
        self.assertEqual(self.stopped(), {1: False, 2: False, 3: True, 4: False})
        with self.assertRaises(BridgeError):
            self.engine.hold("../etc", "x")

    def test_hold_file_round_trip_ignores_junk(self):
        path = Path(self.tmp.name) / "holds.json"
        self.assertEqual(HoldStore(path).holds, {})
        path.write_text(json.dumps({"holds": {WS: {"reason": "r", "since": "s", "deals": [2, 1, True, "x"]}, "nope": {}}}))
        self.assertEqual(HoldStore(path).holds, {WS: {"reason": "r", "since": "s", "deals": [1, 2]}})
        path.write_text("not json")
        self.assertEqual(HoldStore(path).holds, {})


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
