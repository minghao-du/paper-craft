#!/usr/bin/env python3
"""Static layout and convention checker for Snakemake repositories.

Validates repository directory hygiene, module hierarchy isomorphism across
workflow/rules, workflow/scripts, tests, processed, results, and logs, rule/checkpoint
name prefix bindings, config path literal isolation, smoke fixture guardrails,
and workflow/AGENTS.md stage registration using Python 3.11+ stdlib only.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import asdict, dataclass
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

NUMERIC_PREFIX_RE = re.compile(r"^\d+_")
RULE_OR_CHECKPOINT_RE = re.compile(r"^(?:rule|checkpoint)\s+([A-Za-z_][A-Za-z0-9_]*)\s*:")
CONFIG_PATH_LITERAL_RE = re.compile(r"(?<![A-Za-z0-9_./-])(processed|results|logs)/([^\s\"',\]}]*)")
TOP_LEVEL_KV_RE = re.compile(r"^([A-Za-z0-9_-]+)\s*:\s*(.*)$")
YAML_EXECUTOR_RE = re.compile(r"^\s*executor\s*:\s*(.+?)\s*$")

MAX_SMOKE_FILE_BYTES = 51_200
FORBIDDEN_SMOKE_SUFFIXES = (
    ".gz",
    ".zip",
    ".tar",
    ".tgz",
    ".bz2",
    ".xz",
    ".pkl",
    ".pickle",
    ".npy",
    ".npz",
)
IGNORED_WALK_DIRS = {".git", ".snakemake", ".pixi", ".venv", "_ignore", "scratch", "experiments", "__pycache__", ".pytest_cache"}
IGNORED_PLANE_ENTRIES = {"AGENTS.md", "__pycache__", ".pytest_cache"}
ALLOWED_ROOT_DIR_KEYS = {
    "processed_dir": "processed",
    "results_dir": "results",
    "logs_dir": "logs",
}


@dataclass(frozen=True)
class Finding:
    code: str
    path: str
    message: str


def _rel(path: Path, repo_dir: Path) -> str:
    return path.relative_to(repo_dir).as_posix()


def _is_ignored_name(name: str) -> bool:
    return name.startswith(".") or name in {"__pycache__", ".pytest_cache"}


def _unquote_yaml_scalar(raw: str) -> str:
    text = raw.strip()
    if len(text) >= 2 and ((text[0] == '"' and text[-1] == '"') or (text[0] == "'" and text[-1] == "'")):
        return text[1:-1]
    return text


def _strip_yaml_comment(line: str) -> str:
    in_single = False
    in_double = False
    escaped = False
    for idx, ch in enumerate(line):
        if escaped:
            escaped = False
            continue
        if in_double and ch == "\\":
            escaped = True
            continue
        if ch == "'" and not in_double:
            in_single = not in_single
        elif ch == '"' and not in_single:
            in_double = not in_double
        elif ch == "#" and not in_single and not in_double:
            if idx == 0 or line[idx - 1].isspace():
                return line[:idx]
    return line


def _check_forbidden_paths(repo_dir: Path, errors: list[Finding]) -> None:
    resources_dir = repo_dir / "resources"
    if resources_dir.is_dir():
        errors.append(
            Finding(
                code="FORBIDDEN_RESOURCES_DIR",
                path="resources",
                message="Top-level 'resources/' directory is forbidden; keep inputs in 'data/' and smoke fixtures in 'tests/data/smoke/'.",
            )
        )

    workflow_report = repo_dir / "workflow" / "report"
    if workflow_report.is_dir():
        errors.append(
            Finding(
                code="FORBIDDEN_WORKFLOW_REPORT",
                path="workflow/report",
                message="'workflow/report/' directory is forbidden.",
            )
        )

    common_smk = repo_dir / "workflow" / "rules" / "common.smk"
    if common_smk.exists():
        errors.append(
            Finding(
                code="FORBIDDEN_COMMON_SMK",
                path="workflow/rules/common.smk",
                message="'workflow/rules/common.smk' is forbidden; define shared helpers in 'workflow/rules/_contracts.smk' or 'src/<pkg>/'.",
            )
        )

    workflow_dir = repo_dir / "workflow"
    if workflow_dir.is_dir():
        for root, dirs, files in os.walk(workflow_dir):
            dirs[:] = sorted(d for d in dirs if d not in IGNORED_WALK_DIRS)
            if "__init__.py" in files:
                init_path = Path(root) / "__init__.py"
                errors.append(
                    Finding(
                        code="FORBIDDEN_WORKFLOW_INIT_PY",
                        path=_rel(init_path, repo_dir),
                        message="'__init__.py' is forbidden under 'workflow/'; place Python packages under 'src/<pkg>/'.",
                    )
                )

    config_dir = repo_dir / "config"
    if config_dir.is_dir():
        for entry in sorted(config_dir.iterdir(), key=lambda p: p.name):
            if entry.is_file() and entry.name.startswith("test-") and entry.suffix in {".yaml", ".yml"}:
                errors.append(
                    Finding(
                        code="MULTIPLE_TEST_CONFIGS",
                        path=_rel(entry, repo_dir),
                        message="Only 'config/test.yaml' is allowed; remove variant test config files.",
                    )
                )


def _is_slurm_profile(profile_dir: Path) -> bool:
    name = profile_dir.name.lower()
    if name == "slurm" or name.startswith("slurm-") or name.endswith("-slurm"):
        return True
    for cfg_name in ("config.yaml", "config.yml"):
        cfg_path = profile_dir / cfg_name
        if cfg_path.is_file():
            for raw_line in cfg_path.read_text(encoding="utf-8", errors="replace").splitlines():
                line = _strip_yaml_comment(raw_line)
                match = YAML_EXECUTOR_RE.match(line)
                if match and _unquote_yaml_scalar(match.group(1)).lower() == "slurm":
                    return True
    return False


def _check_slurm_profiles(repo_dir: Path, errors: list[Finding]) -> None:
    profiles_dir = repo_dir / "config" / "profiles"
    if not profiles_dir.is_dir():
        return
    slurm_profiles = [
        entry
        for entry in sorted(profiles_dir.iterdir(), key=lambda p: p.name)
        if entry.is_dir() and not entry.name.startswith(".") and _is_slurm_profile(entry)
    ]
    if len(slurm_profiles) > 1:
        names = ", ".join(_rel(p, repo_dir) for p in slurm_profiles)
        errors.append(
            Finding(
                code="MULTIPLE_SLURM_PROFILES",
                path="config/profiles",
                message=f"At most one Slurm profile directory is allowed under 'config/profiles/'; found: {names}.",
            )
        )


def _check_sbatch_scripts(repo_dir: Path, errors: list[Finding]) -> None:
    allowed_sbatch = "config/profiles/slurm/controller.sbatch"
    for root, dirs, files in os.walk(repo_dir):
        dirs[:] = sorted(d for d in dirs if d not in IGNORED_WALK_DIRS)
        for fname in sorted(files):
            if fname.lower().endswith(".sbatch"):
                fpath = Path(root) / fname
                rel_path = _rel(fpath, repo_dir)
                if rel_path != allowed_sbatch:
                    errors.append(
                        Finding(
                            code="FORBIDDEN_SBATCH_SCRIPT",
                            path=rel_path,
                            message=f"Standalone '.sbatch' scripts are forbidden outside '{allowed_sbatch}'.",
                        )
                    )


def _discover_and_check_rules(
    repo_dir: Path, errors: list[Finding]
) -> tuple[list[str], dict[str, set[str]]]:
    rules_dir = repo_dir / "workflow" / "rules"
    if not rules_dir.is_dir():
        return [], {}

    modules: list[str] = []
    one_level_stages: set[str] = set()
    multi_stages: dict[str, set[str]] = {}

    for entry in sorted(rules_dir.iterdir(), key=lambda p: p.name):
        if _is_ignored_name(entry.name) or entry.name == "_contracts.smk":
            continue
        if entry.is_file():
            if entry.name == "common.smk":
                continue
            if entry.suffix == ".smk":
                stage = entry.stem
                if NUMERIC_PREFIX_RE.match(stage):
                    errors.append(
                        Finding(
                            code="NUMERIC_PREFIX",
                            path=_rel(entry, repo_dir),
                            message=f"Numeric prefix is forbidden on stage '{stage}'; use semantic domain nouns.",
                        )
                    )
                one_level_stages.add(stage)
                modules.append(stage)
        elif entry.is_dir():
            stage = entry.name
            if NUMERIC_PREFIX_RE.match(stage):
                errors.append(
                    Finding(
                        code="NUMERIC_PREFIX",
                        path=_rel(entry, repo_dir),
                        message=f"Numeric prefix is forbidden on stage directory '{stage}'; use semantic domain nouns.",
                    )
                )
            substages: set[str] = set()
            for sub in sorted(entry.iterdir(), key=lambda p: p.name):
                if _is_ignored_name(sub.name) or sub.name == "_contracts.smk":
                    continue
                if sub.is_file():
                    if sub.suffix == ".smk":
                        substage = sub.stem
                        if NUMERIC_PREFIX_RE.match(substage):
                            errors.append(
                                Finding(
                                    code="NUMERIC_PREFIX",
                                    path=_rel(sub, repo_dir),
                                    message=f"Numeric prefix is forbidden on substage '{substage}'; use semantic domain nouns.",
                                )
                            )
                        substages.add(substage)
                        modules.append(f"{stage}/{substage}")
                    elif sub.name != "AGENTS.md":
                        errors.append(
                            Finding(
                                code="MIXED_MODULE_DEPTH",
                                path=_rel(sub, repo_dir),
                                message=f"Unexpected non-rule file inside stage directory '{_rel(entry, repo_dir)}'.",
                            )
                        )
                elif sub.is_dir():
                    if NUMERIC_PREFIX_RE.match(sub.name):
                        errors.append(
                            Finding(
                                code="NUMERIC_PREFIX",
                                path=_rel(sub, repo_dir),
                                message=f"Numeric prefix is forbidden on directory '{sub.name}'.",
                            )
                        )
                    nested_smk = sorted(sub.rglob("*.smk"))
                    if nested_smk:
                        for smk_file in nested_smk:
                            errors.append(
                                Finding(
                                    code="MAX_DEPTH_EXCEEDED",
                                    path=_rel(smk_file, repo_dir),
                                    message="Rule hierarchy exceeds max depth of 2 ('<stage>/<substage>.smk').",
                                )
                            )
                    else:
                        errors.append(
                            Finding(
                                code="MAX_DEPTH_EXCEEDED",
                                path=_rel(sub, repo_dir),
                                message="Rule hierarchy exceeds max depth of 2 ('<stage>/<substage>.smk').",
                            )
                        )
            multi_stages[stage] = substages

    for stage in sorted(multi_stages):
        if stage in one_level_stages:
            errors.append(
                Finding(
                    code="MIXED_MODULE_DEPTH",
                    path=f"workflow/rules/{stage}.smk",
                    message=f"Stage '{stage}' has both a 1-level rule file and a '{stage}/' substage directory.",
                )
            )

    return sorted(modules), multi_stages


def _check_planes_isomorphism_and_prefixes(
    repo_dir: Path,
    multi_stages: dict[str, set[str]],
    errors: list[Finding],
) -> None:
    # (plane_rel, ignore_smoke, is_code_plane, check_prefixes)
    planes = [
        ("workflow/scripts", False, True, True),
        ("tests", False, True, True),
        ("processed", True, False, True),
        ("results", True, False, True),
        ("logs", True, False, True),
    ]

    for plane_rel, ignore_smoke, is_code_plane, check_prefixes in planes:
        plane_dir = repo_dir / plane_rel
        if not plane_dir.is_dir():
            continue

        if check_prefixes:
            for root, dirs, files in os.walk(plane_dir):
                root_path = Path(root)
                filtered_dirs: list[str] = []
                for d in sorted(dirs):
                    if _is_ignored_name(d) or d in IGNORED_WALK_DIRS:
                        continue
                    if plane_rel == "tests" and root_path == plane_dir and d == "data":
                        continue
                    if ignore_smoke and root_path == plane_dir and d == "smoke":
                        continue
                    if NUMERIC_PREFIX_RE.match(d):
                        errors.append(
                            Finding(
                                code="NUMERIC_PREFIX",
                                path=_rel(root_path / d, repo_dir),
                                message=f"Numeric prefix is forbidden on directory '{d}' in '{plane_rel}/'.",
                            )
                        )
                    filtered_dirs.append(d)
                dirs[:] = filtered_dirs

                if is_code_plane:
                    for fname in sorted(files):
                        if _is_ignored_name(fname):
                            continue
                        if NUMERIC_PREFIX_RE.match(fname):
                            errors.append(
                                Finding(
                                    code="NUMERIC_PREFIX",
                                    path=_rel(root_path / fname, repo_dir),
                                    message=f"Numeric prefix is forbidden on script/test '{fname}' in '{plane_rel}/'.",
                                )
                            )

        for stage, substages in sorted(multi_stages.items()):
            if not substages:
                continue
            stage_dir = plane_dir / stage
            if not stage_dir.is_dir():
                continue
            declared = ", ".join(sorted(substages)) if substages else "<none>"
            for child in sorted(stage_dir.iterdir(), key=lambda p: p.name):
                if _is_ignored_name(child.name) or child.name in IGNORED_PLANE_ENTRIES:
                    continue
                if child.is_file():
                    errors.append(
                        Finding(
                            code="MIXED_MODULE_DEPTH",
                            path=_rel(child, repo_dir),
                            message=(
                                f"Loose file inside multi-substage directory '{_rel(stage_dir, repo_dir)}'; "
                                f"only declared substage directories ({declared}) are allowed."
                            ),
                        )
                    )
                elif child.is_dir() and child.name not in substages:
                    errors.append(
                        Finding(
                            code="MIXED_MODULE_DEPTH",
                            path=_rel(child, repo_dir),
                            message=(
                                f"Non-substage directory '{child.name}' inside multi-substage directory "
                                f"'{_rel(stage_dir, repo_dir)}'; declared substages: {declared}."
                            ),
                        )
                    )

    scripts_dir = repo_dir / "workflow" / "scripts"
    if scripts_dir.is_dir():
        for stage_dir in sorted(scripts_dir.iterdir(), key=lambda p: p.name):
            if not stage_dir.is_dir() or _is_ignored_name(stage_dir.name):
                continue
            stage = stage_dir.name
            if stage in multi_stages:
                for sub_dir in sorted(stage_dir.iterdir(), key=lambda p: p.name):
                    if (
                        not sub_dir.is_dir()
                        or _is_ignored_name(sub_dir.name)
                        or sub_dir.name not in multi_stages[stage]
                    ):
                        continue
                    for nested in sorted(sub_dir.iterdir(), key=lambda p: p.name):
                        if nested.is_dir() and not _is_ignored_name(nested.name):
                            errors.append(
                                Finding(
                                    code="FORBIDDEN_SCRIPT_SUBFOLDER",
                                    path=_rel(nested, repo_dir),
                                    message=(
                                        f"Nested subfolder '{_rel(nested, repo_dir)}' is forbidden inside "
                                        f"leaf module script directory '{_rel(sub_dir, repo_dir)}'."
                                    ),
                                )
                            )
            else:
                for nested in sorted(stage_dir.iterdir(), key=lambda p: p.name):
                    if nested.is_dir() and not _is_ignored_name(nested.name):
                        errors.append(
                            Finding(
                                code="FORBIDDEN_SCRIPT_SUBFOLDER",
                                path=_rel(nested, repo_dir),
                                message=(
                                    f"Nested subfolder '{_rel(nested, repo_dir)}' is forbidden inside "
                                    f"leaf module script directory '{_rel(stage_dir, repo_dir)}'."
                                ),
                            )
                        )


def _rule_name_matches_module(rule_name: str, module: str) -> bool:
    if "/" in module:
        stage, substage = module.split("/", 1)
        return (
            rule_name == f"{stage}_{substage}"
            or rule_name == f"{stage}__{substage}"
            or rule_name.startswith(f"{stage}_{substage}_")
            or rule_name.startswith(f"{stage}__{substage}_")
        )
    return rule_name == module or rule_name.startswith(f"{module}_")


def _check_rule_prefixes(
    repo_dir: Path, modules: list[str], errors: list[Finding]
) -> None:
    rules_dir = repo_dir / "workflow" / "rules"
    for module in modules:
        smk_path = rules_dir / f"{module}.smk"
        if not smk_path.is_file():
            continue
        rel_path = _rel(smk_path, repo_dir)
        in_triple: str | None = None
        for lineno, raw_line in enumerate(
            smk_path.read_text(encoding="utf-8", errors="replace").splitlines(), start=1
        ):
            stripped = raw_line.strip()
            if in_triple is not None:
                if in_triple in raw_line and raw_line.count(in_triple) % 2 == 1:
                    in_triple = None
                continue
            if stripped.startswith('"""') and raw_line.count('"""') % 2 == 1:
                in_triple = '"""'
                continue
            if stripped.startswith("'''") and raw_line.count("'''") % 2 == 1:
                in_triple = "'''"
                continue

            match = RULE_OR_CHECKPOINT_RE.match(raw_line)
            if not match:
                continue
            rule_name = match.group(1)
            if not _rule_name_matches_module(rule_name, module):
                expected = (
                    f"'{module.replace('/', '_')}[_...]' or '{module.replace('/', '__')}'"
                    if "/" in module
                    else f"'{module}' or '{module}_...'"
                )
                errors.append(
                    Finding(
                        code="INVALID_RULE_PREFIX",
                        path=rel_path,
                        message=(
                            f"Rule/checkpoint '{rule_name}' at line {lineno} does not match "
                            f"module '{module}' (expected {expected})."
                        ),
                    )
                )


