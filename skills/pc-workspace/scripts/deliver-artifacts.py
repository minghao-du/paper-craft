#!/usr/bin/env python3
"""Publish a completed job's scratch outputs to the configured project root.

Run on the execution host after all writers finish. Source files are never removed.
"""
import argparse
import ctypes
import fcntl
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time


def is_private(path):
    return any(part.casefold() == "_ignore" for part in path.parts)


def relative(value):
    if (not isinstance(value, str) or not value or "\x00" in value or
            any(part in ("", ".", "..") or part.casefold() == ".git" for part in value.split("/"))):
        raise ValueError(f"Expected a project-relative path: {value!r}")
    path = Path(value)
    if is_private(path):
        raise ValueError("Artifact declarations cannot use the user-private _ignore directory")
    return path


def path_list(request, key):
    values = request.get(key, [])
    if not isinstance(values, list):
        raise ValueError(f"{key} must be a list of relative paths")
    return {relative(value) for value in values}


def pattern_list(request, key):
    values = request.get(key, [])
    if not isinstance(values, list):
        raise ValueError(f"{key} must be a list of relative patterns")
    return [relative(value).as_posix() for value in values]


def has_glob_chars(pattern):
    return "*" in pattern or "?" in pattern


@lru_cache(maxsize=256)
def glob_to_regex(pattern):
    parts = ["^"]
    for ch in pattern:
        if ch == "*":
            parts.append(".*")
        elif ch == "?":
            parts.append(".")
        else:
            parts.append(re.escape(ch))
    parts.append("$")
    return re.compile("".join(parts))


def matches_pattern(rel, pattern):
    norm = rel.as_posix()
    if not norm or norm == ".":
        return False
    if "/" in pattern:
        if not has_glob_chars(pattern):
            return norm == pattern or norm.startswith(f"{pattern}/")
        return bool(glob_to_regex(pattern).match(norm))
    segments = rel.parts
    if not has_glob_chars(pattern):
        return pattern in segments
    regex = glob_to_regex(pattern)
    return any(bool(regex.match(seg)) for seg in segments)


def is_disposable(rel, patterns):
    return any(matches_pattern(rel, pattern) for pattern in patterns)


def could_contain_disposable(rel, patterns):
    for pattern in patterns:
        if "/" not in pattern:
            continue
        if not has_glob_chars(pattern):
            if rel in Path(pattern).parents:
                return True
            continue
        pat_parts = pattern.split("/")
        if len(rel.parts) < len(pat_parts) and all(
            bool(glob_to_regex(pat_part).match(rel_part))
            for pat_part, rel_part in zip(pat_parts, rel.parts)
        ):
            return True
    return False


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


def copy_verified(source, stream):
    # Hash while copying, then read back the staged bytes once.
    expected = hashlib.sha256()
    with source.open("rb") as src:
        before = os.fstat(src.fileno())
        for block in iter(lambda: src.read(1024 * 1024), b""):
            expected.update(block)
            stream.write(block)
    stream.flush()
    os.fchmod(stream.fileno(), stat.S_IMODE(before.st_mode) & 0o777)
    os.fsync(stream.fileno())
    if digest(Path(stream.name)) != expected.hexdigest() or identity(source.lstat()) != identity(before):
        raise ValueError(f"Source changed or copy failed: {source}")


def publish(source, target):
    target.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".pc-delivery-") as temp:
        copy_verified(source, temp)
        try:
            os.link(temp.name, target)
        except FileExistsError:
            if not compare(source, target):
                raise ValueError(f"Conflicting destination: {target}")


def identity(info):
    return f"{info.st_dev}:{info.st_ino}:{info.st_ctime_ns}"


def exchange(staged, target):
    # Both calls exchange two existing directories atomically. Never emulate with
    # two renames: a crash between them would remove the accepted result.
    libc = ctypes.CDLL(None, use_errno=True)
    left, right = os.fsencode(staged), os.fsencode(target)
    if sys.platform == "darwin" and hasattr(libc, "renamex_np"):
        result = libc.renamex_np(left, right, 2)  # RENAME_SWAP
    elif sys.platform == "linux" and hasattr(libc, "renameat2"):
        result = libc.renameat2(-100, left, -100, right, 2)  # AT_FDCWD, RENAME_EXCHANGE
    else:
        raise ValueError("Atomic directory exchange unavailable")
    if result:
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()), target)


def check_previous(folder, device, cutoff):
    with os.scandir(folder) as entries:
        for entry in entries:
            if entry.name.casefold() in (".git", "_ignore") or entry.name.startswith(".pc-delivery-"):
                raise ValueError("Protected directory inside replacement scope")
            info = entry.stat(follow_symlinks=False)
            if info.st_dev != device or info.st_ctime_ns > cutoff:
                raise ValueError(f"Changed or mounted entry: {entry.path}")
            if stat.S_ISDIR(info.st_mode):
                check_previous(entry.path, device, cutoff)
            elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                raise ValueError(f"Unsupported or shared entry: {entry.path}")


