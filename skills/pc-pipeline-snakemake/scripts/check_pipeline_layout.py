#!/usr/bin/env python3
"""Static layout and convention checker for Snakemake repositories.

Validates repository directory hygiene, module hierarchy isomorphism across
workflow/rules, workflow/scripts, tests, processed, results, and logs, rule/checkpoint
name prefix bindings, config path literal isolation, smoke fixture guardrails,
and workflow/AGENTS.md stage registration using Python 3.11+ stdlib only.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import re
import sys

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
IGNORED_WALK_DIRS = {".git", ".snakemake", ".venv", "_ignore", "scratch", "experiments", "__pycache__", ".pytest_cache"}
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
    args = parser.parse_args(argv)
    report = check_pipeline_layout(args.repo_dir)
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print(format_human_report(report))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