def _check_config_leakage(repo_dir: Path, errors: list[Finding]) -> None:
    for cfg_name, is_test in (("config/config.yaml", False), ("config/test.yaml", True)):
        cfg_path = repo_dir / cfg_name
        if not cfg_path.is_file():
            continue
        lines = cfg_path.read_text(encoding="utf-8", errors="replace").splitlines()
        for lineno, raw_line in enumerate(lines, start=1):
            line = _strip_yaml_comment(raw_line).rstrip()
            if not line.strip() or line.strip() == "---":
                continue

            top_match = TOP_LEVEL_KV_RE.match(line)
            if top_match:
                key, raw_val = top_match.group(1), top_match.group(2)
                val = _unquote_yaml_scalar(raw_val).rstrip("/")
                expected_root = ALLOWED_ROOT_DIR_KEYS.get(key)
                if expected_root is not None:
                    allowed_vals = {expected_root}
                    if is_test:
                        allowed_vals.add(f"{expected_root}/smoke")
                    if val in allowed_vals:
                        continue
                scan_text = raw_val
            else:
                # For nested keys or list items, inspect value portion if key: value, else full line.
                stripped = line.lstrip()
                if stripped.startswith("- "):
                    scan_text = stripped[2:]
                elif ":" in stripped:
                    scan_text = stripped.split(":", 1)[1]
                else:
                    scan_text = stripped

            for match in CONFIG_PATH_LITERAL_RE.finditer(scan_text):
                root_name = match.group(1)
                tail = match.group(2).rstrip("/")
                literal = f"{root_name}/{tail}" if tail else f"{root_name}/"
                if is_test and literal in {"processed/smoke", "results/smoke", "logs/smoke"}:
                    continue
                errors.append(
                    Finding(
                        code="CONFIG_PATH_LEAKAGE",
                        path=cfg_name,
                        message=(
                            f"Output path literal '{literal}' at line {lineno} leaks pipeline "
                            "output paths into configuration."
                        ),
                    )
                )


