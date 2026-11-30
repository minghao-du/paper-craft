#!/usr/bin/env python3
"""Publish a completed job's scratch outputs to the configured project root.

Run on the execution host after all writers finish. Source files are never removed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile


def relative(value):
    if (not isinstance(value, str) or not value or "\x00" in value or
            any(part in ("", ".", "..") or part.casefold() == ".git" for part in value.split("/"))):
        raise ValueError(f"Expected a project-relative path: {value!r}")
    return Path(value)


def path_list(request, key):
    values = request.get(key, [])
    if not isinstance(values, list):
        raise ValueError(f"{key} must be a list of relative paths")
    return {relative(value) for value in values}


def covered(path, roots):
    return path in roots or any(parent in roots for parent in path.parents)


def regular_file(path):
    return stat.S_ISREG(path.lstat().st_mode)


def compare(source, target):
    if not regular_file(target) or source.stat().st_size != target.stat().st_size:
        return False
    with source.open("rb") as left, target.open("rb") as right:
        while True:
            chunk = left.read(1024 * 1024)
            if chunk != right.read(1024 * 1024):
                return False
            if not chunk:
                return True


def destination(project, rel, scratch):
    path = project / rel
    if scratch == path or scratch in path.parents or path in scratch.parents:
        raise ValueError(f"Destination overlaps scratch: {rel}")
    for parent in reversed(rel.parents):
        folder = project / parent
        if ((os.path.lexists(folder) and not stat.S_ISDIR(folder.lstat().st_mode)) or
                (folder != project and os.path.lexists(folder / ".git"))):
            raise ValueError(f"Destination parent conflicts: {parent}")
    return path


def publish(source, target):
    target.parent.mkdir(exist_ok=True, parents=True)
    if not os.path.lexists(target):
        # A same-filesystem link publishes complete bytes and refuses an existing name.
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".pc-delivery-") as temp:
            with source.open("rb") as src:
                shutil.copyfileobj(src, temp)
            temp.flush()
            os.fsync(temp.fileno())
            os.fchmod(temp.fileno(), stat.S_IMODE(source.stat().st_mode) & 0o777)
            if not compare(source, Path(temp.name)):
                raise ValueError(f"Source changed during publication: {source}")
            try:
                os.link(temp.name, target)
            except FileExistsError:
                pass
    if not compare(source, target):
        raise ValueError(f"Conflicting destination: {target}")


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def deliver(scratch, project, request):
    if not isinstance(request, dict) or set(request) - {"outputs", "required", "disposable", "reuse"}:
        raise ValueError("Expected an artifact declaration with outputs, required, disposable or reuse")
    if (not scratch.is_dir() or not project.is_dir() or project == project.parent or
            scratch == project or scratch in project.parents):
        raise ValueError("Specify distinct existing scratch and project directories outside one another or scratch below the project")
    if "required" not in request:
        raise ValueError("Declare the required outputs before execution")
    outputs = path_list(request, "outputs")
    required = path_list(request, "required")
    disposable = path_list(request, "disposable")
    reuse = request.get("reuse", {})
    if not isinstance(reuse, dict):
        raise ValueError("reuse must map relative files to previously verified SHA-256 digests")
    reused = {relative(name): expected for name, expected in reuse.items()}
    durable = outputs | set(reused)
    for root in disposable:
        if covered(root, durable) or any(root in entry.parents for entry in durable):
            raise ValueError(f"Overlapping output and disposable declarations: {root}")

    files = []
    folders = []

    def inspect(folder):
        for item in folder.iterdir():
            rel = item.relative_to(scratch)
            if any(part.casefold() == ".git" for part in rel.parts):
                raise ValueError(f"Unexpected Git metadata in job scratch: {rel}")
            if covered(rel, disposable):
                continue
            mode = item.lstat().st_mode
            if stat.S_ISDIR(mode) and covered(rel, outputs):
                folders.append(rel)
                inspect(item)
            elif stat.S_ISDIR(mode) and any(rel in root.parents for root in outputs | disposable):
                inspect(item)
            elif stat.S_ISREG(mode) and covered(rel, outputs):
                files.append(rel)
            else:
                raise ValueError(f"Unclassified or unsupported scratch entry: {rel}")
    inspect(scratch)
    available = set(files) | set(reused)
    for rel in required:
        if rel not in available and not any(rel in entry.parents for entry in available):
            raise ValueError(f"Missing required output from this run: {rel}")
    for rel, expected in reused.items():
        target = destination(project, rel, scratch)
        if not regular_file(target) or digest(target) != expected:
            raise ValueError(f"Previously accepted artifact differs: {rel}")
    if (files or folders) and os.path.lexists(project / ".git"):
        index = subprocess.run(["git", "-C", str(project), "ls-files", "-z"], check=True,
                               stdout=subprocess.PIPE).stdout
        tracked = {Path(os.fsdecode(name).casefold()) for name in index.split(b"\0") if name}
        tracked_folders = {parent for name in tracked for parent in name.parents}
        file_keys = {Path(str(rel).casefold()) for rel in files}
        for rel in files + folders:
            key = Path(str(rel).casefold())
            if covered(key, tracked) or (key in file_keys and key in tracked_folders):
                raise ValueError(f"Tracked destination: {rel}")
    for rel in folders:
        target = destination(project, rel, scratch)
        if os.path.lexists(target) and not stat.S_ISDIR(target.lstat().st_mode):
            raise ValueError(f"Conflicting destination: {rel}")
    for rel in files:
        target = destination(project, rel, scratch)
        if os.path.lexists(target) and not compare(scratch / rel, target):
            raise ValueError(f"Conflicting destination: {rel}")
    for rel in folders:
        destination(project, rel, scratch).mkdir(parents=True, exist_ok=True)
    for rel in files:
        publish(scratch / rel, destination(project, rel, scratch))
    return {"outcome": "delivered", "project_root": str(project), "verified_files": len(available),
            "checked_artifacts": [str(project / rel) for rel in sorted(required)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--declaration", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = deliver(args.scratch.resolve(strict=True), args.project.resolve(strict=True),
                         json.loads(args.declaration.read_text(encoding="utf-8")))
    except (ValueError, OSError, RecursionError, subprocess.CalledProcessError) as exc:
        message = str(exc).encode("utf-8", errors="replace")[:2048].decode("utf-8", errors="ignore")
        print(json.dumps({"outcome": "blocked", "reason": message}, ensure_ascii=True))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
