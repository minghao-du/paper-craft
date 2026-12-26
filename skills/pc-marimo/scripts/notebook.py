"""Foreground project notebook launcher. Run from the primary checkout."""

import argparse
import fcntl
import hashlib
import json
import os
import secrets
import signal
import sys
import tempfile
import time
from itertools import chain, count
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend import Backend

from catalog import catalog, primary, regular, select
from login import open_browser


def digest(data):
    return hashlib.sha256(data).hexdigest()


def replace(path, data, mode=0o600, expected=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        staged = Path(temp.name)
        try:
            temp.write(data)
            temp.flush()
            os.fsync(temp.fileno())
            os.fchmod(temp.fileno(), mode)
            if expected is not None and (
                path.is_symlink() or digest(path.read_bytes()) != expected
            ):
                return
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


class Session:
    def __init__(self, root, entry, mode):
        self.root = root
        self.entry = entry
        self.mode = mode
        self.backend = Backend(root)
        project = digest(os.fsencode(root))
        self.base = (
            Path.home().resolve() / ".local/state/pc-marimo" / project / entry["id"]
        )
        self.use_slot(mode)
        self.state = {}
        self.driver = {}

    def use_slot(self, name):
        self.home = self.base / name
        self.home.mkdir(mode=0o700, parents=True, exist_ok=True)
        if self.home.resolve() != self.home or self.home.stat().st_mode & 0o077:
            raise RuntimeError(f"Expected private session directory: {self.home}")
        self.record = self.home / "session.json"
        self.key = self.home / "token"

    def claim(self):
        # Recover orphaned previews first. Each live preview owns its own slot.
        slots = ["edit"]
        if self.mode == "run":
            pending = [
                p.name for p in self.base.glob("run*") if (p / "session.json").exists()
            ]
            slots = chain(pending, ["run"], (f"run-{i}" for i in count(2)))
        for name in slots:
            self.use_slot(name)
            owner = (self.home / "owner").open("a")
            try:
                fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                owner.close()
                continue
            return owner
        return None

    def save(self):
        replace(self.record, json.dumps(self.state).encode())

    def sync(self, recovering=False):
        if self.mode != "edit" or not self.backend.remote:
            return
        data = self.backend.pull(self.driver)
        if data is None:
            return
        incoming = digest(data)
        if incoming == self.state["baseline"]:
            return
        rel = self.entry["path"]
        try:
            path = regular(self.root, rel)
            local = digest(path.read_bytes())
        except (ValueError, OSError):
            local = None
        if local == self.state["baseline"]:
            regular(self.root, rel)
            replace(path, data, path.stat().st_mode & 0o777, expected=local)
            local = digest(path.read_bytes())
        if local != incoming:
            copy = self.home / f"conflict-{incoming}.py"
            replace(copy, data)
            if recovering and local is not None and sys.stdin.isatty():
                print(f"Remote copy: {copy}")
                if (
                    input(
                        f"Use resolved local {rel} for the next session? [y/N] "
                    ).lower()
                    == "y"
                ):
                    return
            raise RuntimeError(
                f"Preserved local {rel} and incoming {copy}. Reconcile before reopening. "
                "Merge the files and retry interactively or accept the incoming file locally."
            )
        self.state["baseline"] = incoming
        self.save()

    def close(self, recovering=False):
        # A stopped editor may have completed another save since our last poll.
        self.state["closing"] = True
        self.save()
        self.backend.stop(self.driver)
        self.save()
        self.sync(recovering)
        self.backend.finish(self.driver)
        self.record.unlink()
        self.key.unlink(missing_ok=True)

    def open(self):
        if self.record.exists():
            self.state = json.loads(self.record.read_text())
            self.driver = self.state["backend"]
            if (
                self.mode == "edit"
                and self.state.get("port")
                and not self.state.get("closing")
                and self.entry["path"] == self.state["path"]
                and self.key.exists()
            ):
                port = self.backend.reconnect(self.driver, self.save)
                if port is not None:
                    self.state["port"] = port
                    self.save()
                    return
            self.close(recovering=True)
        token = secrets.token_hex(32)
        replace(self.key, token.encode())
        self.driver = {}
        path = self.entry["path"]
        self.state = {
            "path": path,
            "backend": self.driver,
            "baseline": digest(regular(self.root, path).read_bytes()),
        }
        self.save()
        try:
            self.state["port"] = self.backend.start(
                self.entry, self.mode, token, self.driver, self.save
            )
            self.save()
        except BaseException:
            self.close()
            raise

    def serve(self):
        owner = self.claim()
        if owner is None:
            if self.mode == "edit" and self.record.exists():
                active = json.loads(self.record.read_text())
                if (
                    active.get("port")
                    and not active.get("closing")
                    and active["path"] == self.entry["path"]
                    and self.backend.alive(active["backend"])
                ):
                    open_browser(active["port"], self.key.read_text())
                    print("The original terminal still owns this editor.")
                    return
            raise RuntimeError(
                "This session is already managed by another terminal."
            ) from None
        with owner:
            self.open()
            try:
                open_browser(self.state["port"], self.key.read_text())
                print("Press Ctrl+C to close this session.", flush=True)
                while True:
                    time.sleep(2)
                    if not self.backend.alive(self.driver):
                        if self.backend.remote:
                            raise ConnectionError(
                                "Connection lost. Rerun the command to recover."
                            )
                        break
                    self.sync()
            except KeyboardInterrupt:
                pass
            except ConnectionError:
                # A missing tunnel is not evidence of a stopped remote process.
                raise
            except Exception:
                self.close()
                raise
            self.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["run", "edit", "check"])
    parser.add_argument(
        "path", nargs="?", help="registered project-relative notebook path"
    )
    args = parser.parse_args()
    root = primary()
    entries = catalog(root)
    if args.mode == "check":
        if args.path:
            parser.error("check takes no path")
        print(f"Valid notebook catalog ({len(entries)} entries)")
        return
    entry = select(entries, args.path)
    print(f"{args.mode}: {entry['title']} [{entry['path']}]", flush=True)
    session = Session(root, entry, args.mode)
    try:
        session.serve()
    except BaseException:
        if session.record.exists():
            print(f"Session recovery state retained at {session.home}", file=sys.stderr)
        raise


if __name__ == "__main__":
    os.umask(0o077)

    def interrupt(signum, frame):
        # Pixi can forward an interrupt already received by the terminal group.
        for sig in (signal.SIGINT, signal.SIGTERM):
            signal.signal(sig, lambda *_: None)
        raise KeyboardInterrupt

    signal.signal(signal.SIGINT, interrupt)
    signal.signal(signal.SIGTERM, interrupt)
    try:
        main()
    except (OSError, ValueError, RuntimeError, EOFError) as exc:
        sys.exit(f"notebook: {exc}")
    except KeyboardInterrupt:
        sys.exit(130)