def _check_smoke_fixtures(repo_dir: Path, errors: list[Finding]) -> None:
    smoke_dir = repo_dir / "tests" / "data" / "smoke"
    if not smoke_dir.is_dir():
        return
    for root, dirs, files in os.walk(smoke_dir):
        dirs[:] = sorted(d for d in dirs if d not in IGNORED_WALK_DIRS)
        for fname in sorted(files):
            if fname in {".DS_Store", ".gitkeep"}:
                continue
            fpath = Path(root) / fname
            rel_path = _rel(fpath, repo_dir)
            size = fpath.stat().st_size
            lower_name = fname.lower()
            has_bad_suffix = lower_name.endswith(FORBIDDEN_SMOKE_SUFFIXES)
            if size > MAX_SMOKE_FILE_BYTES or has_bad_suffix:
                reasons: list[str] = []
                if size > MAX_SMOKE_FILE_BYTES:
                    reasons.append(f"size {size} bytes exceeds {MAX_SMOKE_FILE_BYTES} bytes")
                if has_bad_suffix:
                    reasons.append("archive/binary suffix is forbidden in smoke fixtures")
                errors.append(
                    Finding(
                        code="OVERSIZED_OR_ARCHIVE_SMOKE_FIXTURE",
                        path=rel_path,
                        message=f"Invalid smoke fixture '{rel_path}': {'; '.join(reasons)}.",
                    )
                )


