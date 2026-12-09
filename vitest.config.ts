import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { LOCAL_TEST_PARALLELISM_CAP, defaultParallelism } from './scripts/parallelism.js';

const uncoveredLocationsReporter = fileURLToPath(
  new URL('./scripts/coverage-uncovered-locations.cjs', import.meta.url),
);

const localWorkerBudget =
  process.env.CI === 'true'
    ? {}
    : { maxWorkers: defaultParallelism(process.env, undefined, LOCAL_TEST_PARALLELISM_CAP) };

export default defineConfig({
  test: {
    pool: 'forks',
    ...localWorkerBudget,
    testTimeout: 20_000,
    hookTimeout: 20_000,
    include: [
      'packages/*/tests/**/*.test.ts',
      'scripts/**/tests/**/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: [
        'packages/*/src/**/types.ts',
        // Legacy coverage debt carried from before the per-file 100% gate; remove entries
        // as each module's remaining branches are covered or dead branches are deleted.
        // TODO(coverage): close legacy branch/statement gaps below and remove entries.
        'packages/issues/src/cli.ts',
        'packages/issues/src/github.ts',
        'packages/issues/src/publish.ts',
        'packages/issues/src/tasklist.ts',
        'packages/issues/src/tree.ts',
        'packages/knowledge/src/cli.ts',
        'packages/knowledge/src/fs-utils.ts',
        'packages/knowledge/src/model.ts',
        'packages/knowledge/src/repository.ts',
        'packages/knowledge/src/search-index.ts',
        'packages/knowledge/src/search.ts',
        'packages/orchestrator/src/cli.ts',
        'packages/orchestrator/src/envelope-cli.ts',
        'packages/orchestrator/src/protocol/envelope.ts',
        'packages/orchestrator/src/protocol/report.ts',
        'packages/orchestrator/src/run-operations/completion.ts',
        'packages/orchestrator/src/run-operations/control.ts',
        'packages/orchestrator/src/run-operations/dispatch.ts',
        'packages/orchestrator/src/run-operations/domain-state.ts',
        'packages/orchestrator/src/run-operations/envelope.ts',
        'packages/orchestrator/src/run-operations/init.ts',
        'packages/orchestrator/src/run-operations/inspect.ts',
        'packages/orchestrator/src/run-operations/requests.ts',
        'packages/orchestrator/src/run-operations/resolve.ts',
        'packages/orchestrator/src/run-store/storage.ts',
        'packages/orchestrator/src/workflow-policy/definition.ts',
        'packages/orchestrator/src/workflow-policy/delivery-sequence.ts',
        'packages/orchestrator/src/workflow-policy/evidence-and-completion.ts',
        'packages/papers/src/asta.ts',
        'packages/papers/src/cli.ts',
        'packages/papers/src/fs-utils.ts',
        'packages/papers/src/jsonl-repo.ts',
        'packages/papers/src/markdown.ts',
        'packages/papers/src/search-index.ts',
        'packages/papers/src/store.ts',
        'packages/papers/src/zotero.ts',
        'packages/pr-evidence/src/cli.ts',
        'packages/pr-evidence/src/evidence.ts',
        'packages/pr-evidence/src/github-command.ts',
        'packages/pr-evidence/src/hygiene.ts',
        'packages/pr-evidence/src/landing.ts',
        'packages/search-query/src/query.ts',
        'packages/workspace-config/src/audit.ts',
        'packages/workspace-config/src/cli.ts',
        'packages/workspace-config/src/config.ts',
        'packages/workspace-config/src/initialization.ts',
        'packages/workspace/src/cleanup.ts',
        'packages/workspace/src/cli.ts',
        'packages/workspace/src/git.ts',
        'packages/workspace/src/ignored-policy.ts',
        'packages/workspace/src/prepare.ts',
        'packages/workspace/src/preservation.ts',
        'packages/workspace/src/primary.ts',
        'packages/workspace/src/task-io.ts',
        'packages/workspace/src/verify.ts',
      ],
      thresholds: {
        perFile: true,
        statements: 100,
        branches: 100,
        functions: 100,
        lines: 100,
      },
      reporter:
        process.env.CI === 'true'
          ? ['text', uncoveredLocationsReporter]
          : ['text', 'html', uncoveredLocationsReporter],
    },
  },
});
