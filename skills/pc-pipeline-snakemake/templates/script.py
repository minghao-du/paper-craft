"""Pure CLI stage script. Declare Polars in the assigned project environment.

Receive inputs, outputs, and parameters via CLI flags. Never read config/*.yaml
directly or infer repository roots via Path(__file__).parents.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import polars as pl


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Summarize staged artifact.")
    parser.add_argument("--input", required=True, type=Path, help="Input artifact path")
    parser.add_argument("--modality", required=True, type=str, help="Modality partition label")
    parser.add_argument("--sample", required=True, type=str, help="Sample identifier")
    parser.add_argument("--min-coverage", required=True, type=int, help="Minimum coverage filter")
    parser.add_argument("--output-counts", required=True, type=Path, help="Output parquet path")
    parser.add_argument("--output-summary", required=True, type=Path, help="Output summary TSV path")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    df = pl.read_parquet(args.input).filter(pl.col("coverage") >= args.min_coverage)

    args.output_counts.parent.mkdir(parents=True, exist_ok=True)
    args.output_summary.parent.mkdir(parents=True, exist_ok=True)

    df.write_parquet(args.output_counts)
    summary = df.select(
        pl.lit(args.modality).alias("modality"),
        pl.lit(args.sample).alias("sample"),
        pl.len().alias("n_records"),
    )
    summary.write_csv(args.output_summary, separator="\t")


if __name__ == "__main__":
    main()
