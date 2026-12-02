# Cross-stage public output contracts (thin path-resolution table; zero business logic).
# Include this file first in workflow/Snakefile before stage rule files.

ISOLATED_STAGE = str(config.get("isolated_stage", "")).strip()
SMOKE_CONTRACTS_DIR = "tests/data/smoke/contracts"


def _is_isolated_upstream(producer: str) -> bool:
    if not ISOLATED_STAGE:
        return False
    target = ISOLATED_STAGE.replace("__", "/")
    return not (producer == target or producer.startswith(f"{target}/"))


def contract_input(producer: str, relpath: str, tier: str = "processed") -> str:
    """Resolve an upstream stage's public contract path.

    Resolves to ``{processed_dir|results_dir}/<producer>/<relpath>`` by default, or
    ``tests/data/smoke/contracts/<producer>/<relpath>`` when ``isolated_stage``
    targets a downstream stage.
    """
    if _is_isolated_upstream(producer):
        return f"{SMOKE_CONTRACTS_DIR}/{producer}/{relpath}"
    root = config["processed_dir"] if tier == "processed" else config["results_dir"]
    return f"{root}/{producer}/{relpath}"


# --- Public cross-stage contract bindings ---
def alignment_bam(sample: str = "{sample}") -> str:
    return contract_input("alignment", f"bams/sample={sample}/aligned.bam")
