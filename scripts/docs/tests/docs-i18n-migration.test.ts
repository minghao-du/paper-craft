import { test, expect } from 'vitest';
import { executeInProcessCli, REPO_ROOT } from '../../../tests/support/index.js';
import { runCli as runDocsI18nCli } from '../docs-i18n.js';

test('active documentation pairs pass under the aggregate documentation gate', () => {
  const result = executeInProcessCli(() => runDocsI18nCli(['check']), { cwd: REPO_ROOT });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const list = executeInProcessCli(() => runDocsI18nCli(['list']), { cwd: REPO_ROOT });
  for (const file of ['README.md', 'docs/i18n/documentation.md']) {
    expect(list.stdout).toContain(`ok ${file}`);
    expect(list.stdout).not.toContain(`backlog ${file}`);
  }
}, 30000);
