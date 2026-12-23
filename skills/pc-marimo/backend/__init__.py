"""Bind one project to an approved notebook execution backend."""

import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import time

PC = Path(__file__).resolve().parents[3]


def _workspace(root, *args):
    command = [
        "node",
        "--import",
        str(PC / "node_modules/tsx/dist/loader.mjs"),
        str(PC / "packages/workspace/src/cli.ts"),
        *args,
        "--repo-dir",
        str(root),
    ]
    result = subprocess.run(command, cwd=root, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError(result.stderr.strip() or "Workspace operation failed")
    return json.loads(result.stdout)


def _port():
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        return listener.getsockname()[1]


def _identity(pid):
    result = subprocess.run(
        ["ps", "-p", str(pid), "-o", "pgid=,lstart="],
        capture_output=True,
        text=True,
        env=dict(os.environ, LC_ALL="C"),
    )
    return result.stdout.strip()


class _Local:
    def __init__(self, root):
        self.root = root
        self.process = None

    def start(self, entry, mode, token, state, save, plan):
        receipt = _workspace(self.root, "runtime", "acquire", "--environment", "explore")
        state["lease"] = receipt["token"]
        save()
        port = state["port"] = _port()
        args = [
            "pixi",
            "run",
            "--as-is",
            "--manifest-path",
            receipt["manifest_path"],
            "-e",
            "explore",
            "-x",
            "marimo",
            "-q",
            mode,
            "--headless",
            "--no-sandbox",
            "--token",
            "--token-password-file",
            "-",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            str(self.root / entry["path"]),
        ]
        self.process = subprocess.Popen(
            args, cwd=self.root, stdin=subprocess.PIPE, start_new_session=True, stdout=subprocess.DEVNULL
        )
        pid = self.process.pid
        state.update(pid=pid, identity=_identity(pid))
        save()
        with self.process.stdin as stream:
            stream.write((token + "\n").encode())
        return port

    def alive(self, state):
        if self.process is not None:
            self.process.poll()
        pid = state.get("pid")
        if not pid:
            return False
        if self.process is not None and self.process.returncode is None:
            return True
        try:
            os.killpg(pid, 0)
        except ProcessLookupError:
            return False
        if not state.get("identity") or _identity(pid) != state["identity"]:
            raise RuntimeError("Cannot verify notebook process group. Reconcile it before retrying.")
        return True

    def reconnect(self, state, save):
        return state["port"] if self.alive(state) else None

    def stop(self, state):
        if self.alive(state):
            try:
                os.killpg(state["pid"], signal.SIGTERM)
            except ProcessLookupError:
                pass
            for _ in range(100):
                if self.process is not None:
                    self.process.poll()
                try:
                    os.killpg(state["pid"], 0)
                except ProcessLookupError:
                    break
                time.sleep(0.1)
            else:
                raise RuntimeError("Notebook process group still active. Runtime retained.")
        if state.get("lease"):
            _workspace(
                self.root, "runtime", "release", "--environment", "explore", "--token", state["lease"]
            )
            state.clear()


def _load_adapter(root, route):
    skill = Path(route["platform_skill"]).parent
    path = skill / "scripts/notebook_backend.py"
    if not path.exists():
        path = root / "scripts/notebook_backend.py"
    if not path.is_file():
        raise RuntimeError(
            "No CPU notebook adapter. Run /pc-config to provision scripts/notebook_backend.py."
        )
    spec = importlib.util.spec_from_file_location("pc_notebook_adapter", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.Adapter(root, route), str(path.resolve())


class Backend:
    def __init__(self, root):
        self.root = Path(root).resolve()
        config = _workspace(self.root, "compute", "resolve")
        self.remote = bool(config["routes"]["cpu"])
        if self.remote:
            self.route = _workspace(self.root, "compute", "resolve", "--route", "cpu")
            self.driver, path = _load_adapter(self.root, self.route)
        else:
            if config["backends"] or (self.root / ".paper-craft/compute.md").exists():
                raise RuntimeError(
                    "CPU route is missing. Refusing local execution in a managed remote project."
                )
            self.route, path = None, None
            self.driver = _Local(self.root)
        binding = json.dumps([str(self.root), self.route, path], sort_keys=True)
        self.binding = hashlib.sha256(binding.encode()).hexdigest()

    def _check(self, state):
        if state and state.get("binding") != self.binding:
            raise RuntimeError("Session backend changed. Restore its original route for recovery.")

    def start(self, entry, mode, token, state, save):
        if state:
            raise RuntimeError("Resolve previous notebook state before starting")
        plan = None
        if self.remote and self.route["transport"] == "ssh":
            plan = _workspace(self.root, "remote-plan", "--route", "cpu", "--checkout", str(self.root))
            if plan["backend"] != self.route:
                raise RuntimeError("CPU route changed while preparing notebook")
            staged = Path(plan["staging_manifest_path"]).read_text().splitlines()
            if not {entry["path"], "pixi.lock", "pixi.toml"}.issubset(staged):
                raise RuntimeError("Notebook or Pixi files excluded from the remote staging manifest")
        state["binding"] = self.binding
        save()
        port = self.driver.start(entry, mode, token, state, save, plan)
        return self._check_port(port)

    @staticmethod
    def _check_port(port):
        if type(port) is not int or not 0 < port < 65536:
            raise RuntimeError("Expected a loopback port from the notebook adapter")
        return port

    def reconnect(self, state, save):
        self._check(state)
        port = self.driver.reconnect(state, save)
        return None if port is None else self._check_port(port)

    def alive(self, state):
        self._check(state)
        return self.driver.alive(state)

    def stop(self, state):
        self._check(state)
        if state:
            self.driver.stop(state)

    def pull(self, state):
        self._check(state)
        if state and self.remote:
            return self.driver.pull(state)

    def finish(self, state):
        self._check(state)
        if state and self.remote:
            self.driver.finish(state)