def _check_workflow_agents(
    repo_dir: Path, modules: list[str], errors: list[Finding]
) -> None:
    snakefile = repo_dir / "workflow" / "Snakefile"
    agents_md = repo_dir / "workflow" / "AGENTS.md"
    if snakefile.is_file() and not agents_md.is_file():
        errors.append(
            Finding(
                code="MISSING_WORKFLOW_AGENTS",
                path="workflow/AGENTS.md",
                message="'workflow/AGENTS.md' is required when 'workflow/Snakefile' exists.",
            )
        )
        return

    if agents_md.is_file():
        content = agents_md.read_text(encoding="utf-8", errors="replace")
        for module in modules:
            pattern = re.compile(rf"(?<![A-Za-z0-9_/-]){re.escape(module)}(?![A-Za-z0-9_/-])")
            if not pattern.search(content):
                errors.append(
                    Finding(
                        code="UNREGISTERED_STAGE_IN_WORKFLOW_AGENTS",
                        path="workflow/AGENTS.md",
                        message=f"Module '{module}' from 'workflow/rules/' is not registered in 'workflow/AGENTS.md'.",
                    )
                )


def check_pipeline_layout(repo_dir: Path) -> dict[str, object]:
    resolved = repo_dir.resolve()
    errors: list[Finding] = []
    warnings: list[Finding] = []
    modules: list[str] = []

    has_snakefile = (resolved / "workflow" / "Snakefile").is_file()
    has_rules_dir = (resolved / "workflow" / "rules").is_dir()

    if not resolved.is_dir() or (not has_snakefile and not has_rules_dir):
        errors.append(
            Finding(
                code="NOT_A_SNAKEMAKE_REPO",
                path=".",
                message="Target directory must contain 'workflow/Snakefile' or 'workflow/rules/'.",
            )
        )
    else:
        _check_forbidden_paths(resolved, errors)
        _check_slurm_profiles(resolved, errors)
        _check_sbatch_scripts(resolved, errors)
        modules, multi_stages = _discover_and_check_rules(resolved, errors)
        _check_planes_isomorphism_and_prefixes(resolved, multi_stages, errors)
        _check_rule_prefixes(resolved, modules, errors)
        _check_config_leakage(resolved, errors)
        _check_smoke_fixtures(resolved, errors)
        _check_workflow_agents(resolved, modules, errors)

    return {
        "ok": len(errors) == 0,
        "repo_dir": str(resolved),
        "modules": modules,
        "errors": [asdict(err) for err in errors],
        "warnings": [asdict(warn) for warn in warnings],
    }


