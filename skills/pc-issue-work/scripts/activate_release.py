#!/usr/bin/env python3
"""Switch a local release symlink under a lock shared by release writers."""

from __future__ import annotations

import argparse
import fcntl
import os
from pathlib import Path
from tempfile import TemporaryDirectory


def release_directory(path: Path, pointer: Path) -> Path:
    path = path.absolute()
    if ".." in path.parts:
        raise ValueError(f"Release path cannot contain '..': {path}")
    version = path
    for parent in reversed(path.parents):
        if parent.resolve() == pointer.parent:
            version = pointer.parent / path.relative_to(parent)
            break
    if version == pointer or pointer in version.parents or version in pointer.parents:
        raise ValueError(f"Release directory and pointer must be disjoint: {path}, {pointer}")
    if not version.is_dir() or version.resolve() != version:
        raise ValueError(f"Expected a direct path to an existing version directory: {path}")
    return version


def read_pointer(pointer: Path) -> Path | None:
    try:
        return Path(os.path.abspath(pointer.parent / os.readlink(pointer)))
    except FileNotFoundError:
        return None


def replace_pointer(pointer: Path, release: Path | None) -> None:
    if release is None:
        pointer.unlink()
        return
    with TemporaryDirectory(prefix=f".{pointer.name}.", dir=pointer.parent) as staging:
        link = Path(staging) / pointer.name
        link.symlink_to(release, target_is_directory=True)
        os.replace(link, pointer)


def describe(release: Path | None) -> str:
    return str(release) if release is not None else "unpublished"


def activate(pointer: Path, expected: Path | None, desired: Path | None) -> str:
    if not pointer.name or pointer.name == "..":
        raise ValueError(f"Expected a release symlink path: {pointer}")
    pointer = pointer.parent.resolve(strict=True) / pointer.name
    lock = pointer.with_name(f".{pointer.name}.release.lock")
    with lock.open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        expected = release_directory(expected, pointer) if expected is not None else None
        target = read_pointer(pointer)
        actual = release_directory(target, pointer) if target is not None else None
        if actual != expected:
            raise ValueError(
                f"Release drift at {pointer}. Expected {describe(expected)}, found {describe(actual)}"
            )
        if actual is not None and pointer.resolve(strict=True) != actual:
            raise ValueError(f"Active pointer must directly identify its version directory: {pointer}")
        desired = release_directory(desired, pointer) if desired is not None else None
        try:
            if desired != actual:
                replace_pointer(pointer, desired)
            points_to_release = desired is None or (
                pointer.is_dir() and pointer.resolve(strict=True) == desired
            )
            if read_pointer(pointer) != desired or not points_to_release:
                raise ValueError(f"Release readback disagrees with {describe(desired)} at {pointer}")
        except (OSError, ValueError):
            if desired != actual and read_pointer(pointer) == desired:
                replace_pointer(pointer, actual)
            raise
    return describe(desired)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pointer", type=Path, required=True)
    expected = parser.add_mutually_exclusive_group(required=True)
    expected.add_argument("--expect", type=Path, help="path to the currently active version")
    expected.add_argument("--expect-unpublished", action="store_true", help="require an absent pointer")
    desired = parser.add_mutually_exclusive_group(required=True)
    desired.add_argument("--activate", type=Path, help="path to the verified version to activate")
    desired.add_argument("--unpublish", action="store_true", help="restore an unpublished state")
    args = parser.parse_args()
    try:
        print(activate(args.pointer, args.expect, args.activate))
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
