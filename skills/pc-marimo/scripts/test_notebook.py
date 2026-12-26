"""Offline tests. Run with python3 -B -m unittest discover -s skills/pc-marimo/scripts."""

import http.client
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import login
import notebook


class NotebookTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        home = Path(tmp.name).resolve()
        self.enter_patch(patch.dict(os.environ, HOME=str(home)))
        self.root = home / "project"
        self.manifest = self.root / ".paper-craft/notebooks.json"
        self.manifest.parent.mkdir(parents=True)
        subprocess.run(["git", "init", "-q"], cwd=self.root, check=True)
        self.entry = {"id": "pca", "path": "group A/data.py", "title": "PCA"}
        self.path = self.root / self.entry["path"]
        self.path.parent.mkdir()
        self.path.write_bytes(b"original")
        self.register(self.entry)

    def enter_patch(self, change):
        self.addCleanup(change.stop)
        return change.start()

    def register(self, *entries):
        self.manifest.write_text(json.dumps({"version": 1, "notebooks": entries}))

    def run_cli(self, *args):
        return subprocess.run(
            [sys.executable, notebook.__file__, *args],
            check=False,
            cwd=self.root,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=10,
        )

    def test_catalog_enforces_registration_before_workload(self):
        self.assertEqual(self.run_cli("check").returncode, 0)
        other = self.root / "data.py"
        other.write_bytes(b"")
        self.assertIn("Unregistered", self.run_cli("edit", "data.py").stderr)
        self.register(self.entry, dict(self.entry, path="data.py"))
        self.assertIn("duplicate id", self.run_cli("check").stderr)
        self.register(self.entry, dict(self.entry, path="data.py", id="b"))
        self.assertIn("relative path", self.run_cli("run").stderr)
        other.unlink()
        other.symlink_to(self.path)
        self.assertIn("Symlink", self.run_cli("check").stderr)

    def test_search_distinguishes_matching_filenames_before_launch(self):
        second = dict(self.entry, id="b", path="group B/data.py")
        with (
            patch("sys.stdin.isatty", return_value=True),
            patch("builtins.input", return_value="grb"),
        ):
            self.assertEqual(notebook.select([self.entry, second], None), second)

    def test_multiple_saves_conflict_and_recovery(self):
        backend = self.enter_patch(patch.object(notebook, "Backend")).return_value
        backend.start.return_value = 6001
        backend.remote = True
        backend.alive.return_value = True
        backend.pull.side_effect = [b"save1", b"save2", b"remote", b"remote"]
        self.enter_patch(patch.object(notebook, "open_browser"))
        pause = self.enter_patch(patch.object(notebook.time, "sleep"))
        observed = []

        def local_change(_):
            observed.append(self.path.read_bytes())
            if len(observed) == 3:
                self.path.write_bytes(b"local")

        pause.side_effect = local_change
        session = notebook.Session(self.root, self.entry, "edit")
        with self.assertRaisesRegex(RuntimeError, "Preserved local"):
            session.serve()
        self.assertEqual(observed, [b"original", b"save1", b"save2"])
        self.assertEqual(self.path.read_bytes(), b"local")
        self.assertEqual(next(session.home.glob("conflict-*")).read_bytes(), b"remote")
        backend.finish.assert_not_called()
        self.assertTrue(session.record.exists())
        self.path.write_bytes(b"remote")
        backend.pull.side_effect = None
        backend.pull.return_value = b"remote"
        pause.side_effect = KeyboardInterrupt
        notebook.Session(self.root, self.entry, "edit").serve()
        self.assertFalse(session.record.exists())
        self.assertFalse(session.key.exists())
        self.assertEqual(backend.finish.call_count, 2)

    def test_lost_tunnel_reattaches_without_starting_twice(self):
        backend = self.enter_patch(patch.object(notebook, "Backend")).return_value
        backend.start.return_value = 6001
        backend.reconnect.return_value = 6002
        backend.remote = True
        backend.alive.return_value = False
        backend.pull.return_value = b"saved"
        browser = self.enter_patch(patch.object(notebook, "open_browser"))
        pause = self.enter_patch(patch.object(notebook.time, "sleep"))
        with self.assertRaises(ConnectionError):
            notebook.Session(self.root, self.entry, "edit").serve()
        backend.stop.assert_not_called()
        pause.side_effect = KeyboardInterrupt
        notebook.Session(self.root, self.entry, "edit").serve()
        self.assertEqual([c.args[0] for c in browser.call_args_list], [6001, 6002])
        backend.start.assert_called_once()
        self.assertEqual(self.path.read_bytes(), b"saved")

    def test_concurrent_previews_keep_separate_ownership_and_allow_edit(self):
        backend = self.enter_patch(patch.object(notebook, "Backend")).return_value
        backend.remote = False
        backend.start.side_effect = [6001, 6002, 6003]
        self.enter_patch(patch.object(notebook, "open_browser"))
        pause = self.enter_patch(patch.object(notebook.time, "sleep"))
        outer = notebook.Session(self.root, self.entry, "run")

        def preview_open(_):
            pause.side_effect = KeyboardInterrupt
            for mode in ("run", "edit"):
                other = notebook.Session(self.root, self.entry, mode)
                other.serve()
                self.assertNotEqual(other.home, outer.home)
                self.assertFalse(other.record.exists())
                self.assertTrue(outer.record.exists())
            raise KeyboardInterrupt

        pause.side_effect = preview_open
        outer.serve()
        self.assertFalse(outer.record.exists())
        self.assertEqual(backend.stop.call_count, 3)

    def test_draft_recovered_after_move_then_interrupted_start_closes(self):
        backend = self.enter_patch(patch.object(notebook, "Backend")).return_value
        backend.remote = True
        backend.start.side_effect = [6001, KeyboardInterrupt]
        backend.alive.return_value = False
        backend.pull.side_effect = [b"saved", None]
        self.enter_patch(patch.object(notebook, "open_browser"))
        self.enter_patch(patch.object(notebook.time, "sleep"))
        with self.assertRaises(ConnectionError):
            notebook.Session(self.root, self.entry, "edit").serve()
        moved = self.path.rename(self.root / "moved.py")
        self.entry["path"] = "moved.py"
        session = notebook.Session(self.root, self.entry, "edit")
        with self.assertRaises(KeyboardInterrupt):
            session.serve()
        self.assertEqual(moved.read_bytes(), b"saved")
        self.assertEqual(backend.stop.call_count, 2)
        self.assertFalse(session.record.exists())
        backend.reconnect.assert_not_called()

    def test_cookie_handoff_never_passes_token_to_browser(self):
        claims = []
        done = threading.Event()

        def browser(url):
            parsed = urlsplit(url)
            conn = http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=3)
            try:
                conn.request("GET", parsed.path)
                response = conn.getresponse()
                claims.append(
                    (
                        url,
                        response.getheader("Location"),
                        response.getheader("Set-Cookie"),
                    )
                )
            finally:
                conn.close()
                done.set()

        cookie = "session_6001=signed; HttpOnly; Path=/"
        with (
            patch.object(login, "authenticate", return_value=cookie),
            patch("webbrowser.open", browser),
        ):
            login.open_browser(6001, "private-token")
        self.assertTrue(done.wait(3))
        self.assertNotIn("private-token", claims[0][0])
        self.assertEqual(claims[0][1:], ("http://127.0.0.1:6001/", cookie))