# Analyze only source inputs. Never traverse generated roots or dereference a
# worktree link. Use the same filesystem rules on both projections.
EXCLUDED_ROOTS = {"processed", "results", "logs", "data"}
SOURCE_ROOTS = {"workflow", "tests", "config", "resources"}


def _source_path(path: Path) -> bool:
    if path.parts[0] in EXCLUDED_ROOTS or IGNORED_WALK_DIRS.intersection(path.parts):
        return False
    return path.parts[0] in SOURCE_ROOTS or path.name.lower().endswith(".sbatch")


def _working_sources(repo: Path):
    def fail(error: OSError) -> None:
        raise error

    for root, dirs, files in os.walk(repo, onerror=fail):
        parent = Path(root)
        dirs[:] = [
            name for name in dirs
            if name not in IGNORED_WALK_DIRS and not (parent == repo and name in EXCLUDED_ROOTS)
            and not (parent / name).is_symlink()
        ]
        for name in files:
            path = parent / name
            rel = path.relative_to(repo)
            if _source_path(rel) and not path.is_symlink() and path.is_file():
                yield rel, path.read_bytes()


def _git(repo: Path, *args: str, data: bytes = b"") -> bytes:
    return subprocess.check_output(["git", *args], cwd=repo, input=data)


def _tree_sources(repo: Path, tree: str):
    blobs = []
    for entry in _git(repo, "ls-tree", "-rz", "--full-tree", tree).split(b"\0"):
        if not entry:
            continue
        meta, raw_path = entry.split(b"\t", 1)
        mode, _, oid = meta.split()
        path = Path(os.fsdecode(raw_path))
        if path.is_absolute() or ".." in path.parts:
            raise ValueError("Unsafe Git tree entry")
        if mode.startswith(b"100") and _source_path(path):
            blobs.append((path, oid))
    # Read raw blobs (no checkout filters, export-ignore, or symlinks).
    data = _git(repo, "cat-file", "--batch", data=b"".join(oid + b"\n" for _, oid in blobs))
    offset = 0
    for path, expected in blobs:
        end = data.index(b"\n", offset)
        oid, kind, size = data[offset:end].split()
        offset = end + 1 + int(size)
        if oid != expected or kind != b"blob" or data[offset:offset + 1] != b"\n":
            raise ValueError("Invalid Git blob response")
        yield path, data[end + 1:offset]
        offset += 1


