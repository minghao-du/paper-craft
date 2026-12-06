import { DEFAULT_PRESERVE_PATHS, normalizeRelativePathList } from './config.js';

/** Remove legacy blanket deletion rules from the draft; leave unrelated settings intact. */
export function migrateOutputDeletionRules<T extends Record<string, unknown>>(config: T): { draft: T; removedCleanupRules: string[]; addedCleanupRules: string[] } {
  const removedCleanupRules: string[] = [];
  const existing = config.cleanable_ignored;
  if (!Array.isArray(existing)) return { draft: config, removedCleanupRules, addedCleanupRules: [] };
  const retained = existing.filter((entry: unknown) => {
    const { items } = normalizeRelativePathList([entry], 'cleanable_ignored', { allowGlobs: true });
    if (items[0]?.split('/').includes('_ignore') ||
        [...DEFAULT_PRESERVE_PATHS, 'scratch'].some(root => items[0] === root || items[0] === `${root}/*`)) {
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
  _primaryCheckout: string, config: T, _options?: { standardLayoutConfirmed?: boolean },
) {
  return migrateOutputDeletionRules(config);
}
