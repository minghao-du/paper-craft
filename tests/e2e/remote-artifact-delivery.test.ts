import fs from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { createTestDir, REPO_ROOT } from '../support/index.js';

it('publishes job scratch without Git and holds unknown, stale and conflicting results for resolution', () => {
  const fixture = createTestDir();
  try {
    const project = path.join(fixture.dir, 'remote-project');
    const scratch = path.join(fixture.dir, 'job-42');
    const declaration = path.join(fixture.dir, 'declaration.json');
    const relative = 'results/table.tsv';
    const source = path.join(scratch, relative);
    const target = path.join(project, relative);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'old');
    fs.writeFileSync(declaration, JSON.stringify({ outputs: ['results'], required: [relative] }));
    const deliver = () => {
      const result = spawnSync('python3', [
        path.join(REPO_ROOT, 'skills/pc-workspace/scripts/deliver-artifacts.py'),
        '--scratch', scratch, '--project', project, '--declaration', declaration,
      ], { encoding: 'utf8', timeout: 5_000 });
      if (result.error) throw result.error;
      return JSON.parse(result.stdout);
    };

    // A stale durable result cannot fulfill this job's missing output.
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('Missing required') });
    fs.writeFileSync(source, 'new');
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining(relative) });
    expect(fs.readFileSync(target, 'utf8')).toBe('old');
    expect(fs.readFileSync(source, 'utf8')).toBe('new');

    fs.unlinkSync(target);
    fs.writeFileSync(path.join(scratch, 'unclassified'), 'preserve me');
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining('unclassified') });
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readFileSync(path.join(scratch, 'unclassified'), 'utf8')).toBe('preserve me');
    fs.renameSync(path.join(scratch, 'unclassified'), path.join(scratch, 'results', 'notes'));
    expect(deliver()).toMatchObject({ outcome: 'delivered', verified_files: 2 });
    expect(deliver()).toMatchObject({ outcome: 'delivered', verified_files: 2 });
    expect(fs.readFileSync(target, 'utf8')).toBe('new');

    // Reuse is tied to previously accepted bytes, even when the path still exists.
    fs.unlinkSync(source);
    fs.writeFileSync(declaration, JSON.stringify({
      outputs: ['results'], required: [relative],
      reuse: { [relative]: createHash('sha256').update('new').digest('hex') },
    }));
    expect(deliver()).toMatchObject({ outcome: 'delivered', checked_artifacts: [target] });
    fs.writeFileSync(target, 'modified');
    expect(deliver()).toMatchObject({ outcome: 'blocked', reason: expect.stringContaining(relative) });
  } finally {
    fixture.cleanup();
  }
});