def _project_sources(repo: Path, tree: str | None, root: Path) -> dict[str, str]:
    sources = _tree_sources(repo, tree) if tree else _working_sources(repo)
    fingerprints = {}
    root.mkdir()
    for rel, content in sources:
        dest = root / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as file:
            file.write(content)
        fingerprints[rel.as_posix()] = hashlib.sha256(content).hexdigest()
    return fingerprints


def _snapshot(repo: Path, tree: str | None, root: Path, manifest: dict | None):
    if manifest is None:
        fingerprints = _project_sources(repo, tree, root)
    else:
        # Reproject only regular source files. Never run the full audit on an
        # unverified transfer directory, even if it contains unexpected links.
        fingerprints = _project_sources(repo / root.name, None, root)
        if fingerprints != manifest[root.name]:
            raise ValueError(f"Incomplete or changed {root.name} source snapshot")
    report = check_pipeline_layout(root)
    applicable = (root / "workflow/Snakefile").is_file() or (root / "workflow/rules").is_dir()
    if not applicable:
        report.update(ok=True, errors=[])
    report.update(repo_dir=str(repo), applicable=applicable)
    return report, fingerprints


def _identity(finding: dict[str, str]):
    # Preserve the offending rule or literal, ignoring line-number drift.
    message = re.sub(r" at line \d+ ", " ", finding["message"])
    return finding["code"], finding["path"], message


