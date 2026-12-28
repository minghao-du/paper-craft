"""Maintain a repository-local search cache of accepted result manifests."""

import argparse
import fcntl
import json
import os
from pathlib import Path
import subprocess
import tempfile


def local(path):
    if "_ignore" in path.parts or "_ignore" in path.resolve().parts:
        raise ValueError("private path")
    return path


def load(path):
    with local(path).open(encoding="utf-8") as stream:
        return json.load(stream)


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True)


def validate(record):
    fields = {"id", "title", "backend", "revision", "environment"}
    if not isinstance(record, dict) or record.keys() - fields - {
        "inputs",
        "parameters",
        "artifacts",
        "notebook",
    }:
        raise ValueError("expected a result manifest with known fields")
    for key in fields:
        if not isinstance(record.get(key), str) or not record[key].strip():
            raise ValueError(f"expected nonempty {key}")
    for key in ("inputs", "artifacts"):
        values = record.get(key)
        if (
            not isinstance(values, list)
            or not values
            or not all(isinstance(v, str) and v.strip() for v in values)
        ):
            raise ValueError(f"expected nonempty list of {key}")
    for name in record["artifacts"] + (
        [record["notebook"]] if "notebook" in record else []
    ):
        if (
            not isinstance(name, str)
            or not name.strip()
            or "\\" in name
            or {"", ".", "..", "_ignore", ".git"}.intersection(name.split("/"))
        ):
            raise ValueError("expected project-relative paths")
    if not isinstance(record.get("parameters"), dict):
        raise ValueError("expected parameters object")
    if len(encode(record).encode()) > 65536:
        raise ValueError(
            "keep metadata under 64 KiB; reference large settings by version"
        )
    return record


def read_index(index):
    data = load(index)
    if not isinstance(data, dict) or any(
        validate(v)["id"] != k for k, v in data.items()
    ):
        raise ValueError("invalid cache, recover from accepted manifests")
    return data


def collect(paths, records):
    for path in paths:
        if local(path).stat().st_size > 65536:
            raise ValueError(f"expected a small manifest at {path}")
        record = validate(load(path))
        key = record["id"]
        if key in records and encode(records[key]) != encode(record):
            raise ValueError(f"conflicting result {key}, review provenance")
        records[key] = record
    return records


def search(records, terms):
    matches = []
    for record in records.values():
        text = encode(record).casefold()
        if all(term.casefold() in text for term in terms):
            matches.append(record)
    print(encode({"matches": matches}))


def merge(index, paths):
    index.parent.mkdir(mode=0o700, exist_ok=True)
    with os.fdopen(
        os.open(
            index.parent / "results.lock",
            os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW,
            0o600,
        ),
        "w",
    ) as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        records = collect(paths, read_index(index) if index.exists() else {})
        payload = encode(records) + "\n"
        with tempfile.NamedTemporaryFile(
            dir=index.parent, mode="w", encoding="utf-8", delete=False
        ) as stream:
            stream.write(payload)
        os.replace(stream.name, index)
        if index.read_text(encoding="utf-8") != payload:
            raise ValueError("registration readback failed, check the saved cache")
        print(encode({"indexed": len(records), "verified_manifests": len(paths)}))


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    actions = cli.add_subparsers(dest="action", required=True)
    query = actions.add_parser("search")
    query.add_argument("terms", nargs="*")
    query.add_argument("--manifest", type=Path, action="append")
    actions.add_parser("register").add_argument("manifests", type=Path, nargs="+")
    args = cli.parse_args()
    if args.action == "search" and args.manifest:
        return search(collect(args.manifest, {}), args.terms)
    common = subprocess.check_output(
        ["git", "rev-parse", "--git-common-dir"], text=True
    ).rstrip("\n")
    index = local(Path(common) / "paper-craft" / "results.json")
    if index.parent.is_symlink() or index.is_symlink():
        raise ValueError("expected a private repository cache")
    if args.action == "register":
        merge(index, args.manifests)
    elif not index.exists():
        print(encode({"indexed": False, "matches": []}))
    else:
        search(read_index(index), args.terms)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
