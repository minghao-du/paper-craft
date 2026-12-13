import { normalizeRelativePathList } from './config.js';

const STANDARD_OUTPUT_ROOTS = ['processed', 'results', 'logs', 'research-state'] as const;

function readConfiguredRoots(value: unknown, fieldName: string): string[] {
  if (!Array.isArray(value)) return [];
  return normalizeRelativePathList(value, fieldName, { allowGlobs: false }).items;
}

/** Remove legacy blanket deletion rules from the draft; leave unrelated settings intact. */
export function migrateOutputDeletionRules<T extends Record<string, unknown>>(
  config: T,
): { draft: T; removedCleanupRules: string[]; addedCleanupRules: string[] } {
  const removedCleanupRules: string[] = [];
  const existing = config.cleanable_ignored;
  if (!Array.isArray(existing)) return { draft: config, removedCleanupRules, addedCleanupRules: [] };
  const protectedRoots = new Set<string>([
    ...STANDARD_OUTPUT_ROOTS,
    'scratch',
    ...readConfiguredRoots(config.output_paths, 'output_paths'),
    ...readConfiguredRoots(config.shared_paths, 'shared_paths'),
  ]);
  const retained = existing.filter((entry: unknown) => {
    const { items } = normalizeRelativePathList([entry], 'cleanable_ignored', { allowGlobs: true });
    const norm = items[0];
    if (
      norm !== undefined &&
      (norm.split('/').includes('_ignore') ||
        [...protectedRoots].some((root) => norm === root || norm === `${root}/*` || norm === `${root}/**`))
    ) {
      removedCleanupRules.push(String(entry));
      return false;
    }
    return true;
  });
  const draft = removedCleanupRules.length ? { ...config, cleanable_ignored: retained } : config;
  return { draft, removedCleanupRules, addedCleanupRules: [] };
}

/** Compatibility entry point for callers preparing a Snakemake project draft. */
export function prepareSnakemakeCleanup<T extends Record<string, unknown>>(
  _primaryCheckout: string,
  config: T,
): { draft: T; removedCleanupRules: string[]; addedCleanupRules: string[] } {
  return migrateOutputDeletionRules(config);
}
