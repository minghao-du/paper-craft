"""Run with python3 -m unittest discover -s skills/pc-marimo/backend."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import Backend


class AdapterTest(unittest.TestCase):
    def test_route_plan_and_recovery(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            platform = root / "platform"
            (platform / "scripts").mkdir(parents=True)
            skill = platform / "SKILL.md"
            skill.touch()
            adapter = platform / "scripts/notebook_backend.py"
            adapter.write_text("""
class Adapter:
    def __init__(self, root, route):
        self.name = route["name"]

    def start(self, entry, mode, token, state, save, plan):
        assert plan["backend"]["name"] == self.name
        state["run"] = plan["run_root"]
        state["draft"] = entry["path"]
        save()
        return 45000

    def reconnect(self, state, save):
        return 45001 if state["run"] else None

    def stop(self, state):
        state["run"] = None

    def pull(self, state):
        return state["draft"].encode()

    def finish(self, state):
        del state["draft"]
""")
            config = root / ".paper-craft/workspace-config.json"
            config.parent.mkdir()
            cpu = dict(
                platform_skill=str(skill),
                transport="ssh",
                connection="test",
                remote_workspace="/remote/project",
                use_git=False,
            )
            compute = dict(routes=dict(cpu="demo", gpu=None), backends=dict(demo=cpu), local_checks=[])
            data = dict(
                schema_version="1.0",
                delivery_target="example/project",
                base_remote="origin",
                push_remote="origin",
                base_branch="main",
                worktree_container="../worktrees",
                compute=compute,
            )
            config.write_text(json.dumps(data))
            for name in ("pixi.toml", "pixi.lock", "trusted.py"):
                (root / name).touch()
            state, saved = {}, []

            def save():
                saved.append(json.dumps(state))

            driver = Backend(root)
            self.assertTrue(driver.remote)
            entry = dict(id="entry", title="Demo", path="trusted.py")
            self.assertEqual(driver.start(entry, "edit", "private", state, save), 45000)
            self.assertNotIn("private", saved[-1])
            self.assertTrue(json.loads(saved[-1])["run"].startswith("/remote/project.run."))
            recovered = Backend(root)
            self.assertEqual(recovered.reconnect(state, save), 45001)
            recovered.stop(state)
            self.assertEqual(recovered.pull(state), b"trusted.py")
            cpu["connection"] = "different"
            config.write_text(json.dumps(data))
            with self.assertRaisesRegex(RuntimeError, "backend changed"):
                Backend(root).finish(state)
            recovered.finish(state)
            self.assertNotIn("draft", state)
            compute["routes"]["cpu"] = None
            config.write_text(json.dumps(data))
            with self.assertRaisesRegex(RuntimeError, "Refusing local"):
                Backend(root)
