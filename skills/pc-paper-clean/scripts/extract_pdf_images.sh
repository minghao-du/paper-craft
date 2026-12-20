#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 2 ]]; then
  printf 'Usage: %s <input.pdf> <output-dir>\n' "$0" >&2
  exit 2
fi

input_pdf=$1
output_dir=$2

if [[ ! -f "$input_pdf" ]]; then
  printf 'PDF not found: %s\n' "$input_pdf" >&2
  exit 1
fi
if ! command -v pdfimages >/dev/null 2>&1; then
  printf 'pdfimages is required but was not found in PATH\n' >&2
  exit 127
fi

mkdir -p "$output_dir"
if [[ -e "$output_dir/inventory.txt" ]] || compgen -G "$output_dir/image-*" >/dev/null; then
  printf 'Output directory already contains extraction results: %s\n' "$output_dir" >&2
  exit 1
fi
pdfimages -list "$input_pdf" >"$output_dir/inventory.txt"
pdfimages -png -j "$input_pdf" "$output_dir/image"
printf 'Wrote image inventory and extracted files to %s\n' "$output_dir"
