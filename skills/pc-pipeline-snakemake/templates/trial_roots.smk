from pathlib import Path


def validate_trial_roots(config, run_dir, protected_roots):
    """Check the effective output roots before Snakemake builds a trial DAG."""
    run = Path(run_dir).resolve()
    protected = [Path(path).resolve() for path in protected_roots]
    if not protected:
        raise ValueError("Supply the official input and output roots for this trial")
    for path in protected:
        if run.is_relative_to(path) or path.is_relative_to(run):
            raise ValueError(f"Trial directory {run} overlaps protected path {path}")

    outputs = []
    for key in ("processed_dir", "results_dir", "logs_dir"):
        root = Path(config[key]).resolve()
        if root == run or not root.is_relative_to(run):
            raise ValueError(f"{key} must be inside {run}, got {root}")
        if any(root.is_relative_to(other) or other.is_relative_to(root) for other in outputs):
            raise ValueError(f"{key} overlaps another trial output root: {root}")
        outputs.append(root)