def _affected(finding: dict[str, str], changed: set[str]) -> bool:
    path = finding["path"]
    if finding["code"] == "UNREGISTERED_STAGE_IN_WORKFLOW_AGENTS":
        module = finding["message"].split("'")[1]
        if f"workflow/rules/{module}.smk" in changed:
            return True
    return path in changed or any(name.startswith(path + "/") for name in changed)


def compare_sources(args):
    repo = args.repo_dir.resolve()

    def resolve(ref: str | None):
        if ref is None:
            return None
        return _git(repo, "rev-parse", "--verify", "--end-of-options", ref + "^{tree}").decode().strip()

    manifest = None
    if args.snapshot:
        repo = args.snapshot.resolve()
        manifest = json.loads((repo / "manifest.json").read_text(encoding="utf-8"))
        candidate_tree, baseline_tree = manifest["candidate_tree"], manifest["baseline_tree"]
    else:
        candidate_tree, baseline_tree = resolve(args.tree), resolve(args.baseline)

    if args.export_sources:
        # Export is a source transfer operation only. Publish the manifest last.
        target = args.export_sources.resolve()
        if target.is_relative_to(repo):
            raise ValueError("Export sources outside the checkout")
        target.mkdir()
        files = {
            "candidate_tree": candidate_tree, "baseline_tree": baseline_tree,
            "candidate": _project_sources(repo, candidate_tree, target / "candidate"),
            "baseline": _project_sources(repo, baseline_tree, target / "baseline"),
        }
        (target / "manifest.json").write_text(json.dumps(files), encoding="utf-8")
        return None

    previous = Counter()
    changed = set()
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        report, current = _snapshot(repo, candidate_tree, root / "candidate", manifest)
        if baseline_tree and (report["errors"] or manifest is not None):
            prior, original = _snapshot(repo, baseline_tree, root / "baseline", manifest)
            previous.update(map(_identity, prior["errors"]))
            changed = {key for key in current.keys() | original.keys() if current.get(key) != original.get(key)}

    report.update(candidate_tree=candidate_tree, baseline_tree=baseline_tree,
                  new_errors=[], affected_errors=[], unrelated_errors=[])
    for finding in report["errors"]:
        key = _identity(finding)
        if previous[key] == 0:
            report["new_errors"].append(finding)
        else:
            previous[key] -= 1
            bucket = "affected_errors" if _affected(finding, changed) else "unrelated_errors"
            report[bucket].append(finding)
    return report