def account_for_file(missing, rel):
    if missing:
        missing.discard(rel)
        missing.difference_update(rel.parents)


def replace_batch(scratch, project, root, previous, entries, required, lock):
    target = destination(project, root, scratch)
    original = target.lstat()
    if not stat.S_ISDIR(original.st_mode) or identity(original) != previous.get("generation"):
        raise ValueError(f"Conflicting destination generation: {root}")
    cutoff = previous.get("before_ns")
    if type(cutoff) is not int or not original.st_ctime_ns <= cutoff <= time.time_ns():
        raise ValueError("Invalid replacement snapshot")
    missing = required.copy()
    count = 0
    staged = Path(tempfile.mkdtemp(dir=target.parent, prefix=".pc-delivery-"))
    fresh = staged.lstat()
    try:
        for rel, directory in entries:
            dest = staged / rel.relative_to(root)
            if directory:
                if rel != root:
                    dest.mkdir()
            else:
                with dest.open("xb") as stream:
                    copy_verified(scratch / rel, stream)
                count += 1
                account_for_file(missing, rel)
        if missing:
            raise ValueError(f"Missing required output from this run: {next(iter(missing))}")
        # Staging can run alongside other deliveries. Serialize the final check and
        # switch, revalidating after the non-atomic shared-to-exclusive upgrade.
        fcntl.flock(lock, fcntl.LOCK_EX)
        if identity(destination(project, root, scratch).lstat()) != identity(original):
            raise ValueError(f"Destination changed: {root}")
        check_previous(target, original.st_dev, cutoff)
        if identity(target.lstat()) != identity(original):
            raise ValueError(f"Destination changed: {root}")
        if not os.path.samestat(fresh, staged.lstat()):
            raise ValueError(f"Staging directory changed: {staged}")
        staged.chmod(stat.S_IMODE(original.st_mode) & 0o777)
        exchange(staged, target)
        if not (os.path.samestat(fresh, target.lstat()) and os.path.samestat(original, staged.lstat())):
            raise ValueError(f"Unconfirmed exchange, reconcile {target} and {staged}")
    except BaseException:
        # The filesystem may have swapped the trees even if the response was lost.
        if os.path.samestat(fresh, staged.lstat()):
            shutil.rmtree(staged)
        raise
    try:
        shutil.rmtree(staged)
    except OSError as exc:
        print(f"Delivered; retained superseded output at {staged}: {exc}", file=sys.stderr)
    return count


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def deliver(scratch, project, request, snapshot, lock):
    if is_private(scratch) or is_private(project):
        raise ValueError("Artifact delivery cannot use the user-private _ignore directory")
    if not isinstance(request, dict) or set(request) - {"outputs", "required", "disposable", "reuse", "replace", "shared"}:
        raise ValueError("Invalid artifact declaration")
    if (not scratch.is_dir() or not project.is_dir() or project == project.parent or
            scratch == project or scratch in project.parents):
        raise ValueError("Specify distinct existing scratch and project directories outside one another or scratch below the project")
    if "required" not in request:
        raise ValueError("Declare the required outputs before execution")
    outputs = path_list(request, "outputs")
    required = path_list(request, "required")
    if not required:
        raise ValueError("Declare at least one required output that evidences this run (see remote-delivery.md)")
    disposable = pattern_list(request, "disposable")
    reuse = request.get("reuse", {})
    if not isinstance(reuse, dict):
        raise ValueError("reuse must map relative files to previously verified SHA-256 digests")
    reused = {relative(name): expected for name, expected in reuse.items()}
    durable = outputs | set(reused)
    for pattern in disposable:
        if not has_glob_chars(pattern):
            root = Path(pattern)
            if covered(root, durable) or any(root in entry.parents for entry in durable):
                raise ValueError(f"Overlapping output and disposable declarations: {pattern}")
        else:
            if any(matches_pattern(entry, pattern) for entry in durable | required):
                raise ValueError(f"Overlapping output and disposable declarations: {pattern}")
            if "/" in pattern and any(
                pattern.startswith(f"{entry.as_posix()}/") for entry in durable
            ):
                raise ValueError(f"Overlapping output and disposable declarations: {pattern}")

    shared = {Path(str(path).casefold()) for path in path_list(request, "shared")}
    previous = request.get("replace", {})
    if not isinstance(previous, dict) or ("replace" in request and (snapshot or not previous)):
        raise ValueError("Expected one replacement snapshot")
    if snapshot is not None or previous:
        root = relative(snapshot if snapshot is not None else previous.get("root"))
        key = Path(str(root).casefold())
        if ("shared" not in request or covered(key, shared) or any(key in path.parents for path in shared)
                or not covered(root, outputs) or reused or not all(covered(rel, {root}) for rel in required)):
            raise ValueError("Replacement requires one exclusive output directory, shared policy and fresh required evidence")
        outputs = {root}
        if snapshot is not None:
            target = destination(project, root, scratch)
            info = target.lstat()
            if not stat.S_ISDIR(info.st_mode):
                raise ValueError("Expected an existing batch directory")
            return {"replace": {"root": snapshot, "generation": identity(info), "before_ns": time.time_ns()}}

    def inspect(folder):
        with os.scandir(folder) as items:
            for item in items:
                rel = Path(item.path).relative_to(scratch)
                if item.name.casefold() == ".git":
                    raise ValueError(f"Unexpected Git metadata in job scratch: {rel}")
                if item.name.casefold() == "_ignore":
                    raise ValueError("Job scratch contains the user-private _ignore directory")
                if is_disposable(rel, disposable):
                    if previous and covered(rel, outputs):
                        raise ValueError(f"Disposable entry inside replacement batch: {rel}")
                    continue
                if item.is_dir(follow_symlinks=False):
                    if covered(rel, outputs):
                        yield rel, True
                    elif not (any(rel in path.parents for path in outputs) or could_contain_disposable(rel, disposable)):
                        raise ValueError(f"Unclassified scratch entry: {rel}")
                    yield from inspect(item.path)
                elif item.is_file(follow_symlinks=False) and covered(rel, outputs):
                    yield rel, False
                else:
                    raise ValueError(f"Unclassified or unsupported scratch entry: {rel}")

    tracked = set()
    if os.path.lexists(project / ".git"):
        index = subprocess.run(["git", "-C", str(project), "ls-files", "-z"], check=True,
                               stdout=subprocess.PIPE).stdout
        tracked = {Path(os.fsdecode(name).casefold()) for name in index.split(b"\0") if name}
    tracked_folders = {parent for name in tracked for parent in name.parents}
    receipt = {"outcome": "delivered", "project_root": str(project),
               "checked_artifacts": [str(project / rel) for rel in sorted(required)]}
    if previous:
        if covered(key, tracked) or key in tracked_folders:
            raise ValueError(f"Tracked destination: {root}")
        receipt["verified_files"] = replace_batch(scratch, project, root, previous, inspect(scratch), required, lock)
        return receipt

    files, folders = [], []
    missing = required.copy()
    count = len(reused)
    for rel, directory in inspect(scratch):
        if tracked:
            key = Path(str(rel).casefold())
            if covered(key, tracked) or (not directory and key in tracked_folders):
                raise ValueError(f"Tracked destination: {rel}")
        if directory:
            folders.append(rel)
        else:
            files.append(rel)
            if rel not in reused:
                count += 1
                account_for_file(missing, rel)
    for rel, expected in reused.items():
        account_for_file(missing, rel)
        target = destination(project, rel, scratch)
        if not regular_file(target) or digest(target) != expected:
            raise ValueError(f"Previously accepted artifact differs: {rel}")
    if missing:
        raise ValueError(f"Missing required output from this run: {next(iter(missing))}")
    for rel in folders:
        target = destination(project, rel, scratch)
        if os.path.lexists(target) and not stat.S_ISDIR(target.lstat().st_mode):
            raise ValueError(f"Conflicting destination: {rel}")
    pending = []
    for rel in files:
        target = destination(project, rel, scratch)
        if not os.path.lexists(target):
            pending.append(rel)
        elif not compare(scratch / rel, target):
            raise ValueError(f"Conflicting destination: {rel}")
    for rel in folders:
        destination(project, rel, scratch).mkdir(parents=True, exist_ok=True)
    for rel in pending:
        publish(scratch / rel, destination(project, rel, scratch))
    receipt["verified_files"] = count
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--declaration", type=str, required=True)
    parser.add_argument("--snapshot", help="Capture the generation of an exclusively owned output directory")
    args = parser.parse_args()
    try:
        raw_declaration = (
            sys.stdin.read()
            if args.declaration == "-"
            else Path(args.declaration).read_text(encoding="utf-8")
        )
        request = json.loads(raw_declaration)
        if any(is_private(path) for path in (args.scratch, args.project)):
            raise ValueError("Private delivery path")
        project = args.project.resolve(strict=True)
        lock = os.open(project, os.O_RDONLY | os.O_DIRECTORY)
        try:
            fcntl.flock(lock, fcntl.LOCK_SH)
            result = deliver(args.scratch.resolve(strict=True), project, request, args.snapshot, lock)
        finally:
            os.close(lock)
    except (ValueError, OSError, RecursionError, subprocess.CalledProcessError) as exc:
        message = str(exc).encode("utf-8", errors="replace")[:2048].decode("utf-8", errors="ignore")
        print(json.dumps({"outcome": "blocked", "reason": message}, ensure_ascii=True))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
