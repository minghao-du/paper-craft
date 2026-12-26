"""Project-owned list of trusted notebook identities and current locations."""

import json
import re
import subprocess
import sys
from pathlib import Path


def git(*args):
    result = subprocess.run(["git", *args], check=False, text=True, capture_output=True)
    if result.returncode:
        raise ValueError("Run from the primary Git checkout root")
    return result.stdout.strip()


def primary():
    root = Path.cwd()
    if (
        Path(git("rev-parse", "--show-toplevel")).resolve() != root
        or Path(git("rev-parse", "--absolute-git-dir")).resolve()
        != Path(git("rev-parse", "--git-common-dir")).resolve()
    ):
        raise ValueError("Run from the primary Git checkout root")
    return root


def regular(root, relative):
    parts = Path(relative).parts
    if (
        not parts
        or Path(relative).is_absolute()
        or relative != Path(relative).as_posix()
        or any(p.casefold() in {"..", ".git", ".pixi", "_ignore"} for p in parts)
    ):
        raise ValueError(f"Invalid project path: {relative!r}")
    path = root
    for part in parts:
        path /= part
        if path.is_symlink():
            raise ValueError(f"Symlink in {relative!r}")
    if not path.is_file():
        raise ValueError(f"Missing {relative!r}. Check .paper-craft/notebooks.json")
    return path


def catalog(root):
    data = json.loads(regular(root, ".paper-craft/notebooks.json").read_text("utf8"))
    if (
        not isinstance(data, dict)
        or type(data.get("version")) is not int
        or data["version"] != 1
        or not isinstance(data.get("notebooks"), list)
    ):
        raise ValueError("Expected notebooks.json version 1 with a notebooks array")
    ids, files = set(), set()
    for index, item in enumerate(data["notebooks"], 1):
        if not isinstance(item, dict) or not all(
            isinstance(item.get(k), str) and item[k].strip() and item[k].isprintable()
            for k in ("id", "title", "path")
        ):
            raise ValueError(f"Notebook {index} needs id, title and path")
        key, rel = item["id"], item["path"]
        if not re.fullmatch("[A-Za-z0-9_-]+", key) or key.casefold() in ids:
            raise ValueError(f"Invalid or duplicate id: {key}")
        if not rel.endswith(".py"):
            raise ValueError(f"Expected .py notebook: {rel}")
        stat = regular(root, rel).stat()
        identity = stat.st_dev, stat.st_ino
        if identity in files:
            raise ValueError(f"Duplicate notebook: {rel}")
        ids.add(key.casefold())
        files.add(identity)
    return data["notebooks"]


def select(entries, path):
    if path is not None:
        for entry in entries:
            if entry["path"] == path:
                return entry
        raise ValueError(f"Unregistered notebook: {path!r}")
    if not entries:
        raise ValueError("Register a notebook in .paper-craft/notebooks.json first")
    matches = entries
    while len(matches) != 1:
        for i, entry in enumerate(matches, 1):
            print(f"{i}. {entry['title']}  [{entry['path']}]")
        if not sys.stdin.isatty():
            raise ValueError("Pass a registered relative path in noninteractive mode")
        query = input("Number or search (blank resets, Ctrl+C cancels): ").strip()
        if query.isdecimal() and 1 <= int(query) <= len(matches):
            return matches[int(query) - 1]

        def match(entry, query=query):
            text = iter((entry["title"] + " " + entry["path"]).casefold())
            return all(char in text for char in query.casefold())

        matches = [entry for entry in entries if match(entry)]
        if not matches:
            print("No matches")
    return matches[0]
