from pathlib import Path


def validate_trial_roots(config, run_dir, protected_roots):
    """Check the effective output roots before Snakemake builds a trial DAG."""
    def is_relative_to(path, other):
        try:
            path.relative_to(other)
            return True
        except ValueError:
            return False

    run = Path(run_dir).resolve()
    protected = [Path(path).resolve() for path in protected_roots]
    if not protected:
        raise ValueError("Supply the official input and output roots for this trial")
    for path in protected:
        if is_relative_to(run, path) or is_relative_to(path, run):
            raise ValueError(f"Trial directory {run} overlaps protected path {path}")

    outputs = []
    for key in ("processed_dir", "results_dir", "logs_dir"):
        root = Path(config[key]).resolve()
        if root == run or not is_relative_to(root, run):
            raise ValueError(f"{key} must be inside {run}, got {root}")
        if any(is_relative_to(root, other) or is_relative_to(other, root) for other in outputs):
            raise ValueError(f"{key} overlaps another trial output root: {root}")
        outputs.append(root)