def format_human_report(report: dict[str, object]) -> str:
    status = "OK" if report["ok"] else "FAILED"
    modules = report["modules"]
    errors = report["errors"]
    warnings = report["warnings"]
    lines = [
        f"Snakemake layout check: {status} ({report['repo_dir']})",
        f"Discovered modules ({len(modules)}): {', '.join(modules) if modules else 'none'}",
    ]
    if errors:
        lines.append(f"Errors ({len(errors)}):")
        for err in errors:
            lines.append(f"  - [{err['code']}] {err['path']}: {err['message']}")
    if warnings:
        lines.append(f"Warnings ({len(warnings)}):")
        for warn in warnings:
            lines.append(f"  - [{warn['code']}] {warn['path']}: {warn['message']}")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repo-dir",
        type=Path,
        default=Path("."),
        help="Path to the Snakemake repository root (default: .)",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Output machine-readable JSON report.",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--source-only", action="store_true", help="Inspect working sources including untracked files.")
    mode.add_argument("--tree", help="Inspect an immutable Git source tree instead of the working directory.")
    parser.add_argument("--baseline", help="Classify source findings against this Git tree or commit.")
    mode.add_argument("--snapshot", type=Path, help="Analyze a transferred Git-free source pair.")
    parser.add_argument("--export-sources", type=Path, help="Prepare a source pair for transfer without running checks.")
    args = parser.parse_args(argv)
    if args.export_sources and not args.baseline:
        parser.error("--export-sources requires --baseline")
    if args.baseline is not None and not (args.source_only or args.tree is not None):
        parser.error("--baseline requires --source-only or --tree")
    try:
        if args.source_only or args.tree is not None or args.snapshot:
            report = compare_sources(args)
            if report is None:
                return 0
        else:
            report = check_pipeline_layout(args.repo_dir)
    except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_human_report(report))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
