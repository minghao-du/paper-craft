#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf 'pc-research-refine: %s\n' "$1" >&2
  exit 1
}

root=$(git rev-parse --show-toplevel)
[[ $(pwd -P) == "$root" ]] || fail "Run from the project root: $root"

runs=scratch/research/refine/runs
for path in scratch scratch/research scratch/research/refine "$runs"; do
  [[ ! -L "$path" ]] || fail "Refusing symlink: $path"
done
tracked=$(git ls-files -- "$runs/")
[[ -z "$tracked" ]] || fail "Run records must be untracked: $tracked"
git check-ignore -q -- "$runs/" || fail "Git must ignore $runs/"

mkdir -p "$runs"
run=$(mktemp -d "$runs/$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
for file in refinement-log.md experiment-recommendations.md skill-recommendations.md; do
  git check-ignore -q -- "$run/$file" || fail "Git must ignore $run/$file"
done
printf '# %s\n' "${run##*/}" > "$run/refinement-log.md"
printf '%s/%s\n' "$root" "$run"
